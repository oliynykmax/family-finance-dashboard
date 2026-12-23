ALTER TABLE wealth_history ADD COLUMN transit REAL NOT NULL DEFAULT 0;
ALTER TABLE wealth_history ADD COLUMN accounts TEXT;
ALTER TABLE wealth_history ADD COLUMN estimates TEXT NOT NULL DEFAULT '[]';
ALTER TABLE wealth_history ADD COLUMN seen TEXT NOT NULL DEFAULT '{}';
