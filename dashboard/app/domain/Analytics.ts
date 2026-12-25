/** Keep actual ledger and account data intact; only analytical views use this selection. */
export function analyticsTransactions<T extends { readonly excludedFromAnalytics?: true }>(txns: readonly T[]): T[] {
  return txns.filter((t) => !t.excludedFromAnalytics);
}
