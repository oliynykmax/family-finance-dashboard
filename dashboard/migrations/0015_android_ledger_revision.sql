-- Changes to Android's canonical ledger inputs invalidate its isolate-local model.
-- Random tokens prevent reusing a revision number after a restore branches database history.
CREATE TABLE android_ledger_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token TEXT NOT NULL
);
INSERT INTO android_ledger_revision VALUES (1, lower(hex(randomblob(16))));

CREATE TRIGGER android_ledger_txns_insert AFTER INSERT ON txns
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_txns_update AFTER UPDATE OF row ON txns
WHEN OLD.row IS NOT NEW.row
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_txns_delete AFTER DELETE ON txns
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_edits_insert AFTER INSERT ON edits
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_edits_update AFTER UPDATE ON edits
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_edits_delete AFTER DELETE ON edits
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_deleted_insert AFTER INSERT ON deleted
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_deleted_update AFTER UPDATE ON deleted
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_deleted_delete AFTER DELETE ON deleted
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_merchant_enrichment_insert AFTER INSERT ON merchant_enrichment
WHEN NEW.state = 'enriched'
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_merchant_enrichment_update AFTER UPDATE ON merchant_enrichment
WHEN (OLD.state = 'enriched' OR NEW.state = 'enriched') AND
  (OLD.state IS NOT NEW.state OR OLD.merchant IS NOT NEW.merchant OR OLD.brand IS NOT NEW.brand OR
   OLD.domain IS NOT NEW.domain OR OLD.category IS NOT NEW.category OR OLD.icon IS NOT NEW.icon)
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_merchant_enrichment_delete AFTER DELETE ON merchant_enrichment
WHEN OLD.state = 'enriched'
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;
