import { PRIMARY_ID, LEGACY_SECONDARY_ID, OWNER_IDS, household, type ResolvedHousehold, rosterOwners, rosterLabel, accountFor } from "../app/domain/Identity.ts";
// Turns raw transactions (statement history and live bank rows) into what the dashboard shows: a category, flow,
// brand and map place for every row, plus subscriptions and account coverage. A port of pipeline/build.py and
// pipeline/places.py; `bun test` checks it against the Python build on the statement history.
//
// Rule files that match nothing become `problems` instead of errors, so a new bank row never blanks the dashboard.

import { merchantKey } from "./merchant.ts";
import { monobankTransferPairs } from "./monobank-transfers.ts";
import type { AnalyticsExclusion, Deletion, Edit, Model, RawRow, Rules } from "../app/domain/contracts.ts";

export type { Model, Transaction } from "../app/domain/contracts.ts";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Flow = "expense" | "income" | "transfer" | "offset";
/** A raw row while the model works on it: the categorization fields are filled in step by step. */
type Row = Mutable<RawRow> & {
  flow?: Flow;
  category?: string;
  peer?: string;
  confidence?: string;
  note?: string;
  brand: string;
  domain: string;
  paid?: string;
  loc?: string;
  city?: string;
  bank_merchant?: string;
  edited?: string;
  merchantName?: string;
  transferFrom?: string;
};
type Merchants = Rules["merchants"];
type Category = {
  category: string;
  confidence?: string;
  income_category?: string;
  note?: string;
  via?: string;
};
type Suggestions = Record<string, { category: string; note?: string }>;
type EditRow = typeof Edit.Type;
type DeletionRow = typeof Deletion.Type;
type Match = Readonly<Record<string, unknown>>;
type Subscription = Model["subscriptions"][number];

export const SPENDING = [
  "Groceries",
  "Restaurants & cafes",
  "Alcohol & bars",
  "Transport",
  "Travel & hotels",
  "Rent & housing",
  "Utilities & phone",
  "Subscriptions & software",
  "Shopping & household",
  "Clothing",
  "Electronics",
  "Health & beauty",
  "Sports & hobbies",
  "Entertainment & events",
  "Education",
  "Gifts & donations",
  "Family support",
  "Wedding",
  "Fees & charges",
  "Cash withdrawal",
  "Other spending",
];
export const INCOME = [
  "Salary",
  "Benefits (Kela)",
  "Wedding gifts",
  "Gifts received",
  "Reimbursements",
  "Interest & rewards",
  "Refunds",
  "Other income",
];

// Family transfer patterns, matched on the merchant key. "self" means another account of the same owner.
const FAMILY: ReadonlyArray<readonly [RegExp, string]> = [
  [/^monobank$/, "self"],
  [/pocket|savings|flexible cash funds|^exchanged to|^open banking top-up$/, "self"],
  [/^bybit eu gmbh$/, "bybit"],
  [/^fxflat bank$|^trading eu gmbh|^adyen|^jp morgan bank deposit$/, "t212"],
];

type AccountMetadata = readonly [string, string, string, string];
export function accountCatalog(roster: ResolvedHousehold = household): Readonly<Record<string, AccountMetadata>> {
  const accounts: Record<string, AccountMetadata> = {};
  const ids = roster.members.map((m) => m.id);
  const primary = ids[0]; const secondary = ids[1];
  const labelFor = (id: string) => rosterLabel(roster, id);
  const revolut = (id: string) => {
    accounts[accountFor("revolut", id)] = [`Revolut (${labelFor(id)})`, "Revolut", "Personal account", "revolut.com"];
  };
  const monobank = (id: string) => {
    accounts[accountFor("monobank", id)] = [`Monobank (${labelFor(id)}, UAH)`, "Monobank", "Card in UAH", "monobank.ua"];
  };
  const nordea = (id: string) => {
    accounts[accountFor("nordea", id)] = [`Nordea (${labelFor(id)})`, "Nordea", "Current account", "nordea.fi"];
  };
  const op = (id: string) => {
    accounts[accountFor("op", id)] = [`OP (${labelFor(id)})`, "OP", "Current account", "op.fi"];
  };
  // Retain original account keys and order for existing installations.
  revolut(primary);
  accounts.op = ["OP current account", "OP", "Current account", "op.fi"];
  accounts.bybit = ["Bybit EU", "Bybit EU", "Exchange", "bybit.eu"];
  accounts.t212 = ["Trading 212 card", "Trading 212", "Card", "trading212.com"];
  monobank(primary);
  if (secondary) revolut(secondary);
  nordea(primary);
  if (secondary) {
    nordea(secondary);
    monobank(secondary);
    op(secondary);
  }
  for (const id of ids.slice(1)) {
    accounts[accountFor("t212", id)] = [`Trading 212 card (${labelFor(id)})`, "Trading 212", "Card", "trading212.com"];
    accounts[accountFor("bybit", id)] = [`Bybit EU (${labelFor(id)})`, "Bybit EU", "Exchange", "bybit.eu"];
  }
  for (const id of ids.slice(2)) {
    revolut(id);
    monobank(id);
    nordea(id);
    op(id);
  }
  if (roster.joint) accounts.revolut_joint = ["Revolut joint", "Revolut", "Joint account", "revolut.com"];
  accounts.cash = ["Cash", "Cash", "Cash", ""];
  return accounts;
}
export const ACCOUNTS = accountCatalog();

const GAPS: string[] = [];

// Categories where a steady monthly charge is a subscription; rent and transfers to people are recurring but not subscriptions.
const SUBSCRIPTION_CATEGORIES = new Set([
  "Subscriptions & software",
  "Utilities & phone",
  "Entertainment & events",
  "Sports & hobbies",
  "Education",
  "Health & beauty",
]);

const round2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
const dayNum = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
const isoDay = (n: number) => new Date(n * 864e5).toISOString().slice(0, 10);
const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const order = (a: Row, b: Row) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : (a.seq ?? 1e9) - (b.seq ?? 1e9) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const field = (r: Row, k: string): unknown => (r as Record<string, unknown>)[k];
const matches = (r: Row, want: Match) => Object.entries(want).every(([k, v]) => field(r, k) === v);

export function familyPeer(
  row: Pick<RawRow, "account" | "kind" | "merchant"> & Partial<Pick<RawRow, "owner">>,
  aliases: Readonly<Record<string, string>> = {},
  patterns: ReadonlyArray<{ pattern: string; peer: string }> = [],
  owners: readonly string[] = OWNER_IDS,
  accounts: ReadonlySet<string> = new Set(),
): string | null {
  const alias = Object.hasOwn(aliases, row.merchant) ? aliases[row.merchant] : undefined;
  if (alias && [...owners, "self", "cash"].includes(alias)) return alias;
  for (const entry of patterns.slice(0, 100)) {
    if (![...owners, "self", "cash"].includes(entry.peer) || entry.pattern.length > 300 || row.merchant.length > 300) continue;
    try {
      if (new RegExp(entry.pattern).test(row.merchant)) return entry.peer;
    } catch {
      /* Invalid local rule is ignored. */
    }
  }
  if ((row.account === "op" || row.account.startsWith("op_")) && row.kind === "CASH DEPOSIT") return "cash";
  for (const [pat, peer] of FAMILY) {
    if (pat.test(row.merchant)) {
      if (peer === "t212" || peer === "bybit") {
        if ((peer === "t212" && row.account === "t212") || row.account.startsWith(peer + "_") ||
            (row.owner && accounts.has(accountFor(peer, row.owner)))) return "self";
        return PRIMARY_ID;
      }
      return peer;
    }
  }
  return null;
}

// A key the rules do not know yet often extends one they do: "wolt helsinki" (OP adds the city through the API),
// "sodexo hy". The longest known key that starts it at a word boundary wins.
function nearestKnown(key: string, cats: Merchants) {
  let best: string | null = null;
  for (const k of Object.keys(cats)) {
    if (k.length >= 3 && key.startsWith(k) && /[\s.*-]/.test(key[k.length] ?? "") && (!best || k.length > best.length)) best = k;
  }
  return best;
}

function classify(
  row: Row,
  cats: Merchants,
  suggestions: Suggestions,
  merchantName?: string,
  aliases: Readonly<Record<string, string>> = {},
  patterns: ReadonlyArray<{ pattern: string; peer: string }> = [],
  incomeEvents: ReadonlyArray<{
    date: string;
    accounts: ReadonlyArray<string>;
    category: string;
  }> = [],
  owners: readonly string[] = OWNER_IDS,
  accounts: ReadonlySet<string> = new Set(),
) {
  if (
    row.source === "api" &&
    row.account.startsWith("revolut_") &&
    !row.iban &&
    (row.counterparty === `To ${row.currency}` || row.counterparty === `From ${row.currency}`) &&
    row.details === `Reference: ${row.counterparty}`
  ) {
    Object.assign(row, { flow: "transfer", category: "Transfer", peer: "", confidence: "high", note: "Revolut internal transfer" });
    return;
  }
  const peer = familyPeer(row, aliases, patterns, owners, accounts);
  if (peer) {
    Object.assign(row, { flow: "transfer", peer: peer === row.owner ? "self" : peer, category: "Transfer" });
    return;
  }
  if (merchantName) {
    row.merchantName = merchantName;
    row.merchant = merchantKey({ account: "", kind: "", counterparty: merchantName }) || merchantName.toLowerCase();
  }
  // A pending bank payment can arrive without any shop name yet; "(blank)" is for statement cash withdrawals.
  if (row.pending && !row.merchant && !row.kind) row.kind = "Pending payment";
  let c: Category | undefined =
    row.pending && !row.merchant
      ? { category: "Other spending", confidence: "unknown", note: "The bank hasn't named the shop yet" }
      : cats[row.merchant || "(blank)"];
  if (!c && row.merchant) {
    const near = nearestKnown(row.merchant, cats);
    if (near) c = { ...cats[near], confidence: "medium", via: near };
  }
  if ((row.account === "bybit" || row.account.startsWith("bybit_")) && row.kind === "Card refund" && !c)
    c = { category: "Other spending", confidence: "unknown", note: "Bybit Card refund" };
  if ((row.account === "t212" || row.account.startsWith("t212_")) && row.kind === "Interest on cash")
    c = { category: "Interest & rewards", confidence: "high", note: "Trading 212 interest" };
  if ((row.account === "t212" || row.account.startsWith("t212_")) && row.kind === "Free equity shares")
    c = { category: "Interest & rewards", confidence: "high", note: "Trading 212 promo shares" };
  if (row.kind === "ATM WITHDRAWAL") c = { category: "Cash withdrawal", confidence: "high", note: "ATM" };
  const suggested = suggestions[row.merchant];
  if (!c && suggested) c = { ...suggested, confidence: "suggested" };
  const income = row.amount > 0;
  if (!c) c = { category: income ? "Other income" : "Other spending", confidence: "unknown", note: "New merchant, not in the rules yet" };
  let cat = income && c.income_category ? c.income_category : c.category;
  if (!income && INCOME.includes(cat)) cat = "Other spending";
  if (income) {
    const event = incomeEvents.find((e) => e.date === row.date && e.accounts.includes(row.account) && INCOME.includes(e.category));
    if (event) cat = event.category;
  }
  // Money back from a shop lowers spending in that shop's category instead of counting as income.
  row.flow = SPENDING.includes(cat) ? "expense" : "income";
  row.category = cat;
  row.confidence = c.confidence ?? "";
  row.note = c.note ?? "";
}

function applyRebook(rows: Row[], rebook: Rules["rebook"], problems: string[]) {
  for (const o of rebook) {
    const months = o.months ?? (o.month ? [o.month] : []);
    const hits = rows.filter((r) => matches(r, o.row)).sort(order);
    if (hits.length !== months.length) {
      problems.push(`rebook "${o.note}": matched ${hits.length} rows, expected ${months.length}`);
      continue;
    }
    hits.forEach((r, i) => {
      const month = months[i];
      r.note = o.note;
      if (r.date.startsWith(month)) return;
      const [y = 0, m = 0] = month.split("-").map(Number);
      r.paid = r.date;
      r.date = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
    });
  }
}

function applyOffsets(rows: Row[], offsets: Rules["offsets"], problems: string[]) {
  for (const o of offsets) {
    const legs: Row[] = [];
    for (const want of o.rows) {
      const hits = rows.filter((r) => matches(r, want));
      if (hits.length !== 1) problems.push(`offset "${o.note}": a leg matched ${hits.length} rows`);
      else legs.push(hits[0]);
    }
    if (legs.length !== o.rows.length) continue;
    if (Math.abs(legs.reduce((s, r) => s + r.amount, 0)) > 0.005) {
      problems.push(`offset "${o.note}" does not net to zero`);
      continue;
    }
    for (const r of legs) Object.assign(r, { flow: "offset", category: "Paid back", peer: "", confidence: "high", note: o.note });
  }
}

function applyOverrides(rows: Row[], overrides: Rules["overrides"], problems: string[]) {
  for (const rule of overrides) {
    const want = Object.entries(rule.match).map(([k, v]) => [k, Array.isArray(v) ? (v as unknown[]) : [v]] as const);
    const ranged = "min" in rule || "max" in rule;
    const lo = rule.min ?? 0;
    const hi = rule.max ?? Infinity;
    const hits = rows.filter(
      (r) =>
        want.every(([k, v]) => v.includes(field(r, k))) &&
        (!ranged || (r.flow === "expense" && r.amount < 0 && lo <= -r.amount && -r.amount < hi)),
    );
    if (!hits.length) problems.push(`override "${rule.note}" matches no rows`);
    for (const r of hits) Object.assign(r, rule.set, { note: rule.note });
  }
}

// Monthly charges: the same place, a similar amount (prices may drift), about a month apart.
// Same-day identical charges are one billing of several seats (two cinema passes).
function detectSubscriptions(rows: readonly Row[], today: string, merchants: Merchants): Subscription[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.flow === "expense" && r.amount < 0 && SUBSCRIPTION_CATEGORIES.has(r.category ?? "")) {
      const k = `${r.brand}\u0000${r.owner}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    }
  }
  const plans = Object.fromEntries(
    Object.entries(merchants)
      .filter(([, c]) => c.plan)
      .map(([k, c]) => [k, c.plan]),
  );
  const found: Subscription[] = [];
  for (const xs of groups.values()) {
    type Bill = { date: string; amount: number; seats: number };
    const bills = new Map<string, Bill>();
    for (const r of xs) {
      const k = `${r.date}|${r.amount}`;
      if (!bills.has(k)) bills.set(k, { date: r.date, amount: -r.amount, seats: 0 });
      bills.get(k)!.seats++;
    }
    const events = [...bills.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let best: Bill[] = [];
    for (let i = 0; i < events.length; i++) {
      const chain = [events[i]];
      for (const e of events.slice(i + 1)) {
        const prev = chain.at(-1)!;
        if (dayNum(e.date) - dayNum(prev.date) >= 20 && e.seats === prev.seats && Math.abs(e.amount - prev.amount) <= 0.45 * prev.amount)
          chain.push(e);
      }
      if (chain.length > best.length) best = chain;
    }
    const first = xs[0];
    const category = first.category ?? "";
    if (best.length < (category === "Subscriptions & software" ? 2 : 3)) continue;
    const gaps = best.slice(1).map((b, i) => dayNum(b.date) - dayNum(best[i].date));
    const regular = gaps.filter((g) => (g >= 20 && g <= 40) || (g >= 50 && g <= 70)).length / gaps.length;
    const last = best.at(-1)!;
    const similar = events.filter((e) => Math.abs(e.amount - last.amount) <= 0.45 * last.amount);
    const mg = median(gaps);
    if (!(mg >= 25 && mg <= 35 && regular >= 0.7 && best.length >= 0.6 * similar.length)) continue; // irregular, or a top-up
    const plan = plans[first.merchant];
    const share = plan ? plan.seats / plan.of : 1; // the other members pay us back the rest
    found.push({
      brand: first.brand,
      owner: first.owner,
      category,
      domain: first.domain,
      amount: round2(last.amount * last.seats * share),
      seats: last.seats,
      first: best[0].date,
      last: last.date,
      charges: best.length,
      total: round2(best.reduce((s, e) => s + e.amount * e.seats, 0) * share),
      active: dayNum(today) - dayNum(last.date) <= 45,
      ...(plan ? { plan: { ...plan, billed: round2(last.amount) } } : {}),
    });
  }
  return found.sort((a, b) => Number(a.active) - Number(b.active) || b.amount - a.amount);
}

// --- Spending map: which city a card payment happened in (pipeline/places.py) ---

const CITIES: Record<string, string[]> = {
  Helsinki: ["helsinki", "helsingin", "hgin", "hki"],
  Vantaa: ["vantaa", "vantaan"],
  Espoo: ["espoo", "espoon"],
  Kerava: ["kerava"],
  Lappeenranta: ["lappeenranta", "lappeenrannan", "sammonlahti", "sammonlahden", "sammonlaht"],
  Kouvola: ["kouvola"],
  Mikkeli: ["mikkeli"],
  Turku: ["turku"],
  Hämeenlinna: ["hameenlinna", "hämeenlinna"],
  Tallinn: ["tallinn", "harjumaa"],
  Amsterdam: ["amsterdam"],
  Luton: ["luton"],
  Bolzano: ["bolzano", "bozen"],
  Venice: ["venezia", "venice"],
  Milan: ["milano", "milan"],
  Bergamo: ["bergamo"],
  Brno: ["brno"],
  Warsaw: ["warsaw", "warszawa"],
  Przemyśl: ["przemysl", "przemyśl"],
  Kyiv: ["kyiv", "kiev"],
  Dnipro: ["dnipro", "dnepropetr", "dnipropetrovs", "dnipropetrovsk"],
};
const FINLAND = new Set(["Helsinki", "Vantaa", "Espoo", "Kerava", "Lappeenranta", "Kouvola", "Mikkeli", "Turku", "Hämeenlinna"]);
const CITY_OF_ALIAS: Record<string, string> = Object.fromEntries(Object.entries(CITIES).flatMap(([c, al]) => al.map((a) => [a, c])));
// Python's \b is Unicode-aware; JavaScript's is not, so the word edges are spelled out.
const ALIAS = new RegExp(`(?<![\\p{L}\\p{N}_])(${Object.keys(CITY_OF_ALIAS).join("|")})(?![\\p{L}\\p{N}_])`, "u");
const MAPPED = new Set([
  "Groceries",
  "Restaurants & cafes",
  "Alcohol & bars",
  "Shopping & household",
  "Clothing",
  "Electronics",
  "Health & beauty",
  "Sports & hobbies",
  "Entertainment & events",
  "Wedding",
  "Travel & hotels",
]);

function isCard(r: Row) {
  const a = r.account;
  return (
    (a === accountFor("revolut", LEGACY_SECONDARY_ID) && r.details.includes("| Card")) ||
    (a.startsWith("revolut_") && r.kind === "Merchant") ||
    ((a === "t212" || a.startsWith("t212_") || a.startsWith("nordea_")) && r.kind === "Card purchase") ||
    ((a === "op" || a.startsWith("op_")) && r.kind === "CARD PAYMENT")
  );
}

function namedCity(r: Row) {
  const d = r.details;
  let text = "";
  if (r.account === accountFor("revolut", LEGACY_SECONDARY_ID)) text = d.split(" | ").find((s) => s.startsWith("To: ")) ?? "";
  else if (r.account.startsWith("nordea_")) text = d.split(" | ").at(-1) ?? "";
  else if (r.account === "op" || r.account.startsWith("op_")) text = d.split(" | ")[0] ?? "";
  const m = [r.brand, r.counterparty, text].join(" ").toLowerCase().match(ALIAS);
  return m ? (CITY_OF_ALIAS[m[1]] ?? "") : "";
}

function locate(rows: readonly Row[], places: Rules["places"]) {
  const online = new Set(places.online);
  const fixed = places.brand_city;
  const xs = rows.filter(
    (r) =>
      r.flow === "expense" &&
      r.amount < 0 &&
      MAPPED.has(r.category ?? "") &&
      !online.has(r.brand) &&
      (isCard(r) || ALIAS.test(r.brand.toLowerCase())),
  );
  for (const r of xs) r.city = fixed[r.brand] || namedCity(r);
  const seen = new Map<string, Set<string>>(); // a trip abroad is one person's, so a foreign city only carries to that person's payments
  const add = (k: string, c: string) => (seen.get(k) ?? seen.set(k, new Set()).get(k)!).add(c);
  for (const r of xs) if (r.city) add(FINLAND.has(r.city) ? `${r.brand}\u0000` : `${r.brand}\u0000${r.owner}`, r.city);
  for (const r of xs) {
    const cities = new Set([...(seen.get(`${r.brand}\u0000`) ?? []), ...(seen.get(`${r.brand}\u0000${r.owner}`) ?? [])]);
    if (!r.city && cities.size === 1) r.city = [...cities][0];
  }
  const days = new Map<string, Map<string, number>>();
  for (const r of xs) {
    if (!r.city) continue;
    const k = `${r.owner}|${r.date}`;
    const m = days.get(k) ?? days.set(k, new Map()).get(k)!;
    m.set(r.city, (m.get(r.city) ?? 0) + 1);
  }
  for (const r of xs) {
    if (r.city) continue;
    const d = dayNum(r.date);
    for (const gap of [0, 1, -1, 2, -2, 3, -3]) {
      const near = days.get(`${r.owner}|${isoDay(d + gap)}`);
      if (near) {
        // Counter.most_common keeps first-seen order on ties
        let top: [string, number] | null = null;
        for (const [c, n] of near) if (!top || n > top[1]) top = [c, n];
        r.city = top![0];
        break;
      }
    }
  }
  return xs.filter((r) => r.city);
}

/**
 * rows: raw transactions ({id, seq?, date, account, owner, amount, amount_orig, currency, counterparty, kind, details, merchant, peer?, ...}).
 * rules: {merchants, brands, offsets, rebook, overrides, places}. suggestions: merchant key -> proposed {category, note}.
 */
// Bank API rows overlap the statements until the next statement is imported. API rows up to an account's last
// statement day are dropped, but first they teach which statement merchant each bank-API name means: Revolut's API
// says "mob.pay*vr matkalla" where its statement says "VR". A name pairs with the statement row of the same account
// and amount within 3 days when that row is the only candidate, and becomes an alias when most of its pairs agree.
export function learnAliases(api: readonly Row[], statements: readonly Row[], cats: Merchants): Record<string, string> {
  const byAmount = Map.groupBy(statements, (s) => `${s.account}|${s.amount}`);
  const votes = new Map<string, Map<string, number>>();
  for (const r of api) {
    if (!r.merchant || cats[r.merchant]) continue;
    const near = (byAmount.get(`${r.account}|${r.amount}`) ?? []).filter((s) => Math.abs(dayNum(s.date) - dayNum(r.date)) <= 3);
    if (near.length !== 1 || !near[0].merchant || near[0].merchant === r.merchant) continue;
    const pair = near[0].merchant;
    const v = votes.get(r.merchant) ?? votes.set(r.merchant, new Map()).get(r.merchant)!;
    v.set(pair, (v.get(pair) ?? 0) + 1);
  }
  const aliases: Record<string, string> = {};
  for (const [key, v] of votes) {
    const [best, n] = [...v].sort((a, b) => b[1] - a[1])[0];
    const total = [...v.values()].reduce((a, b) => a + b, 0);
    if (n * 3 >= total * 2) aliases[key] = best;
  }
  return aliases;
}

/** Which API rows the statements already hold. A statement covers its days before the last in full, but its last day
 * only up to the export: there an API row is covered only by a statement row of the same amount, one for one. The
 * amount is the original currency's, since Monobank's API and statement rows convert to EUR at different rates. */
export function statementCovered(raw: readonly RawRow[]): (r: RawRow) => boolean {
  const last: Record<string, string> = {};
  for (const r of raw) if (r.source !== "api" && r.date > (last[r.account] ?? "")) last[r.account] = r.date;
  const key = (r: RawRow) => `${r.account}|${r.amount_orig}`;
  const onLastDay = new Map<string, number>(); // account|amount -> statement rows left to pair on the last day
  for (const r of raw) if (r.source !== "api" && r.date === last[r.account]) onLastDay.set(key(r), (onLastDay.get(key(r)) ?? 0) + 1);
  const covered = new Set<RawRow>();
  for (const r of raw) {
    if (r.source !== "api" || r.date > (last[r.account] ?? "")) continue;
    if (r.date < last[r.account]) covered.add(r);
    else {
      const left = onLastDay.get(key(r)) ?? 0;
      if (left > 0) {
        onLastDay.set(key(r), left - 1);
        covered.add(r);
      }
    }
  }
  return (r) => covered.has(r);
}

function cutOver(raw: readonly RawRow[], cats: Merchants) {
  const covered = statementCovered(raw);
  const work = (r: RawRow): Row => ({ ...r, brand: "", domain: "" });
  const aliases = learnAliases(raw.filter(covered).map(work), raw.filter((r) => r.source !== "api").map(work), cats);
  const rows: Row[] = [];
  for (const r of raw) {
    if (covered(r)) continue;
    const row = work(r);
    const alias = aliases[row.merchant];
    if (row.source === "api" && alias) Object.assign(row, { bank_merchant: row.merchant, merchant: alias });
    rows.push(row);
  }
  return { rows, aliases };
}

function shopIdentity(r: Row) {
  return r.brand.trim().toLowerCase() + "\u0000" + r.domain.trim().toLowerCase();
}

function groupVerifiedShops(rows: readonly Row[]) {
  const identitiesByKey = new Map<string, Set<string>>();
  const groups = new Map<string, { key: string; rows: Row[]; keys: Set<string> }>();
  const identitiesByCanonicalKey = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, value: string) => {
    const values = map.get(key) ?? new Set<string>();
    values.add(value);
    map.set(key, values);
  };
  for (const r of rows) {
    if (r.flow !== "expense" || !r.merchant) continue;
    const identity = shopIdentity(r);
    add(identitiesByKey, r.merchant, identity);
    if (!r.domain || !r.brand.trim() || r.pending) continue;
    const key = merchantKey({ account: "", kind: "", counterparty: r.brand });
    if (!key) continue;
    const group = groups.get(identity) ?? { key, rows: [], keys: new Set<string>() };
    group.rows.push(r);
    group.keys.add(r.merchant);
    groups.set(identity, group);
    add(identitiesByCanonicalKey, key, identity);
  }
  for (const [identity, { key, rows, keys }] of groups) {
    if (keys.size < 2 || identitiesByCanonicalKey.get(key)?.size !== 1) continue;
    if ([...(identitiesByKey.get(key) ?? [])].some((other) => other !== identity)) continue;
    for (const r of rows) r.merchant = key;
  }
}

// Categories chosen in the dashboard: the payment's own choice, then its shop's choice.
function applyEdits(rows: Row[], edits: readonly EditRow[]) {
  const byTarget = new Map(edits.map((e) => [e.target, e]));
  const previous = new Map<Row, string>();
  for (const r of rows) {
    if (r.flow !== "expense") continue;
    previous.set(r, r.merchant);
    const displayedMerchant = r.brand.trim().toLowerCase();
    if (displayedMerchant === "lidl" || /^lidl(?:$| ?(?:helsinki|vantaa))/.test(r.merchant)) {
      Object.assign(r, { merchant: "lidl", brand: "Lidl", domain: "lidl.fi" });
      if (r.confidence === "unknown" && r.category === "Other spending") {
        Object.assign(r, { category: "Groceries", confidence: "high", note: "Lidl supermarket" });
      }
    } else if (displayedMerchant === "intersport" || /^intersport(?:$|[ -])/.test(r.merchant)) {
      Object.assign(r, { merchant: "intersport", brand: "Intersport", domain: "intersport.fi" });
    }
  }
  groupVerifiedShops(rows);
  for (const [r, previousMerchant] of previous) {
    const e = byTarget.get(`row:${r.id}`) ?? byTarget.get(`merchant:${r.merchant}`) ?? byTarget.get(`merchant:${previousMerchant}`);
    if (e) Object.assign(r, { category: e.category, confidence: "high", note: "Chosen in the dashboard", edited: e.target });
  }
}

export function buildModel(
  raw: readonly RawRow[],
  rules: Omit<Rules, "logos">,
  {
    today,
    suggestions = {},
    edits = [],
    deleted = [],
    analyticsExclusions = [],
    roster = household,
  }: {
    today?: string;
    suggestions?: Suggestions;
    edits?: readonly EditRow[];
    deleted?: readonly DeletionRow[];
    analyticsExclusions?: readonly (typeof AnalyticsExclusion.Type)[];
    roster?: ResolvedHousehold;
  } = {},
): Model & { aliases: Record<string, string> } {
  const owners = rosterOwners(roster);
  const catalog = accountCatalog(roster);
  if (raw.some((row) => !owners.includes(row.owner)))
    throw new Error("Ledger has unknown owners; preserve their IDs in the household configuration");
  const problems: string[] = [];
  const { rows: all, aliases } = cutOver(raw, rules.merchants);
  const merchantNames = new Map(edits.filter((e) => e.target.startsWith("name:")).map((e) => [e.target.slice(5), e.category]));
  const knownAccounts = new Set(all.map((r) => r.account));
  for (const r of all) {
    if (r.account === "cash") {
      Object.assign(r, r.amount < 0 ? { flow: "transfer", category: "Transfer" } : { flow: "income", category: "Wedding gifts" }, {
        peer: r.peer ?? "",
        confidence: "high",
        note: "Manual category",
      });
    } else
      classify(r, rules.merchants, suggestions, merchantNames.get(r.id), rules.transferAliases, rules.transferPatterns, rules.incomeEvents, owners, knownAccounts);
  }
  for (const r of all) {
    if ((r.account === "op" || r.account.startsWith("op_")) && r.kind === "CASH DEPOSIT")
      Object.assign(r, {
        peer: roster.joint && r.account === "op" ? "joint" : "cash",
        note: "Cash deposited",
      });
  }
  applyRebook(all, rules.rebook, problems);
  all.sort(order);
  applyOffsets(all, rules.offsets, problems);
  for (const r of all) {
    const b = rules.brands[r.merchant] ?? {};
    r.domain = b.domain || "";
    r.brand = b.brand || r.merchantName || r.counterparty || r.kind;
  }
  applyOverrides(all, rules.overrides, problems);
  applyEdits(all, edits);
  // Deleted payments still go through the rules above, so a rule matching one stays valid, then count nowhere.
  const gone = new Set(deleted.map((d) => d.id));
  const excluded = new Set(analyticsExclusions.map((d) => d.id));
  // Zero-value bank API authorizations are not payments. Keep the original ledger rows so a later booking can appear.
  const rows = all.filter((r) => !gone.has(r.id) && !(r.source === "api" && r.amount === 0 && r.amount_orig === 0));
  for (const { out, in: credit } of monobankTransferPairs(rows)) {
    if (credit.flow === "income" && credit.category === "Other income") {
      Object.assign(credit, {
        flow: "transfer",
        category: "Transfer",
        peer: "self",
        confidence: "high",
        note: "Matched Revolut top-up",
        transferFrom: out.id,
      });
    }
  }

  const points: Record<string, { lat: number; lon: number; approx: boolean }> = {};
  for (const r of locate(rows, rules.places)) {
    const k = `${r.brand}|${r.city}`;
    const p = rules.places.points[k];
    if (!p) continue; // a new place shows on the map once pipeline.places has looked it up
    points[k] = { lat: p.lat, lon: p.lon, approx: Boolean(p.approx) };
    r.loc = k;
  }

  const accounts: Mutable<Model["accounts"]> = Object.create(null) as Mutable<Model["accounts"]>;
  for (const k of new Set([...Object.keys(catalog), ...rows.map((row) => row.account)])) {
    const custom = rules.accounts && Object.hasOwn(rules.accounts, k) ? rules.accounts[k] : undefined;
    const [label, bank, kind, domain] = custom
      ? [custom.label, custom.bank, custom.kind, custom.domain]
      : Object.hasOwn(catalog, k)
        ? catalog[k]
        : [k, "", "Imported account", ""];
    const acct = rows.filter((r) => r.account === k);
    if (!acct.length) continue;
    accounts[k] = {
      label,
      bank,
      kind,
      domain,
      owner: acct[0].owner,
      first: acct[0].date,
      last: acct.reduce((m, r) => (r.date > m ? r.date : m), ""),
      rows: acct.length,
    };
  }
  const generated = today ?? rows.reduce((m, r) => (r.date > m ? r.date : m), "");
  const keep: string[] = [
    "id",
    "date",
    "account",
    "owner",
    "amount",
    "amount_orig",
    "currency",
    "counterparty",
    "merchant",
    "flow",
    "category",
    "peer",
    "confidence",
    "note",
    "brand",
    "domain",
    "paid",
    "time",
    "scanned_at",
    "loc",
    "pending",
    "source",
    "bank_merchant",
    "edited",
    "merchantName",
  ];
  const custom = [...new Set(edits.filter((e) => !e.target.startsWith("name:")).map((e) => e.category))]
    .filter((c) => !SPENDING.includes(c))
    .sort();
  const shown = (r: Row) =>
    ({
      ...Object.fromEntries(keep.map((k) => [k, field(r, k) ?? ""])),
      ...(r.transferFrom ? { transferFrom: r.transferFrom } : {}),
      ...(excluded.has(r.id) ? { excludedFromAnalytics: true } : {}),
    }) as Model["txns"][number];
  return {
    generated,
    subscriptions: detectSubscriptions(rows.filter((r) => !excluded.has(r.id)), generated, rules.merchants),
    spending: [...SPENDING, ...custom],
    income: INCOME,
    accounts,
    gaps: GAPS,
    points,
    problems,
    aliases,
    txns: rows.map(shown),
    deleted: all
      .filter((r) => gone.has(r.id))
      .map(shown)
      .toReversed(),
  };
}
