-- Named expenses planned inside a category, such as a gift under Gifts & donations, in whole cents. Ids come from the
-- client. A category without its own row in plans budgets the sum of its items; with one, the items earmark parts of it.
CREATE TABLE plan_items (
  month TEXT NOT NULL,
  category TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  cents INTEGER NOT NULL CHECK (typeof(cents) = 'integer' AND cents >= 0),
  created TEXT NOT NULL,
  email TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (month, category, id)
);
