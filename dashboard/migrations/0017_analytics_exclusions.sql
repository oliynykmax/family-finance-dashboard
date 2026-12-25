CREATE TABLE analytics_exclusions (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TRIGGER android_ledger_analytics_exclusions_insert AFTER INSERT ON analytics_exclusions
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_analytics_exclusions_update AFTER UPDATE ON analytics_exclusions
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;

CREATE TRIGGER android_ledger_analytics_exclusions_delete AFTER DELETE ON analytics_exclusions
BEGIN
  UPDATE android_ledger_revision SET token = lower(hex(randomblob(16))) WHERE id = 1;
END;
