import { analyticsTransactions } from "./Analytics.ts";
import type { Transaction } from "./contracts.ts";
import { counts, type Member } from "./Member.ts";
import { monthSpending } from "./Spending.ts";

export interface MonthTotals {
  readonly month: string;
  readonly earned: number;
  readonly spent: number;
}

export interface MonthSpend {
  readonly month: string;
  readonly amount: number;
}

/** The months Analytics' History lists: every month with data up to the selected one, newest first. */
export const historyMonths = (months: ReadonlyArray<string>, through: string) => months.filter((m) => m <= through).reverse();

/**
 * Each month's income and spending up to `today`. Spent is Analytics' total for the month, so a month's row matches
 * the donut when it is the selected month.
 */
export function monthTotals(
  txns: ReadonlyArray<Transaction>,
  member: Member,
  months: ReadonlyArray<string>,
  today: string,
): Array<MonthTotals> {
  const earned = new Map<string, number>();
  for (const t of analyticsTransactions(txns)) {
    if (t.flow !== "income" || !counts(member, t.owner) || t.date > today) continue;
    const month = t.date.slice(0, 7);
    earned.set(month, (earned.get(month) ?? 0) + Math.round(t.amount * 100));
  }
  return months.map((month) => ({
    month,
    earned: (earned.get(month) ?? 0) / 100,
    spent: monthSpending(txns, member, month, today).reduce((cents, row) => cents + Math.round(row.amount * 100), 0) / 100,
  }));
}

/** One category's spending in each month, as Analytics' donut counts it, and the categories with any, biggest first. */
export function categoryHistory(txns: ReadonlyArray<Transaction>, member: Member, months: ReadonlyArray<string>, today: string) {
  const byMonth = months.map((month) => new Map(monthSpending(txns, member, month, today).map((row) => [row.category, row.amount])));
  const totals = new Map<string, number>();
  for (const spent of byMonth) for (const [category, amount] of spent) totals.set(category, (totals.get(category) ?? 0) + amount);
  const categories = [...totals]
    .filter(([, total]) => total >= 0.005)
    .sort((a, b) => b[1] - a[1])
    .map(([category]) => category);
  const of = (category: string): Array<MonthSpend> => months.map((month, i) => ({ month, amount: byMonth[i]?.get(category) ?? 0 }));
  return { categories, of };
}
