import { savedDate } from "./nordea.ts";

// How a bank refresh writes a txn row. It keeps the first time the scanner saw a live row, a useful ordering fallback
// for feeds that only report a date, which must not move forward every time the feed is refreshed.
export const upsertTxnQuery =
  "INSERT INTO txns (id, account, date, source, pending, scanned_at, row) VALUES (?, ?, ?, ?, ?, ?, json_set(?, '$.scanned_at', ?)) " +
  `ON CONFLICT(id) DO UPDATE SET date = ${savedDate}, pending = excluded.pending, scanned_at = coalesce(txns.scanned_at, excluded.scanned_at), ` +
  `row = json_set(excluded.row, '$.date', ${savedDate}, '$.scanned_at', coalesce(txns.scanned_at, excluded.scanned_at))`;
