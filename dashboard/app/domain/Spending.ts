import { analyticsTransactions } from "./Analytics.ts";
import type { Transaction } from "./contracts.ts";
import { counts, type Member } from "./Member.ts";

export interface CategorySpend {
  readonly category: string;
  readonly amount: number;
}

/**
 * Analytics' spending by category: a month's spending payments up to `today`, refunds netted into their category,
 * biggest first. Planning compares its budget with the same figures.
 */
export function monthSpending(txns: ReadonlyArray<Transaction>, member: Member, month: string, today: string): Array<CategorySpend> {
  const totals = new Map<string, number>();
  for (const t of analyticsTransactions(txns)) {
    if (t.flow !== "expense" || !counts(member, t.owner) || !t.date.startsWith(month) || t.date > today) continue;
    totals.set(t.category, (totals.get(t.category) ?? 0) + Math.round(t.amount * 100));
  }
  return [...totals]
    .map(([category, cents]) => ({ category, amount: -cents / 100 }))
    .filter((row) => Math.abs(row.amount) >= 0.005)
    .sort((a, b) => b.amount - a.amount);
}
