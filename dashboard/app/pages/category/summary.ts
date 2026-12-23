import type { Transaction } from "#domain/contracts.ts";
import { sum } from "#components/stats/data.ts";

export function categorySummary(rows: ReadonlyArray<Pick<Transaction, "amount">>, spending?: number) {
  const payments = rows.filter((t) => t.amount < 0).length;
  const refunds = rows.filter((t) => t.amount > 0).length;
  const total = -sum(rows) || 0;
  const detail = [
    payments || !refunds ? (payments === 1 ? "1 payment" : `${payments} payments`) : "",
    refunds ? (refunds === 1 ? "1 refund" : `${refunds} refunds`) : "",
    spending !== undefined && total > 0 && spending >= total ? `${Math.round((total / spending) * 100)}% of spending` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return { total, detail };
}
