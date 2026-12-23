CREATE TABLE household_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  joint INTEGER NOT NULL CHECK(joint IN (0,1)),
  joint_label TEXT,
  initialized INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0,1))
);
CREATE TABLE household_members (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 100),
  position INTEGER NOT NULL UNIQUE,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TRIGGER household_member_id_immutable BEFORE UPDATE OF id ON household_members
WHEN NEW.id <> OLD.id BEGIN SELECT RAISE(ABORT, 'Member ID is immutable'); END;
CREATE TRIGGER household_member_keep BEFORE DELETE ON household_members
BEGIN SELECT RAISE(ABORT, 'Ledger members cannot be deleted'); END;
CREATE TRIGGER household_member_insert_revision AFTER INSERT ON household_members
BEGIN UPDATE android_ledger_revision SET token=lower(hex(randomblob(16))) WHERE id=1; END;
CREATE TRIGGER household_member_update_revision AFTER UPDATE ON household_members
BEGIN UPDATE android_ledger_revision SET token=lower(hex(randomblob(16))) WHERE id=1; END;
CREATE TRIGGER household_txns_owner_insert BEFORE INSERT ON txns
WHEN (SELECT initialized FROM household_settings WHERE id=1)=1
AND NOT EXISTS (SELECT 1 FROM household_members WHERE id=json_extract(NEW.row,'$.owner'))
AND NOT (coalesce(json_extract(NEW.row,'$.owner'),'')='joint' AND (SELECT joint FROM household_settings WHERE id=1)=1)
BEGIN SELECT RAISE(ABORT, 'Unknown ledger owner'); END;
CREATE TRIGGER household_txns_owner_update BEFORE UPDATE OF row ON txns
WHEN (SELECT initialized FROM household_settings WHERE id=1)=1
AND NOT EXISTS (SELECT 1 FROM household_members WHERE id=json_extract(NEW.row,'$.owner'))
AND NOT (coalesce(json_extract(NEW.row,'$.owner'),'')='joint' AND (SELECT joint FROM household_settings WHERE id=1)=1)
BEGIN SELECT RAISE(ABORT, 'Unknown ledger owner'); END;
CREATE TRIGGER household_check_seed BEFORE UPDATE OF initialized ON household_settings
WHEN NEW.initialized=1 AND OLD.initialized=0 AND EXISTS (
  SELECT 1 FROM txns WHERE
  NOT EXISTS (SELECT 1 FROM household_members WHERE id=json_extract(txns.row,'$.owner'))
  AND NOT (coalesce(json_extract(txns.row,'$.owner'),'')='joint' AND NEW.joint=1)
)
BEGIN SELECT RAISE(ABORT, 'Seed roster must include all existing ledger owners'); END;
