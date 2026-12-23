// The monthly spending plan as the Worker, the dev server and the Planning page exchange it. Amounts are whole cents.

import { Option, Schema } from "effect";

const Month = Schema.String.check(Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])$/));
const Category = Schema.String.check(Schema.isTrimmed(), Schema.isPattern(/^[^\p{Cc}]{1,100}$/u));
const Cents = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
// A client-made id, such as crypto.randomUUID(), so a new item has its id before it is saved.
const ItemId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{8,64}$/));
const ItemName = Schema.String.check(Schema.isTrimmed(), Schema.isPattern(/^[^\p{Cc}]{1,80}$/u));
const Plan = Schema.Struct({ category: Category, cents: Cents });
export type Plan = typeof Plan.Type;
// A named expense planned inside a category, such as a gift for Mom under Gifts & donations.
const PlanItem = Schema.Struct({ category: Category, id: ItemId, name: ItemName, cents: Cents });
export type PlanItem = typeof PlanItem.Type;
// `items` is missing from servers that predate planned items.
export const MonthPlan = Schema.Struct({ month: Month, plans: Schema.Array(Plan), items: Schema.optionalKey(Schema.Array(PlanItem)) });
export type MonthPlan = typeof MonthPlan.Type;
const Change = Schema.Struct({ category: Category, cents: Schema.NullOr(Cents) });
export type PlanChange = typeof Change.Type;
const ItemChange = Schema.Union([PlanItem, Schema.Struct({ category: Category, id: ItemId, removed: Schema.Literal(true) })]);
export type PlanItemChange = typeof ItemChange.Type;
const decodeSave = Schema.decodeUnknownOption(
  Schema.Struct({
    month: Month,
    changes: Schema.optionalKey(Schema.Array(Change).check(Schema.isMaxLength(100))),
    items: Schema.optionalKey(Schema.Array(ItemChange).check(Schema.isMaxLength(200))),
  }),
);
export const isMonth = Schema.is(Month);

/** The calendar month in Helsinki. Its plan and the plans of the months after it can change; earlier ones are kept as they were. */
export const helsinkiMonth = (now = new Date()) => now.toLocaleDateString("sv-SE", { timeZone: "Europe/Helsinki" }).slice(0, 7);

export type PlanSave =
  | {
      readonly ok: true;
      readonly month: string;
      readonly changes: ReadonlyArray<PlanChange>;
      readonly items: ReadonlyArray<PlanItemChange>;
    }
  | { readonly ok: false; readonly status: 400 | 409; readonly error: string };

/**
 * Checks a save request against the month it is now, which it may not be before: `{month, changes: [{category, cents}], items: [{category, id,
 * name, cents} | {category, id, removed: true}]}`, with at least one change in either list.
 */
export function parsePlanSave(body: unknown, current: string): PlanSave {
  const invalid = { ok: false, status: 400, error: "invalid change" } as const;
  const decoded = decodeSave(body);
  if (Option.isNone(decoded)) return invalid;
  const { month, changes = [], items = [] } = decoded.value;
  if (!changes.length && !items.length) return invalid;
  if (new Set(changes.map((change) => change.category)).size !== changes.length) return invalid;
  if (new Set(items.map((item) => item.id)).size !== items.length) return invalid;
  if (month < current) return { ok: false, status: 409, error: "stale month" };
  return { ok: true, month, changes, items };
}
