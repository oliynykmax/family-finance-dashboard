-- The monthly spending plan: one row per month and spending category, in whole cents. No row means the category has
-- no plan that month, which is not the same as a plan of zero.
CREATE TABLE plans (
  month TEXT NOT NULL,
  category TEXT NOT NULL,
  cents INTEGER NOT NULL CHECK (typeof(cents) = 'integer' AND cents >= 0),
  email TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (month, category)
);
