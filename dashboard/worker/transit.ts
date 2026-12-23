import { reporting } from "../core/reporting.ts";
import type { FeedRow } from "../core/feeds.ts";
import type { Balance } from "../app/domain/NetWorth.ts";

export type Observed = FeedRow & { scanned_at: string; changed?: boolean };
export type Estimate = { id: string; from: string; to: string; eur: number; started: string; debitDate: string; resolved?: boolean };
type Account = { account: string; iban: string };
const normalized = (iban: string) => iban.replace(/\s/g, "").toUpperCase();
const amount = (balances: ReadonlyArray<Balance>, feed: string) => balances.filter((b) => b.feed === feed).reduce((s, b) => s + b.eur, 0);
const sameMoney = (a: number, b: number) => Math.abs(a - b) < 0.01;
const windowMs = 72 * 60 * 60 * 1000;

/** A bounded estimate based on isolated balance changes, not proof of inclusion. */
export function reconcileTransit(
  accounts: ReadonlyArray<Account>,
  rows: ReadonlyArray<Observed>,
  before: ReadonlyArray<Balance>,
  after: ReadonlyArray<Balance>,
  previousAt: string,
  at: string,
  active: ReadonlyArray<Estimate>,
  fresh: ReadonlySet<string>,
): Estimate[] {
  const ibans = new Map<string, string[]>();
  const accountIbans = new Map<string, string>();
  for (const a of accounts) {
    const iban = normalized(a.iban);
    if (iban) {
      ibans.set(iban, [...new Set([...(ibans.get(iban) ?? []), a.account])]);
      accountIbans.set(a.account, iban);
    }
  }
  const destination = (r: Observed) => {
    const owners = ibans.get(normalized(r.iban));
    return owners?.length === 1 && owners[0] !== r.account ? owners[0] : undefined;
  };
  const canObserve = (from: string, to: string) => fresh.has(from) && fresh.has(to);
  const helsinkiDay = new Date(at).toLocaleDateString("sv-SE", { timeZone: reporting.timeZone });
  const today = Date.parse(helsinkiDay + "T00:00:00Z");
  const recent = rows.filter((r) => {
    const day = Date.parse(r.date + "T00:00:00Z");
    return Number.isFinite(day) && day <= today && today - day <= windowMs;
  });
  const creditCandidates = (e: Estimate) =>
    recent.filter((r) => r.account === e.to && r.currency === "EUR" && sameMoney(r.amount, e.eur) && r.date >= e.debitDate);
  const surviving = active
    .filter((e) => Date.parse(at) - Date.parse(e.started) < windowMs)
    .map((e) => {
      if (e.resolved || !canObserve(e.from, e.to)) return e;
      // A reversal returns the money to the sender; do not keep counting it as in transit.
      if (
        sameMoney(amount(after, e.from) - amount(before, e.from), e.eur) &&
        recent.some(
          (r) =>
            r.changed &&
            r.account === e.from &&
            r.currency === "EUR" &&
            sameMoney(r.amount, e.eur) &&
            normalized(r.iban) === accountIbans.get(e.to),
        )
      )
        return { ...e, resolved: true };
      const credits = creditCandidates(e);
      const c = credits[0];
      if (
        credits.length === 1 &&
        c &&
        c.changed &&
        (!normalized(c.iban) || normalized(c.iban) === accountIbans.get(e.from)) &&
        active.filter((x) => !x.resolved && x.to === e.to && sameMoney(x.eur, e.eur)).length === 1 &&
        sameMoney(amount(after, e.to) - amount(before, e.to), e.eur)
      )
        return { ...e, resolved: true };
      return e;
    });
  for (const r of recent) {
    const to = destination(r);
    if (!r.changed || !to || r.currency !== "EUR" || r.amount >= 0 || !canObserve(r.account, to)) continue;
    if (surviving.some((x) => x.id === r.id) || !before.some((b) => b.feed === r.account) || !before.some((b) => b.feed === to)) continue;
    const debits = recent.filter(
      (x) => x.account === r.account && x.currency === "EUR" && sameMoney(x.amount, r.amount) && destination(x) === to,
    );
    if (debits.length !== 1 || !sameMoney(amount(after, r.account) - amount(before, r.account), r.amount)) continue;
    // Any destination change or plausible credit makes balance inclusion ambiguous.
    const e = { id: r.id, from: r.account, to, eur: -r.amount, started: r.scanned_at, debitDate: r.date };
    if (
      Date.parse(at) - Date.parse(e.started) >= windowMs ||
      !sameMoney(amount(after, to), amount(before, to)) ||
      creditCandidates(e).length
    )
      continue;
    surviving.push(e);
  }
  void previousAt;
  return surviving;
}
