-- Categories chosen in the dashboard. `target` is "row:<txn id>" for one payment or "merchant:<merchant key>" for
-- every payment at a place; a payment's own choice beats its place's. They apply on top of rules/*.json.
CREATE TABLE edits (
  target TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  email TEXT NOT NULL,
  at TEXT NOT NULL
);
