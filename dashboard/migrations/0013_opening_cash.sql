-- Store household cash privately, outside the code and transaction ledger.
CREATE TABLE opening_cash (
  currency TEXT PRIMARY KEY NOT NULL CHECK (currency IN ('EUR', 'USD')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  eur_cents INTEGER NOT NULL CHECK (eur_cents >= 0),
  effective_day TEXT NOT NULL CHECK (effective_day IS date(effective_day)),
  valued_on TEXT NOT NULL CHECK (valued_on IS date(valued_on)),
  CHECK (currency <> 'EUR' OR amount_cents = eur_cents)
) STRICT;
