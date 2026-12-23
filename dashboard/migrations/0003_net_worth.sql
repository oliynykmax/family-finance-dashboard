CREATE TABLE wealth_balances (
  feed TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL,
  as_of TEXT,
  balances TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE wealth_history (
  day TEXT NOT NULL,
  scope TEXT NOT NULL,
  as_of TEXT NOT NULL,
  eur REAL NOT NULL,
  PRIMARY KEY (scope, day)
);
