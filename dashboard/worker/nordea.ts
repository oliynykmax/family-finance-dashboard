// Run after the upserts and before deleting missing pending rows in the same batch.
// Nordea can replace a pending payment with a new reference and a later bank date.
export const reconcileNordea = `
WITH candidates AS MATERIALIZED (
  SELECT pending.id AS pending_id, booked.id AS booked_id,
    pending.date AS first_date, pending.scanned_at AS first_scan
  FROM txns AS pending
  JOIN txns AS booked ON booked.account = pending.account
  WHERE pending.account = ?1
    AND pending.source = 'api' AND pending.pending = 1
    AND pending.id NOT IN (SELECT value FROM json_each(?3))
    AND booked.source = 'api' AND booked.pending = 0 AND booked.scanned_at = ?2
    AND booked.id IN (SELECT value FROM json_each(?3))
    AND julianday(booked.date) - julianday(pending.date) BETWEEN 0 AND 3
    AND json_extract(pending.row, '$.amount') = json_extract(booked.row, '$.amount')
    AND (
      coalesce(json_extract(pending.row, '$.counterparty'), '') = ''
      OR coalesce(json_extract(booked.row, '$.counterparty'), '') = ''
      OR json_extract(pending.row, '$.counterparty') = json_extract(booked.row, '$.counterparty') COLLATE NOCASE
    )
),
matches AS MATERIALIZED (
  SELECT * FROM candidates
  WHERE pending_id IN (SELECT pending_id FROM candidates GROUP BY pending_id HAVING count(*) = 1)
    AND booked_id IN (SELECT booked_id FROM candidates GROUP BY booked_id HAVING count(*) = 1)
)
UPDATE txns AS booked
SET date = matches.first_date,
    scanned_at = coalesce(matches.first_scan, booked.scanned_at),
    row = json_set(booked.row, '$.date', matches.first_date, '$.scanned_at', coalesce(matches.first_scan, booked.scanned_at))
FROM matches
WHERE booked.id = matches.booked_id
`;

// Keep the first usable Nordea date under a stable reference, even if settlement changes the reported date.
export const savedDate = "CASE WHEN txns.account LIKE 'nordea_%' AND txns.date <> '' THEN txns.date ELSE excluded.date END";
