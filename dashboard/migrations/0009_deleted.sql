-- Payments deleted in the dashboard, by txn id. Kept apart from txns so a bank refresh that writes the row again
-- cannot bring it back; deleting the row here restores the payment.
CREATE TABLE deleted (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  at TEXT NOT NULL
);
