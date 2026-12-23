import { PRIMARY_ID, SECONDARY_ID } from "../../domain/Identity.ts";
import { memberLabels } from "#domain/MemberLabels.ts";
// What the Payments list and the payment editor say about a payment, as app.html said it.
import type { DashboardData, Owner, Transaction } from "#domain/contracts.ts";
import { dateFormat, eur } from "#domain/format.ts";

export const MEMBERS: Readonly<Record<Owner, string>> = {
  [PRIMARY_ID]: memberLabels.member1,
  [SECONDARY_ID]: memberLabels.member2,
  joint: "Joint",
};

export const accountLabel = (data: DashboardData, t: Transaction) => data.model.accounts[t.account]?.label || t.account;

/** Newest day first, then the bank's own time when it has one, then when the scanner first saw the row. */
export const paymentOrder = (
  a: Pick<Transaction, "date" | "time" | "scanned_at" | "amount">,
  b: Pick<Transaction, "date" | "time" | "scanned_at" | "amount">,
) => {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const ta = typeof a.time === "number" ? a.time : -1;
  const tb = typeof b.time === "number" ? b.time : -1;
  if (ta !== tb && (ta >= 0 || tb >= 0)) return tb - ta; // known payment times come first, newest on top
  if (a.scanned_at !== b.scanned_at) return a.scanned_at < b.scanned_at ? 1 : -1;
  return a.amount - b.amount;
};

export const bankLogoSrc = (data: DashboardData, account: string) => {
  const domain = data.model.accounts[account]?.domain;
  return (domain && data.logos[domain]) || null;
};

export const money = (t: Transaction) => (t.amount < 0 ? "-" : "") + eur(Math.abs(t.amount), 2);

const dayMonth = dateFormat({ day: "numeric", month: "long" });
const weekdayDayMonthYear = dateFormat({ weekday: "long", year: "numeric", day: "numeric", month: "long" });
export const longDay = (date: string, year = false) => (year ? weekdayDayMonthYear : dayMonth)(new Date(date + "T00:00:00"));

// A date `days` before `today`, both as YYYY-MM-DD.
export const daysBefore = (today: string, days: number) =>
  new Date(Date.parse(today + "T12:00:00Z") - days * 864e5).toISOString().slice(0, 10);

export const dayLabel = (date: string, today: string) =>
  date === today ? "Today" : date === daysBefore(today, 1) ? "Yesterday" : longDay(date);

// A transfer between two of the family's accounts shows up twice, once on each statement.
export interface TransferPair {
  readonly out: Transaction;
  readonly in: Transaction;
}

type TransferAccounts = Readonly<Record<string, { readonly label: string; readonly bank: string }>>;
type TransferLeg = Pick<Transaction, "account" | "owner">;

export const transferEndpoints = (accounts: TransferAccounts, pair: { readonly out: TransferLeg; readonly in: TransferLeg }) => {
  const describe = ({ account, owner }: TransferLeg) => ({
    full: accounts[account]?.label || account,
    bank: accounts[account]?.bank || "",
    owner: MEMBERS[owner],
  });
  const from = describe(pair.out);
  const to = describe(pair.in);
  const between = pair.out.owner !== pair.in.owner;
  const sameBank = from.bank !== "" && from.bank === to.bank;
  const endpoint = (leg: typeof from) => ({
    full: between ? `${leg.owner}: ${leg.full}` : leg.full,
    short: between ? `${leg.owner} · ${leg.bank || leg.full}` : sameBank ? leg.full : leg.bank || leg.full,
  });
  return { from: endpoint(from), to: endpoint(to) };
};

const dayNumber = (date: string) => Date.parse(date + "T12:00:00Z") / 864e5;
const pairsByTxns = new WeakMap<ReadonlyArray<Transaction>, ReadonlyMap<string, TransferPair>>();

// Pairs the two sides of each transfer, by both ids: opposite amounts within three days, landing with the person the
// sender's row names. A foreign-currency side may differ by up to 3% after conversion.
export function transferPairs(txns: ReadonlyArray<Transaction>): ReadonlyMap<string, TransferPair> {
  const known = pairsByTxns.get(txns);
  if (known) return known;
  const of = new Map<string, TransferPair>();
  const byId = new Map(txns.map((t) => [t.id, t]));
  for (const into of txns) {
    if (!into.transferFrom) continue;
    const out = byId.get(into.transferFrom);
    if (!out) continue;
    const pair = { out, in: into };
    of.set(out.id, pair).set(into.id, pair);
  }
  const ins = txns.filter((t) => t.flow === "transfer" && t.amount > 0 && t.peer);
  for (const t of txns) {
    if (of.has(t.id) || t.flow !== "transfer" || t.amount >= 0 || !t.peer) continue;
    const to = t.peer === "self" ? t.owner : t.peer;
    const tolerance = t.currency === "EUR" ? 0.01 : Math.max(0.01, -t.amount * 0.03);
    const u = ins.find(
      (u) =>
        !of.has(u.id) &&
        u.account !== t.account &&
        u.owner === to &&
        Math.abs(u.amount + t.amount) <= (u.currency === "EUR" ? tolerance : Math.max(tolerance, u.amount * 0.03)) &&
        Math.abs(dayNumber(u.date) - dayNumber(t.date)) <= 3,
    );
    if (u) {
      const pair = { out: t, in: u };
      of.set(t.id, pair).set(u.id, pair);
    }
  }
  pairsByTxns.set(txns, of);
  return of;
}
