-- The first time a live feed saw a row. Statements are imported as history and deliberately stay NULL.
ALTER TABLE txns ADD COLUMN scanned_at TEXT;
