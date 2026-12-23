-- Every transaction the dashboard shows: statement rows (source = statement file name), the cash rows, and live
-- bank API rows (source = 'api'). `row` is the raw row JSON exactly as the browser model reads it.
CREATE TABLE txns (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  date TEXT NOT NULL,
  source TEXT NOT NULL,
  pending INTEGER NOT NULL DEFAULT 0,
  row TEXT NOT NULL
);
CREATE INDEX txns_account_date ON txns (account, date);

-- One row per bank connection: when it last answered, when it was last tried, its last error, and small state
-- (Monobank's UAH rate and webhook registration).
CREATE TABLE feeds (
  feed TEXT PRIMARY KEY,
  ok_at TEXT,
  checked_at TEXT,
  error TEXT,
  state TEXT NOT NULL DEFAULT '{}'
);
