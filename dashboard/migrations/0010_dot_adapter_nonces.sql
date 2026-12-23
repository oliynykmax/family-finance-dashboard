CREATE TABLE IF NOT EXISTS dot_adapter_nonces (
  nonce TEXT PRIMARY KEY NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS dot_adapter_nonces_expires ON dot_adapter_nonces (expires);
