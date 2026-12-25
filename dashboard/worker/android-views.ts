import { analyticsTransactions } from "../app/domain/Analytics.ts";
import { reporting, reportedValue } from "../core/reporting.ts";
import { household, rosterLabel, rosterOwners } from "../app/domain/Identity.ts";
import type { Model, Transaction } from "../app/domain/contracts.ts";
import type { financeFunctions } from "./mcp-code.ts";

type Finance = ReturnType<typeof financeFunctions>;
type Payment = Partial<Transaction> & {
  id: string;
  unresolved?: boolean;
  deletedAt?: string;
  pair?: [string, string, number];
};
export type PaymentsFilter = {
  search: string;
  type: string;
  month: string;
  category: string;
  account: string;
  owner: string;
  place: string;
  merchant: string;
  offset: number;
  reportThrough?: string;
};
type Amounts = [string, number][];
type Analytics = {
  period: string;
  month: [string, number, number][];
  cats: Amounts;
  places: [string, string, number, number, number, boolean][];
  incCats: Amounts;
  people: Amounts;
  merchants: Amounts;
  series: Amounts;
  subscriptions: Model["subscriptions"];
  bank: Model["accounts"][string][];
  total: [number, number];
  spendingCategories?: Model["spending"];
  merchantMonth?: Amounts;
  categoryDetail?: {
    payments: number;
    refunds: number;
    scopeSpend: number;
    selectedTotal: number;
    selectedPayments: number;
    selectedRefunds: number;
    through: string;
    siblings: Amounts;
  };
  categoryPayments?: unknown[];
  forecast?: Awaited<ReturnType<Finance["forecast"]>>;
};

export async function payments(finance: Pick<Finance, "categories" | "accounts" | "deletedPayments" | "transactions">, f: PaymentsFilter) {
  const [cat, acct, rows] = await Promise.all([
    finance.categories(),
    finance.accounts(),
    f.type === "deleted" ? finance.deletedPayments() : finance.transactions(undefined),
  ]);
  const tx: readonly Payment[] = rows;
  const months = [...new Set(tx.map((t) => (t.date || "").slice(0, 7)).filter(Boolean))].sort().reverse();
  const paymentName = (t: Payment) =>
    (t.pair ? t.merchantName : t.brand || t.merchantName) || t.counterparty || (t.pending ? "Pending payment" : "Unknown merchant");
  const accounts = Object.entries(acct)
    .map(([k, a]) => [k, a.label || k])
    .sort((a, b) => a[1].localeCompare(b[1]));
  const label = (t: Payment) => acct[t.account || ""]?.label || t.account || "";
  const query = f.search.toLowerCase();
  const includes = (x: string | undefined) => (x || "").toLowerCase().includes(query);
  const matches = (t: Payment) => {
    if (!query || includes(paymentName(t)) || includes(t.counterparty) || includes(t.owner) || includes(label(t)) || includes(t.category))
      return true;
    const amounts = [t.amount || 0, reportedValue(t.amount || 0)].map((value) => value.toFixed(2));
    return amounts.some((amount) => amount.includes(query) || (query.includes(",") && amount.replace(".", ",").includes(query)));
  };
  let list = tx.filter(
    (t) =>
      (t.unresolved || t.flow !== "offset") &&
      (!f.reportThrough || (!t.excludedFromAnalytics && t.flow === "expense" && t.date && t.date <= f.reportThrough)) &&
      (!f.owner || t.owner === f.owner) &&
      (!f.month || (t.date || "").startsWith(f.month)) &&
      (!f.category || t.category === f.category) &&
      (!f.account || t.account === f.account) &&
      (!f.place || t.loc === f.place) &&
      (!f.merchant || paymentName(t) === f.merchant) &&
      (f.type === "" ||
        f.type === "deleted" ||
        (f.type === "spending" && t.flow === "expense" && (t.amount ?? 0) < 0) ||
        (f.type === "refund" && t.flow === "expense" && (t.amount ?? 0) > 0) ||
        t.flow === f.type) &&
      matches(t),
  );
  if (f.type !== "deleted") {
    const map = new Map<string, { out: Payment; into: Payment }>(),
      byId = new Map(tx.map((t) => [t.id, t]));
    const pair = (out: Payment, into: Payment) => {
      map.set(out.id, { out, into });
      map.set(into.id, { out, into });
    };
    for (const into of tx) if (into.transferFrom && byId.has(into.transferFrom)) pair(byId.get(into.transferFrom)!, into);
    const DAY = 86400000,
      dailyIncoming = new Map<string, Array<{ t: Payment; i: number; at: number }>>();
    for (let i = 0; i < tx.length; i++) {
      const t = tx[i];
      if (t.flow !== "transfer" || (t.amount ?? 0) <= 0 || !t.peer || map.has(t.id)) continue;
      const at = Date.parse(t.date || "");
      if (!Number.isFinite(at)) continue;
      const key = t.owner + "|" + Math.floor(at / DAY);
      const bucket = dailyIncoming.get(key) || [];
      if (!bucket.length) dailyIncoming.set(key, bucket);
      bucket.push({ t, i, at });
    }
    for (const out of tx)
      if (out.flow === "transfer" && (out.amount ?? 0) < 0 && out.peer && !map.has(out.id)) {
        const at = Date.parse(out.date || ""),
          day = Math.floor(at / DAY),
          owner = out.peer === "self" ? out.owner : out.peer;
        let near = null;
        for (let d = day - 3; d <= day + 3; d++) {
          const bucket = dailyIncoming.get(owner + "|" + d);
          if (!bucket) continue;
          for (const candidate of bucket) {
            const { t, i } = candidate;
            if (near && i >= near.i) break;
            if (
              !map.has(t.id) &&
              out.account !== t.account &&
              Math.abs((t.amount ?? 0) + (out.amount ?? 0)) <=
                (out.currency === "EUR" && t.currency === "EUR"
                  ? 0.01
                  : Math.max(0.01, (t.amount ?? 0) * 0.03, -(out.amount ?? 0) * 0.03)) &&
              Math.abs(candidate.at - at) <= 3 * DAY
            ) {
              near = candidate;
              break;
            }
          }
        }
        if (near) pair(out, near.t);
      }
    const ids = new Set(list.map((t) => t.id)),
      seen = new Set(),
      merged: Payment[] = [];
    for (const t of list) {
      const p = map.get(t.id);
      if (!p) {
        merged.push(t);
        continue;
      }
      if (seen.has(p.out.id)) continue;
      seen.add(p.out.id);
      const first = ids.has(p.out.id) ? p.out : p.into;
      const from = label(p.out),
        into = label(p.into);
      merged.push({
        ...first,
        merchantName: from + " to " + into,
        counterparty: from + " to " + into,
        pending: p.out.pending || p.into.pending || "",
        pair: [from, into, p.into.amount ?? 0],
      });
    }
    list = merged;
  }
  list.sort(
    (a, b) =>
      (b.date || b.deletedAt || "").localeCompare(a.date || a.deletedAt || "") ||
      (typeof b.time === "number" ? b.time : -1) - (typeof a.time === "number" ? a.time : -1) ||
      (b.scanned_at || "").localeCompare(a.scanned_at || "") ||
      (a.amount ?? 0) - (b.amount ?? 0) ||
      a.id.localeCompare(b.id),
  );
  const daily = new Map<string, number>();
  if (f.type !== "deleted")
    for (const t of list)
      if (!t.excludedFromAnalytics && t.flow === "expense" && t.date) {
        daily.set(t.date, (daily.get(t.date) || 0) - Math.round((t.amount ?? 0) * 100));
      }
  const shown = list.slice(f.offset, f.offset + 70).map((t) => ({
    id: t.id,
    daySpent: (daily.get(t.date || "") || 0) / 100,
    name: t.unresolved ? "Removed payment" : paymentName(t),
    date: t.date || "",
    paid: t.paid || "",
    category: t.category || t.flow || "",
    amount: t.amount ?? null,
    original: t.amount_orig ?? null,
    unit: t.currency || "",
    label: label(t),
    owner: t.owner || "",
    pending: !!t.pending,
    excludedFromAnalytics: !!t.excludedFromAnalytics,
    flow: t.flow || "",
    merchant: t.merchant || "",
    edit: t.edited || "",
    custom: t.merchantName || "",
    deleted: !!t.deletedAt,
    pair: t.pair || null,
  }));
  return { shown, total: list.length, months, categories: [...cat.spending, ...cat.income], spending: cat.spending, accounts };
}

export async function analytics(
  finance: Pick<Finance, "transactions" | "places" | "accounts" | "categories" | "subscriptions" | "forecast">,
  p: string,
  who: string,
  kind: string,
  today: string,
  selected: string,
) {
  const tx = await finance.transactions(undefined);
  const filter = analyticsTransactions(tx).filter((t) => !who || t.owner === who);
  const out: Analytics = {
    period: p,
    month: [],
    cats: [],
    places: [],
    incCats: [],
    people: [],
    merchants: [],
    series: [],
    subscriptions: [],
    bank: [],
    total: [0, 0],
  };
  const history = new Map<string, [string, number, number]>(),
    cats = new Map<string, number>(),
    places = new Map<string, [string, string, number]>(),
    inc = new Map<string, number>(),
    people = new Map<string, number>(),
    shops = new Map<string, number>(),
    days = new Map<string, number>();
  const siblings = new Map<string, number>(),
    merchantMonth = new Map<string, number>(),
    drilldown: Transaction[] = [];

  let scopeSpend = 0,
    payments = 0,
    refunds = 0,
    selectedTotal = 0,
    selectedPayments = 0,
    selectedRefunds = 0;
  const shop = (t: Transaction) => t.brand || t.merchantName || t.counterparty || (t.pending ? "Pending payment" : "Unknown merchant");
  const add = (m: Map<string, number>, key: string, n: number) => m.set(key, (m.get(key) || 0) + n);
  const sorted = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]);
  for (const t of filter) {
    const month = t.date.slice(0, 7);
    if (t.flow === "expense" && t.date > today) continue;
    if (kind && t.flow === "expense" && (p === "all" || p === month)) {
      scopeSpend -= t.amount;
      if (t.category !== kind) add(siblings, t.category || "Other spending", -t.amount);
    }
    if (kind && t.category !== kind) continue;
    if (kind && selected && t.flow === "expense" && shop(t) === selected) add(merchantMonth, month, -t.amount);
    const h: [string, number, number] = history.get(month) || [month, 0, 0];
    if (t.flow === "expense") h[1] -= t.amount;
    if (t.flow === "income") h[2] += t.amount;
    history.set(month, h);
    if (p !== "all" && month !== p) continue;
    if (t.flow === "expense") {
      out.total[0] -= t.amount;
      add(cats, t.category, -t.amount);
      add(days, t.date, -t.amount);
      add(people, t.owner, -t.amount);
      add(shops, shop(t), -t.amount);
      if (kind) {
        if (t.amount < 0) payments++;
        if (t.amount > 0) refunds++;
        if (!selected || shop(t) === selected) {
          selectedTotal -= t.amount;
          if (t.amount < 0) selectedPayments++;
          if (t.amount > 0) selectedRefunds++;
          drilldown.push(t);
        }
      }
      if (t.loc) {
        const item: [string, string, number] = places.get(t.loc) || [t.loc, t.brand, 0];
        item[2] -= t.amount;
        places.set(t.loc, item);
      }
    }
    if (t.flow === "income") {
      out.total[1] += t.amount;
      add(inc, t.category, t.amount);
    }
  }
  out.month = [...history.values()].sort((a, b) => b[0].localeCompare(a[0]));
  out.cats = sorted(cats);
  out.incCats = sorted(inc);
  out.people = sorted(people);
  out.merchants = sorted(shops);
  const points = places.size ? await finance.places() : undefined;
  out.places = [...places.values()]
    .sort((a, b) => b[2] - a[2])
    .flatMap((x): Analytics["places"] => {
      const point = points?.[x[0]];
      return point ? [[...x, point.lat, point.lon, point.approx]] : [];
    })
    .slice(0, 200);
  if (kind) {
    const [acct, available] = await Promise.all([finance.accounts(), finance.categories()]);
    out.spendingCategories = available.spending;
    out.merchantMonth = [...merchantMonth].sort((a, b) => b[0].localeCompare(a[0]));
    out.categoryDetail = {
      payments,
      refunds,
      scopeSpend,
      selectedTotal,
      selectedPayments,
      selectedRefunds,
      through: today,
      siblings: sorted(siblings).filter((row) => row[1] > 0.5),
    };
    out.categoryPayments = drilldown
      .sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          (typeof b.time === "number" ? b.time : -1) - (typeof a.time === "number" ? a.time : -1) ||
          (b.scanned_at || "").localeCompare(a.scanned_at || "") ||
          a.amount - b.amount ||
          a.id.localeCompare(b.id),
      )
      .slice(0, 6)
      .map((t) => ({
        id: t.id,
        name: shop(t),
        date: t.date,
        paid: t.paid || "",
        category: t.category || "",
        amount: t.amount,
        original: t.amount_orig ?? null,
        unit: t.currency || "",
        label: acct[t.account]?.label || t.account || "",
        owner: t.owner || "",
        pending: !!t.pending,
        excludedFromAnalytics: !!t.excludedFromAnalytics,
        flow: "expense",
        merchant: t.merchant || "",
        edit: t.edited || "",
        custom: t.merchantName || "",
      }));
  }
  if (p === "all") {
    if (kind) return out;
    out.subscriptions = (await finance.subscriptions()).filter((x) => !who || x.owner === who);
    out.bank = Object.values(await finance.accounts()).filter((x) => !who || x.owner === who);
  } else {
    let previous = 0;
    for (let d = 1; d <= 31; d++) {
      const date = p + "-" + String(d).padStart(2, "0");
      if (d > 1 && !days.has(date) && ![...days.keys()].some((x) => x > date)) break;
      previous += days.get(date) || 0;
      out.series.push([date, previous]);
    }
    const forecast = !kind && p === today.slice(0, 7) ? await finance.forecast(who || "all") : null;
    if (forecast?.month === p) out.forecast = forecast;
  }
  return out;
}

export async function snapshot(finance: Pick<Finance, "plan" | "transactions" | "netWorth" | "accounts" | "dataStatus"> & Partial<Pick<Finance, "members">>) {
  const roster = await finance.members?.() ?? household;
  const p = await finance.plan(undefined);
  const rows = await finance.transactions(undefined);
  const w = await finance.netWorth();
  const a = await finance.accounts();
  const s = await finance.dataStatus();
  const income = analyticsTransactions(rows)
    .filter((t) => t.date.slice(0, 7) === p.month && t.flow === "income")
    .reduce((n, t) => n + Math.round(t.amount * 100), 0);
  const recent = rows
    .filter((t) => t.flow !== "offset")
    .slice(-140)
    .reverse()
    .map((t) => [
      t.paid || t.date,
      t.merchantName || t.brand || t.counterparty || (t.pending ? "Pending payment" : "Unknown merchant"),
      t.category || t.flow,
      t.amount,
      a[t.account]?.label || t.account,
      !!t.pending,
      t.flow,
    ]);
  return {
    reporting,
    members: rosterOwners(roster).map((id) => ({ id, label: rosterLabel(roster, id) })),
    month: p.month,
    income,
    plan: p.total,
    categories: p.categories.filter((c) => c.actual || c.planned !== null).map((c) => [c.category, c.actual, c.planned]),
    payments: recent,
    worth: w.total,
    asOf: w.snapshotAt,
    unavailable: w.unavailable,
    history: w.history.slice(-90).map((h) => [h.day, h.eur]),
    accounts: w.accounts.map((b) => [a[b.feed]?.label || b.feed, b.currency, b.amount, b.eur, b.asOf, b.feed, b.part || ""]),
    feed: s.checkedAt,
    issues: s.problems.length,
  };
}
