import { Schema } from "effect";

export const AccountAmount = Schema.Struct({
  currency: Schema.Literals(["EUR", "UAH", "USD"]),
  amount: Schema.Finite,
  eur: Schema.Finite,
  // A feed that reports one account in parts, as Trading 212 does with its cash and its investments, and Revolut
  // with its savings pockets.
  part: Schema.optional(Schema.Literals(["cash", "investments", "savings"])),
});

export const NetWorthDay = Schema.Struct({
  day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  eur: Schema.Finite,
  transit: Schema.Finite,
});
export type NetWorthDay = typeof NetWorthDay.Type;

export const NetWorth = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      ...AccountAmount.fields,
      feed: Schema.String,
      asOf: Schema.String,
    }),
  ),
  history: Schema.Array(NetWorthDay),
  transit: Schema.Finite,
  snapshotAt: Schema.NullOr(Schema.String),
  // Feeds with no successful reading, a failed last attempt, or a reading over a day old.
  unavailable: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type NetWorth = typeof NetWorth.Type;
export type Balance = NetWorth["accounts"][number];

export const netWorthTotal = (accounts: ReadonlyArray<Balance>) => accounts.reduce((total, row) => total + row.eur, 0);
