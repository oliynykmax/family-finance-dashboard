type TransferLeg = {
  readonly account: string;
  readonly amount: number;
  readonly bank_merchant?: string;
  readonly currency: string;
  readonly date: string;
  readonly flow?: string;
  readonly merchant: string;
  readonly owner: string;
  readonly peer?: string;
  readonly source: string;
};

const day = (date: string) => Date.parse(date + "T00:00:00Z");

/** Monobank's live feed labels a Revolut card top-up "Від: MONOBANK" rather than naming its sender. Only match
 * uniquely in both directions, on the same owner and the named Monobank route. The two feeds value UAH differently. */
export function monobankTransferPairs<T extends TransferLeg>(rows: readonly T[]): ReadonlyArray<{ out: T; in: T }> {
  const debits = rows.filter(
    (r) =>
      r.flow === "transfer" &&
      r.peer === "self" &&
      r.account === `revolut_${r.owner}` &&
      r.currency === "EUR" &&
      r.amount < 0 &&
      /^mono(?:\*| )/.test(r.bank_merchant || r.merchant),
  );
  const credits = rows.filter(
    (r) =>
      r.source === "api" &&
      r.account === `monobank_${r.owner}` &&
      r.currency === "UAH" &&
      r.amount > 0 &&
      (r.bank_merchant || r.merchant) === "від monobank",
  );
  const byDebit = new Map<T, T[]>();
  const byCredit = new Map<T, number>();
  for (const credit of credits) {
    for (const debit of debits) {
      if (
        debit.owner !== credit.owner ||
        !(Math.abs(day(credit.date) - day(debit.date)) <= 86_400_000) ||
        Math.abs(credit.amount + debit.amount) > -debit.amount * 0.04
      )
        continue;
      const candidates = byDebit.get(debit) ?? [];
      candidates.push(credit);
      byDebit.set(debit, candidates);
      byCredit.set(credit, (byCredit.get(credit) ?? 0) + 1);
    }
  }
  return [...byDebit].flatMap(([out, candidates]) => {
    const into = candidates[0];
    return candidates.length === 1 && byCredit.get(into) === 1 ? [{ out, in: into }] : [];
  });
}
