-- Outer transaction upserts can override INSERT OR IGNORE inside a trigger.
-- Handle duplicate merchant keys with an explicit UPSERT clause instead.
DROP TRIGGER merchant_enrichment_insert;
DROP TRIGGER merchant_enrichment_booked;

CREATE TRIGGER merchant_enrichment_insert AFTER INSERT ON txns
WHEN NEW.source = 'api' AND NEW.pending = 0 AND json_extract(NEW.row,'$.amount') < 0
  AND json_type(NEW.row,'$.merchant') = 'text' AND length(json_extract(NEW.row,'$.merchant')) BETWEEN 2 AND 200
BEGIN
  INSERT INTO merchant_enrichment(merchant, first_seen, state)
  VALUES (json_extract(NEW.row,'$.merchant'), CURRENT_TIMESTAMP, 'pending')
  ON CONFLICT(merchant) DO NOTHING;
END;
CREATE TRIGGER merchant_enrichment_booked AFTER UPDATE OF row, pending ON txns
WHEN NEW.source = 'api' AND NEW.pending = 0 AND json_extract(NEW.row,'$.amount') < 0
  AND (OLD.pending <> 0 OR json_extract(OLD.row,'$.merchant') IS NOT json_extract(NEW.row,'$.merchant'))
  AND json_type(NEW.row,'$.merchant') = 'text' AND length(json_extract(NEW.row,'$.merchant')) BETWEEN 2 AND 200
BEGIN
  INSERT INTO merchant_enrichment(merchant, first_seen, state)
  VALUES (json_extract(NEW.row,'$.merchant'), CURRENT_TIMESTAMP, 'pending')
  ON CONFLICT(merchant) DO NOTHING;
END;
