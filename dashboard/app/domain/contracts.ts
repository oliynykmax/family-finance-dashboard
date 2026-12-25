import { OWNER_IDS } from "./Identity.ts";
import { Schema } from "effect";

export const Owner = Schema.Literals(OWNER_IDS);
export type Owner = typeof Owner.Type;

const RawRow = Schema.Struct({
  id: Schema.String,
  seq: Schema.optionalKey(Schema.Number),
  date: Schema.String,
  account: Schema.String,
  owner: Owner,
  amount: Schema.Number,
  amount_orig: Schema.Number,
  currency: Schema.String,
  counterparty: Schema.String,
  kind: Schema.String,
  details: Schema.String,
  party: Schema.String,
  iban: Schema.String,
  merchant: Schema.String,
  source: Schema.String,
  peer: Schema.optionalKey(Schema.String),
  pending: Schema.optionalKey(Schema.Literal(true)),
  // Seconds since midnight in the bank's local time; null when the feed or statement has no time of day.
  time: Schema.optionalKey(Schema.Union([Schema.Number, Schema.Null])),
  // When the live bank scanner first saw this payment. Statement imports have no scan time.
  scanned_at: Schema.optionalKey(Schema.String),
});
export type RawRow = typeof RawRow.Type;

export const Feed = Schema.Struct({
  feed: Schema.String,
  checkedAt: Schema.NullOr(Schema.String),
  okAt: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type Feed = typeof Feed.Type;
export const Edit = Schema.Struct({ target: Schema.String, category: Schema.String, email: Schema.String, at: Schema.String });
// A payment deleted in the dashboard (the Worker's deleted table). It stays in txns and counts nowhere.
export const Deletion = Schema.Struct({ id: Schema.String, email: Schema.String, at: Schema.String });
export const AnalyticsExclusion = Schema.Struct({ id: Schema.String, email: Schema.String, at: Schema.String });
export const MerchantProfile = Schema.Struct({
  merchant: Schema.String,
  brand: Schema.String,
  domain: Schema.String,
  category: Schema.String,
  icon: Schema.NullOr(Schema.String),
});
export const MerchantLogo = Schema.Struct({ merchant: Schema.String, icon: Schema.String });
export type MerchantLogo = typeof MerchantLogo.Type;
export const Data = Schema.Struct({
  merchantLogos: Schema.optionalKey(Schema.Array(MerchantLogo)),
  merchantProfiles: Schema.optionalKey(Schema.Array(MerchantProfile)),
  rows: Schema.Array(RawRow),
  edits: Schema.Array(Edit),
  deleted: Schema.Array(Deletion),
  analyticsExclusions: Schema.optionalKey(Schema.Array(AnalyticsExclusion)),
  feeds: Schema.Array(Feed),
  checkedAt: Schema.NullOr(Schema.String),
});
export const RefreshResult = Schema.Struct({ refreshed: Schema.Boolean });

const record = <S extends Schema.Top>(value: S) => Schema.Record(Schema.String, value);
const plan = Schema.Struct({
  name: Schema.String,
  of: Schema.Number,
  seats: Schema.Number,
});
const merchant = Schema.Struct({
  category: Schema.String,
  confidence: Schema.optionalKey(Schema.String),
  income_category: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
  plan: Schema.optionalKey(plan),
});
const match = record(Schema.Unknown);
export const Rules = Schema.Struct({
  merchants: record(merchant),
  transferAliases: Schema.optionalKey(record(Schema.String)),
  transferPatterns: Schema.optionalKey(Schema.Array(Schema.Struct({ pattern: Schema.String, peer: Schema.String }))),
  incomeEvents: Schema.optionalKey(
    Schema.Array(Schema.Struct({ date: Schema.String, accounts: Schema.Array(Schema.String), category: Schema.String })),
  ),
  accounts: Schema.optionalKey(
    record(
      Schema.Struct({
        label: Schema.String,
        bank: Schema.String,
        kind: Schema.String,
        domain: Schema.String,
      }),
    ),
  ),
  brands: record(
    Schema.Struct({
      brand: Schema.optionalKey(Schema.String),
      domain: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
  offsets: Schema.Array(Schema.Struct({ note: Schema.String, rows: Schema.Array(match) })),
  rebook: Schema.Array(
    Schema.Struct({
      note: Schema.String,
      row: match,
      month: Schema.optionalKey(Schema.String),
      months: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  overrides: Schema.Array(
    Schema.Struct({
      note: Schema.String,
      match,
      min: Schema.optionalKey(Schema.Number),
      max: Schema.optionalKey(Schema.Number),
      set: match,
    }),
  ),
  places: Schema.Struct({
    brand_city: record(Schema.String),
    online: Schema.Array(Schema.String),
    points: record(
      Schema.Struct({
        lat: Schema.Number,
        lon: Schema.Number,
        approx: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  }),
  logos: record(Schema.String),
});
export type Rules = typeof Rules.Type;

export const Transaction = Schema.Struct({
  id: Schema.String,
  date: Schema.String,
  account: Schema.String,
  owner: Owner,
  amount: Schema.Number,
  amount_orig: Schema.Number,
  currency: Schema.String,
  counterparty: Schema.String,
  merchant: Schema.String,
  flow: Schema.Literals(["expense", "income", "transfer", "offset"]),
  category: Schema.String,
  peer: Schema.String,
  confidence: Schema.String,
  note: Schema.String,
  brand: Schema.String,
  domain: Schema.String,
  paid: Schema.String,
  loc: Schema.String,
  time: Schema.Union([Schema.Number, Schema.Literal("")]),
  scanned_at: Schema.String,
  pending: Schema.Literals(["", true]),
  // The edit target ("row:…" or "merchant:…") when a category was chosen in the dashboard.
  edited: Schema.optionalKey(Schema.String),
  merchantName: Schema.optionalKey(Schema.String),
  transferFrom: Schema.optionalKey(Schema.String),
  excludedFromAnalytics: Schema.optionalKey(Schema.Literal(true)),
});
export type Transaction = typeof Transaction.Type;

export const Model = Schema.Struct({
  generated: Schema.String,
  txns: Schema.Array(Transaction),
  // Payments deleted in the dashboard, newest first. They are left out of txns and of everything built from it.
  deleted: Schema.Array(Transaction),
  spending: Schema.Array(Schema.String),
  income: Schema.Array(Schema.String),
  problems: Schema.Array(Schema.String),
  gaps: Schema.Array(Schema.String),
  points: record(Schema.Struct({ lat: Schema.Number, lon: Schema.Number, approx: Schema.Boolean })),
  accounts: record(
    Schema.Struct({
      label: Schema.String,
      bank: Schema.String,
      kind: Schema.String,
      domain: Schema.String,
      owner: Owner,
      first: Schema.String,
      last: Schema.String,
      rows: Schema.Number,
    }),
  ),
  subscriptions: Schema.Array(
    Schema.Struct({
      brand: Schema.String,
      owner: Owner,
      category: Schema.String,
      domain: Schema.String,
      amount: Schema.Number,
      seats: Schema.Number,
      first: Schema.String,
      last: Schema.String,
      charges: Schema.Number,
      total: Schema.Number,
      active: Schema.Boolean,
      plan: Schema.optionalKey(Schema.Struct({ ...plan.fields, billed: Schema.Number })),
    }),
  ),
});
export type Model = typeof Model.Type;

export const DashboardData = Schema.Struct({
  model: Model,
  logos: record(Schema.String),
  feeds: Schema.Array(Feed),
  checkedAt: Schema.NullOr(Schema.String),
});
export type DashboardData = typeof DashboardData.Type;
