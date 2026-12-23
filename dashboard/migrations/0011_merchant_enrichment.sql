-- Historical merchants are recorded once, but are never enqueued for automatic review.
CREATE TABLE merchant_enrichment (
  merchant TEXT PRIMARY KEY,
  first_seen TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('historical', 'pending', 'enriched', 'review')),
  brand TEXT,
  category TEXT,
  domain TEXT,
  icon TEXT,
  evidence TEXT
);
CREATE INDEX merchant_enrichment_pending ON merchant_enrichment(state, first_seen, merchant);

INSERT OR IGNORE INTO merchant_enrichment(merchant, first_seen, state)
SELECT json_extract(row,'$.merchant'), CURRENT_TIMESTAMP, 'historical'
FROM txns
WHERE json_type(row,'$.merchant') = 'text' AND length(json_extract(row,'$.merchant')) BETWEEN 2 AND 200;

-- Only the first booked live expense for a key queues work. Pending-to-booked can be an upsert.
CREATE TRIGGER merchant_enrichment_insert AFTER INSERT ON txns
WHEN NEW.source = 'api' AND NEW.pending = 0 AND json_extract(NEW.row,'$.amount') < 0
  AND json_type(NEW.row,'$.merchant') = 'text' AND length(json_extract(NEW.row,'$.merchant')) BETWEEN 2 AND 200
BEGIN
  INSERT OR IGNORE INTO merchant_enrichment(merchant, first_seen, state)
  VALUES (json_extract(NEW.row,'$.merchant'), CURRENT_TIMESTAMP, 'pending');
END;
CREATE TRIGGER merchant_enrichment_booked AFTER UPDATE OF row, pending ON txns
WHEN NEW.source = 'api' AND NEW.pending = 0 AND json_extract(NEW.row,'$.amount') < 0
  AND (OLD.pending <> 0 OR json_extract(OLD.row,'$.merchant') IS NOT json_extract(NEW.row,'$.merchant'))
  AND json_type(NEW.row,'$.merchant') = 'text' AND length(json_extract(NEW.row,'$.merchant')) BETWEEN 2 AND 200
BEGIN
  INSERT OR IGNORE INTO merchant_enrichment(merchant, first_seen, state)
  VALUES (json_extract(NEW.row,'$.merchant'), CURRENT_TIMESTAMP, 'pending');
END;
