import type { PlanChange, PlanItem, PlanItemChange } from "../../core/plans.ts";
export { MonthPlan } from "../../core/plans.ts";
import type { CategorySpend } from "./Spending.ts";

/** The month `by` months after `month` (before it when negative), across years: shiftMonth("2026-12", 1) is "2027-01". */
export function shiftMonth(month: string, by: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** A typed euro amount in cents: null for an empty field (no plan), undefined for text that is not an amount. */
export function parseEuros(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const numeric = trimmed.replace(/^€\s*|\s*€$/g, "");
  const match = /^(\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,](\d{0,2}))?$/.exec(numeric);
  if (!match) return undefined;
  const cents = Number(match[1].replace(/\s/g, "") + (match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

/** What the field shows for a saved amount: "120", "120.50", or empty for no plan. */
export const centsText = (cents: number | undefined) =>
  cents === undefined ? "" : String(Math.floor(cents / 100)) + (cents % 100 ? "." + String(cents % 100).padStart(2, "0") : "");

/** The categories whose typed amount differs from the saved plan, and the ones whose text is not an amount. */
export function changesOf(saved: ReadonlyMap<string, number>, drafts: ReadonlyMap<string, string>) {
  const changes: PlanChange[] = [];
  const invalid: string[] = [];
  for (const [category, text] of drafts) {
    const cents = parseEuros(text);
    if (cents === undefined) invalid.push(category);
    else if (cents !== (saved.get(category) ?? null)) changes.push({ category, cents });
  }
  return { changes, invalid };
}

/** A planned item as the editor holds it: the typed name and amount, or a removal still to save. */
export interface ItemDraft {
  readonly category: string;
  readonly id: string;
  readonly name: string;
  readonly amount: string;
  readonly removed?: true;
}

const itemName = /^[^\p{Cc}]{1,80}$/u;

/**
 * The items whose typed name or amount differs from the saved ones, and the ids of the items that cannot be saved yet.
 * A new item left blank is neither.
 */
export function itemChangesOf(saved: ReadonlyArray<PlanItem>, drafts: ReadonlyMap<string, ItemDraft>) {
  const byId = new Map(saved.map((item) => [item.id, item]));
  const items: PlanItemChange[] = [];
  const invalid: string[] = [];
  for (const draft of drafts.values()) {
    const { category, id } = draft;
    const before = byId.get(id);
    if (draft.removed) {
      if (before) items.push({ category, id, removed: true });
      continue;
    }
    const name = draft.name.trim();
    const cents = parseEuros(draft.amount);
    if (!before && !name && cents === null) continue;
    if (!itemName.test(name) || cents === null || cents === undefined) invalid.push(id);
    else if (!before || before.name !== name || before.cents !== cents) items.push({ category, id, name, cents });
  }
  return { items, invalid };
}

/** The saved items with the changes made to them: edits in place, new items after the saved ones. */
export function withItemChanges(saved: ReadonlyArray<PlanItem>, changes: ReadonlyArray<PlanItemChange>): PlanItem[] {
  const changed = new Map(changes.map((change) => [change.id, change]));
  const kept = saved.flatMap((item): PlanItem[] => {
    const change = changed.get(item.id);
    changed.delete(item.id);
    return !change ? [item] : "removed" in change ? [] : [change];
  });
  return [...kept, ...[...changed.values()].filter((change): change is PlanItem => !("removed" in change))];
}

/** What the editor lists: every saved item not being removed, then the new ones, each with its typed text. */
export function editorItems(saved: ReadonlyArray<PlanItem>, drafts: ReadonlyMap<string, ItemDraft>): ItemDraft[] {
  const ids = new Set(saved.map((item) => item.id));
  const shown = saved.map((item) => drafts.get(item.id) ?? { ...item, amount: centsText(item.cents) });
  return [...shown, ...[...drafts.values()].filter((draft) => !ids.has(draft.id))].filter((draft) => !draft.removed);
}

export interface PlanRow {
  readonly category: string;
  // The amount typed for the category itself, null when there is none.
  readonly set: number | null;
  readonly items: ReadonlyArray<PlanItem>;
  // The category's budget: the amount set for it, else the sum of its items, else null for no plan, which is not a plan
  // of zero.
  readonly planned: number | null;
  readonly actual: number;
  readonly left: number | null;
  // What the set amount leaves after its items, negative when they ask for more. null without both.
  readonly unallocated: number | null;
}

export interface PlanTable {
  readonly rows: ReadonlyArray<PlanRow>;
  // null until some category has a plan.
  readonly planned: number | null;
  // Every category's spending, planned or not.
  readonly actual: number;
  readonly left: number | null;
  // The part of `actual` in categories without a plan.
  readonly unplanned: number;
}

/**
 * The month's plan beside its spending, in cents: `categories` in their order, then any other category that has a plan,
 * an item or spending. Each category counts once in the household total, whether its budget is set or made of items.
 */
export function planTable(
  categories: ReadonlyArray<string>,
  plans: ReadonlyMap<string, number>,
  spending: ReadonlyArray<CategorySpend>,
  items: ReadonlyArray<PlanItem> = [],
): PlanTable {
  const spent = new Map(spending.map((row) => [row.category, Math.round(row.amount * 100)]));
  const itemsOf = Map.groupBy(items, (item) => item.category);
  const extra = [...new Set([...plans.keys(), ...itemsOf.keys(), ...spent.keys()])].filter((c) => !categories.includes(c)).sort();
  const rows = [...categories, ...extra].map((category): PlanRow => {
    const set = plans.get(category) ?? null;
    const own = itemsOf.get(category) ?? [];
    const itemsTotal = own.length ? own.reduce((sum, item) => sum + item.cents, 0) : null;
    const planned = set ?? itemsTotal;
    const actual = spent.get(category) ?? 0;
    const unallocated = set === null || itemsTotal === null ? null : set - itemsTotal;
    return { category, set, items: own, planned, actual, left: planned === null ? null : planned - actual, unallocated };
  });
  const budgets = rows.filter((row) => row.planned !== null);
  const planned = budgets.length ? budgets.reduce((sum, row) => sum + row.planned!, 0) : null;
  const actual = rows.reduce((sum, row) => sum + row.actual, 0);
  const unplanned = rows.filter((row) => row.planned === null).reduce((sum, row) => sum + row.actual, 0);
  return { rows, planned, actual, left: planned === null ? null : planned - actual, unplanned };
}

/** How much of a category's plan is left: half or more, a fifth or more, less, or past it. null without a plan. */
export function budgetLevel(row: PlanRow): "plenty" | "low" | "out" | "over" | null {
  if (row.planned === null) return null;
  if (row.planned === 0) return row.actual > 0 ? "over" : "plenty";
  const left = row.left!;
  if (left < 0) return "over";
  const share = left / row.planned;
  return share >= 0.5 ? "plenty" : share >= 0.2 ? "low" : "out";
}

// Spending that runs through the month, so where today falls in it says something. Rent, bills, passes and one-off
// purchases each land on a day of their own.
const EVERYDAY: ReadonlySet<string> = new Set(["Groceries", "Restaurants & cafes", "Alcohol & bars", "Shopping & household"]);

const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/** Whole cents available per day, counting today and rounding down to stay within the category budget. */
export function dailyAllowance(row: Pick<PlanRow, "category" | "left">, month: string, today: string): number | null {
  const current = today.slice(0, 7);
  if (!EVERYDAY.has(row.category) || month < current || row.left === null || row.left <= 0) return null;
  const elapsed = month === current ? Number(today.slice(8, 10)) - 1 : 0;
  return Math.floor(row.left / (daysInMonth(month) - elapsed));
}

/** How far through `month` the day `today` (yyyy-mm-dd) is, from 0 to 1, for everyday spending. null for other
 * categories and when today is in another month. */
export function monthPace(category: string, month: string, today: string): number | null {
  if (!EVERYDAY.has(category) || today.slice(0, 7) !== month) return null;
  return Number(today.slice(8, 10)) / daysInMonth(month);
}
