import { PRIMARY_ID, SECONDARY_ID } from "../../domain/Identity.ts";
import { memberLabels } from "#domain/MemberLabels.ts";
// The figures behind Yearly stats and the month and category pages, as app.html worked them out.
import { GROUPS } from "#domain/categories.ts";
import type { DashboardData, Owner, Transaction } from "#domain/contracts.ts";
import { count, dateFormat, monthLabel } from "#domain/format.ts";
import { counts, type Member } from "#domain/Member.ts";
import type { Theme } from "#domain/Theme.ts";
import { monthsOf } from "../../routes.ts";

export const WHO = [PRIMARY_ID, SECONDARY_ID, "joint"] as const;
export const MEMBERS: Readonly<Record<Owner, string>> = {
  [PRIMARY_ID]: memberLabels.member1,
  [SECONDARY_ID]: memberLabels.member2,
  joint: "Joint",
};

export interface Group {
  readonly id: string;
  readonly name: string;
  readonly slot: number;
  readonly cats: ReadonlyArray<string>;
}

const NAMES: Readonly<Record<number, readonly [string, string]>> = {
  1: ["travel", "Transport & travel"],
  2: ["food", "Food & drink"],
  3: ["health", "Health & learning"],
  4: ["shop", "Shopping"],
  5: ["fun", "Leisure"],
  6: ["give", "Giving & family"],
  7: ["home", "Home"],
  8: ["wedding", "Wedding"],
  0: ["other", "Other"],
};

export const STAT_GROUPS: ReadonlyArray<Group> = GROUPS.map(({ slot, cats }) => ({
  id: NAMES[slot][0],
  name: NAMES[slot][1],
  slot,
  cats,
}));
const OTHER = STAT_GROUPS.at(-1)!;
export const groupOf = (category: string): Group => STAT_GROUPS.find((g) => g.cats.includes(category)) ?? OTHER;
export const groupVar = (group: Group) => `var(--g${group.slot})`;

// What a stats page shows: whose payments, which month ("all" for the whole year), and the theme its charts draw in.
// Private mode is not part of it: amounts carry both readings and a CSS rule picks one.
export interface Selection {
  readonly data: DashboardData;
  readonly member: Member;
  readonly period: string;
  readonly theme: Theme;
}

// In cents, so a total doesn't depend on the order its payments are added in.
export const sum = (xs: ReadonlyArray<Pick<Transaction, "amount">>) => xs.reduce((a, t) => a + Math.round(t.amount * 100), 0) / 100;
export const spend = (xs: ReadonlyArray<Transaction>) => -sum(xs.filter((t) => t.flow === "expense"));
export const income = (xs: ReadonlyArray<Transaction>) => sum(xs.filter((t) => t.flow === "income"));

export const months = (sel: Selection) => monthsOf(sel.data.model);

// One render filters the same selection many times over (tiles, every section, every chart), so each (data,
// member, period) result is kept until the data loads again.
const scopedOf = new WeakMap<DashboardData, Map<string, ReadonlyArray<Transaction>>>();
export const scoped = (sel: Pick<Selection, "data" | "member" | "period">, ignorePeriod = false) => {
  let bySelection = scopedOf.get(sel.data);
  if (!bySelection) {
    bySelection = new Map();
    scopedOf.set(sel.data, bySelection);
  }
  const key = `${sel.member}|${ignorePeriod ? "*" : sel.period}`;
  let rows = bySelection.get(key);
  if (!rows)
    bySelection.set(
      key,
      (rows = sel.data.model.txns.filter(
        (t) => counts(sel.member, t.owner) && (ignorePeriod || sel.period === "all" || t.date.startsWith(sel.period)),
      )),
    );
  return rows;
};

export function reportActivity(rows: ReadonlyArray<Pick<Transaction, "category" | "flow" | "brand" | "amount">>) {
  const payments = rows.filter((t) => t.flow === "expense");
  const gifts = rows.filter((t) => t.category === "Wedding gifts");
  const costs = rows.filter((t) => t.category === "Wedding");
  return {
    gifts: sum(gifts),
    cost: -sum(costs),
    hasWedding: gifts.length + costs.length > 0,
    payments: payments.length,
    places: new Set(payments.map((t) => t.brand)).size,
    deposits: rows.filter((t) => t.flow === "income").length,
  };
}

const MONTHS = { short: dateFormat({ month: "short" }), long: dateFormat({ month: "long" }) };
export const monthShort = (ym: string, style: "short" | "long" = "short") => MONTHS[style](new Date(ym + "-01T00:00:00"));

// Only count the accounts and months represented in the selected person's transactions.
export function reportCoverage(rows: ReadonlyArray<Pick<Transaction, "date" | "account">>) {
  if (!rows.length) return "No transactions in this selection.";
  const accounts = new Set(rows.map((t) => t.account)).size;
  const dates = [...new Set(rows.map((t) => t.date.slice(0, 7)))].sort();
  const first = dates[0],
    last = dates[dates.length - 1];
  const range =
    first === last
      ? monthLabel(first)
      : first.slice(0, 4) === last.slice(0, 4)
        ? `${monthShort(first)}–${monthShort(last)} ${last.slice(0, 4)}`
        : `${monthLabel(first)} – ${monthLabel(last)}`;
  return `${range} · ${count(rows.length)} ${rows.length === 1 ? "transaction" : "transactions"} · ${accounts} ${accounts === 1 ? "account" : "accounts"}`;
}

const weekdayDayMonth = dateFormat({ weekday: "short", day: "numeric", month: "short" });
export const dayName = (d: string) => weekdayDayMonth(new Date(d + "T00:00:00"));

export const accountLabel = (data: DashboardData, t: Transaction) => data.model.accounts[t.account]?.label || t.account;

export function payer(t: Transaction): string {
  if (t.category === "Benefits (Kela)") return "Kela benefits";
  if (t.category === "Salary") {
    return "Salary";
  }
  if (t.category === "Wedding gifts") return "Wedding gifts";
  return "Other income";
}

export interface Merchant {
  readonly b: string;
  readonly t: number;
  readonly n: number;
  readonly domain: string;
}

// Shops in a set of payments, biggest spend first.
export function merchantsOf(xs: ReadonlyArray<Transaction>): Array<Merchant> {
  return groupsBy(xs, (t) => t.brand)
    .map(([b, v]) => ({ b, t: -sum(v), n: v.filter((t) => t.amount < 0).length, domain: v.find((t) => t.domain)?.domain || "" }))
    .filter((m) => m.t > 0.01)
    .sort((a, b) => b.t - a.t);
}

// Groups in first-seen order, as d3.groups keeps them.
export function groupsBy<T, K>(xs: Iterable<T>, key: (x: T) => K): Array<[K, Array<T>]> {
  const by = new Map<K, Array<T>>();
  for (const x of xs) {
    const k = key(x);
    const list = by.get(k);
    if (list) list.push(x);
    else by.set(k, [x]);
  }
  return [...by];
}
