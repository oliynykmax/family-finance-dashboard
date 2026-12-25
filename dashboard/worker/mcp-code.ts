import { reporting } from "../core/reporting.ts";
import { household, rosterOwners, type HouseholdMember, type ResolvedHousehold } from "../app/domain/Identity.ts";
import { forecastFor } from "../app/domain/Forecast.ts";
import type { Deletion, Model } from "../app/domain/contracts.ts";
import { helsinkiToday } from "../app/domain/format.ts";
import { netWorthTotal, type NetWorth } from "../app/domain/NetWorth.ts";
import { dailyAllowance, planTable } from "../app/domain/Planning.ts";
import { monthSpending } from "../app/domain/Spending.ts";
import { helsinkiMonth, isMonth, parsePlanSave, type Plan, type PlanChange, type PlanItem, type PlanItemChange } from "../core/plans.ts";
import { parseAnalyticsExclusionChange, type AnalyticsExclusionChange } from "./analytics-exclusions.ts";
import { parseDeletedChange, type DeletedChange } from "./deleted.ts";
import { merchantCategoryDefaults, merchantChoices } from "../core/merchant.ts";
import { checkedMember } from "./household.ts";
import { execute } from "./sandbox.ts";

export const READ = "finance:read";
export const WRITE = "finance:write";
export const MEMBERS_WRITE = "finance:members";

/** What the MCP tools need from the Worker. Every call reads D1 again, so a long session sees new bank rows. */
type PaymentEdit = { target: string; category: string | null };

export interface FinanceApi {
  model(): Promise<Model>;
  household?(): Promise<ResolvedHousehold>;
  addMember?(member: HouseholdMember, email: string): Promise<ResolvedHousehold>;
  renameMember?(member: HouseholdMember, email: string): Promise<ResolvedHousehold>;
  paymentLogos?(merchants: readonly string[]): Promise<Record<string, string>>;
  manualPaymentLogos?(merchants: readonly string[]): Promise<Record<string, string>>;
  /** The month's saved Planning amounts and items, as plansStore reads them. */
  plan(month: string): Promise<SavedPlan>;
  /** Writes the checked changes in one batch and returns the month after them. */
  savePlan(month: string, changes: ReadonlyArray<PlanChange>, items: ReadonlyArray<PlanItemChange>, email: string): Promise<SavedPlan>;
  netWorth(): Promise<NetWorth>;
  refresh(): Promise<{ refreshed: boolean }>;
  feeds(): Promise<
    Array<{
      feed: string;
      okAt: string | null;
      checkedAt: string | null;
      error: string | null;
    }>
  >;
  setCategory(target: string, category: string | null, email: string): Promise<void>;
  savePaymentEdits?(changes: ReadonlyArray<PaymentEdit>, email: string, exclusion?: AnalyticsExclusionChange): Promise<void>;
  deletions(): Promise<ReadonlyArray<typeof Deletion.Type>>;
  setDeleted(change: DeletedChange, email: string): Promise<void>;
  setAnalyticsExcluded?(change: AnalyticsExclusionChange, email: string): Promise<void>;
}

export type SavedPlan = {
  readonly plans: ReadonlyArray<Plan>;
  readonly items: ReadonlyArray<PlanItem>;
};

const TYPES = `
type Who = string; // stable ID from members()
type Flow = "expense" | "income" | "transfer" | "offset";
interface Transaction {
  id: string;              // "row:" + id is a category-change target for this one payment
  date: string;            // YYYY-MM-DD; the month it counts in (see paid)
  paid: string;            // the real payment date when a rule moved it to another month, else ""
  account: string;         // account ID from accounts()
  owner: Who;
  amount: number;          // EUR, negative = money out
  amount_orig: number;     // in the original currency
  currency: string;
  counterparty: string;    // as the bank wrote it
  merchant: string;        // normalized key; "merchant:" + merchant targets every payment at this place
  brand: string;           // display name
  flow: Flow;              // expense and income count in totals; transfer is between family accounts; offset cancels out
  category: string;
  peer: string;            // for transfers: a configured owner, self, cash
  confidence: string;      // high, medium, low, suggested, unknown
  note: string;
  domain: string;          // logo domain
  loc: string;             // location key for places()
  time: number | "";       // seconds since midnight, if known
  scanned_at: string;      // when the feed first saw the payment
  merchantName?: string;   // user-selected merchant name
  excludedFromAnalytics?: true; // not included in analytical totals; still present in the ledger
  pending: "" | true;      // not booked by the bank yet
  edited: string;          // the dashboard edit that set the category, else ""
}
type DeletedPayment =
  | (Transaction & { deletedBy: string; deletedAt: string; unresolved: false })
  // A deletion whose payment no longer comes from any feed; restoring it only removes the record.
  | { id: string; deletedBy: string; deletedAt: string; unresolved: true };
// Planning amounts are whole euro cents (12050 = €120.50). null means no plan, which is not a plan of 0.
interface PlanItem { id: string; name: string; cents: number }
interface PlanCategory {
  category: string;
  set: number | null;         // the amount typed for the category itself; savePlan changes edit this
  items: PlanItem[];          // named expenses planned inside the category, in the order they were added
  planned: number | null;     // the budget: set, else the sum of items, else null
  actual: number;             // household spending so far (refunds netted), like the dashboard's Planning page
  left: number | null;        // planned - actual; negative when over
  dailyAllowance: number | null; // cents per remaining day including today, rounded down for everyday categories with a positive balance, otherwise null
  unallocated: number | null; // set - sum of items, when both exist
}
interface MonthPlan {
  month: string;              // YYYY-MM
  today: string;              // reporting date the actuals run up to
  editable: boolean;          // false for months before the current reporting month
  unit: "cents";
  categories: PlanCategory[]; // dashboard order, then other categories with a plan, item or spending
  total: { planned: number | null; actual: number; left: number | null; unplanned: number }; // each category counted once
}
type PlanItemChange =
  | { category: string; id: string; name: string; cents: number } // add, or edit the item with this id
  | { category: string; id: string; removed: true };
interface Filter {
  from?: string;           // YYYY-MM-DD or YYYY-MM, inclusive
  to?: string;             // YYYY-MM-DD or YYYY-MM, inclusive
  who?: Who;
  flow?: Flow;
  category?: string;       // exact name
  analyticsOnly?: boolean; // omit payments marked excluded; false/absent returns full payment history
  search?: string;         // case-insensitive, in brand, counterparty, merchant and note
}
declare const finance: {
  /** Instance reporting configuration; currency conversion is an explicitly configured fixed rate, not historical FX. */
  reporting(): Promise<{ currency: string; eurRate: number; timeZone: string; baseCurrency: "EUR" }>;
  /** Categorized payments, oldest first, with the dashboard's category edits applied. Payments deleted in the dashboard are left out everywhere. */
  transactions(filter?: Filter): Promise<Transaction[]>;
  /** Base64-encoded payment logos, keyed by exact merchant; at most 18 keys per call. */
  paymentLogos(merchants: string[]): Promise<Record<string, string>>;
  /** Existing spending merchants, with normalized selection values matching the web payment editor. */
  merchants(): Promise<Array<{ name: string; value: string }>>;
  /** Category names: spending ones (in dashboard order, plus custom ones from edits) and income ones. */
  categories(): Promise<{ spending: string[]; income: string[] }>;
  /** Each account's label, bank, owner and first/last payment date. */
  accounts(): Promise<Record<string, { label: string; bank: string; kind: string; owner: Who; first: string; last: string; rows: number }>>;
  /** Detected monthly subscriptions; amount is this family's monthly share in EUR. */
  subscriptions(): Promise<Array<{ brand: string; owner: Who; category: string; amount: number; first: string; last: string; charges: number; active: boolean }>>;
  /** Latest complete snapshot. transit is an estimate included in total and each history day's eur; snapshotAt may be stale if a transfer or feed is uncertain. Physical cash with an effective date is an opening balance, not a transaction. Undated cash amounts are placeholders. */
  netWorth(): Promise<{ total: number | null; accounts: Array<{ feed: string; currency: string; amount: number; eur: number; part?: "cash" | "investments" | "savings"; asOf: string }>; history: Array<{ day: string; eur: number; transit: number }>; transit: number; snapshotAt: string | null; unavailable: number }>;
  /** The dashboard's Planning page for one month (default: the current reporting month), in cents, for the whole household. */
  plan(month?: string): Promise<MonthPlan>;
  /**
   * Change a month's plan like the Planning page, in one atomic save. Only the current reporting month or later can change.
   * changes set a category's own amount (cents: null clears it); items add, edit or remove named items. Each category and
   * each item id at most once per call, at least one change in all, amounts whole nonnegative cents. To edit or remove an
   * item, pass the id plan() gave it with its category. A new item needs a new id of 8 to 64 letters, digits or hyphens
   * that stays stable and unique within the month, such as "gift-mom-birthday-2026-12". To move an item to another
   * category, remove it and add it under a new id. Returns the month as plan() shows it afterwards. Needs finance:write.
   */
  savePlan(save: { month: string; changes?: Array<{ category: string; cents: number | null }>; items?: PlanItemChange[] }): Promise<MonthPlan>;
  /** Dashboard current-month spending forecast; who defaults to all (all includes every configured owner). */
  members(): Promise<{ members: Array<{id: string; label: string}>; joint: boolean; jointLabel?: string }>;
  /** Add a ledger member with an immutable ID; does not grant login access. Needs finance:members. */
  addMember(member: {id: string; label: string}): ReturnType<typeof finance.members>;
  /** Change a display label without changing ledger ownership. Needs finance:members. */
  renameMember(member: {id: string; label: string}): ReturnType<typeof finance.members>;
  forecast(who?: "all" | Who): Promise<{ month: string; days: number; todayDay: number; soFar: number; recordedDay: number; estimable: boolean; cone: Array<{ day: number; lo: number; mid: number; hi: number }>; scheduled: Array<{ day: number | null; brand: string; amount: number }>; previousMonth: string; previousActual: number[]; actual: number[]; pace: number; paths: number }>;
  /** Map locations indexed by transaction loc. */
  places(): Promise<Record<string, { lat: number; lon: number; approx: boolean }>>;
  /** Dashboard data quality warnings, undated known gaps (including unconfirmed physical cash), model date, and oldest feed check. */
  dataStatus(): Promise<{ generated: string; checkedAt: string | null; problems: string[]; gaps: string[] }>;
  /** Start a background bank update at most once per 24 hours across agents; refreshed true means started, false means rate limited. Check feeds() later for results. Needs finance:write. */
  refresh(): Promise<{ refreshed: boolean }>;
  /** Bank feeds and when each last answered; error is set when the last try failed. */
  feeds(): Promise<Array<{ feed: string; okAt: string | null; checkedAt: string | null; error: string | null }>>;
  /** Rename one payment’s merchant, or clear its custom name. Needs finance:write. */
  setMerchantName(change: { id: string; name: string | null }): Promise<{ saved: true }>;
  /** Change a category like the dashboard's Payments tab. target is "row:<id>" or "merchant:<merchant>"; null clears it. Needs finance:write. */
  setCategory(change: { target: string; category: string | null }): Promise<{ saved: true }>;
  /** Save category and merchant choices in one atomic edit. Targets: row:<id>, name:<id>, merchant:<key>. Null clears an override. Needs finance:write. */
  savePaymentEdits(changes: Array<{ target: string; category: string | null }> | { changes: Array<{ target: string; category: string | null }>; analyticsExclusion?: { id: string; excluded: boolean } }): Promise<{ saved: true }>;
  /** Payments deleted on the dashboard's Payments tab, newest payment first, then unresolved deletion records. deletedBy is the email that deleted it, deletedAt an ISO time. */
  deletedPayments(): Promise<DeletedPayment[]>;
  /** Delete one spending payment like the dashboard (it then counts nowhere; its category and name edits are kept), or restore a deleted one with deleted: false. Reversible. Needs finance:write. */
  setPaymentDeleted(change: { id: string; deleted: boolean }): Promise<{ saved: true }>;
  /** Exclude one payment from analytics or include it again. The ledger and balances stay unchanged. Needs finance:write. */
  setPaymentAnalyticsExcluded(change: { id: string; excluded: boolean }): Promise<{ saved: true }>;
};`;

export const DESCRIPTION = `Self-hosted household finances: categorized bank payments, budgets, and balances.

Write an async arrow function in JavaScript (not TypeScript) that uses the \`finance\` API below and returns a small JSON value. Do the filtering and totals inside the function, and return only what you need: the full history is a few thousand payments. console.log output is returned too. The code has no network access.

Spending in a period is -sum(amount) over flow "expense"; income is sum(amount) over flow "income". Refunds are negative expenses in the shop's category. Ledger amounts are EUR (plan cents are euro cents). Reporting display conversions do not alter ledger values. Use finance.reporting() to inspect the reporting configuration. Date-only statement rows preserve bank dates.

${TYPES}

Example: spending by category in October 2026
async () => {
  const txns = await finance.transactions({ from: "2026-10", to: "2026-10", flow: "expense", analyticsOnly: true });
  const by = {};
  for (const t of txns) by[t.category] = (by[t.category] ?? 0) - t.amount;
  return Object.entries(by).map(([category, eur]) => ({ category, eur: Math.round(eur * 100) / 100 })).sort((a, b) => b.eur - a.eur);
}`;

/** The Planning page's table for a saved month: household spending up to today, every amount in cents. */
function planView(model: Model, month: string, saved: SavedPlan) {
  const today = helsinkiToday();
  const plans = new Map(saved.plans.map((p) => [p.category, p.cents]));
  const table = planTable(model.spending, plans, monthSpending(model.txns, "all", month, today), saved.items);
  return {
    month,
    today,
    editable: month >= today.slice(0, 7),
    unit: "cents",
    categories: table.rows.map((row) => ({
      ...row,
      dailyAllowance: dailyAllowance(row, month, today),
      items: row.items.map(({ id, name, cents }) => ({ id, name, cents })),
    })),
    total: { planned: table.planned, actual: table.actual, left: table.left, unplanned: table.unplanned },
  };
}

/** The dashboard indexes item drafts by id across the month, including when several categories are edited together. */
function itemConflict(saved: SavedPlan, items: ReadonlyArray<PlanItemChange>) {
  const byId = new Map(saved.items.map((item) => [item.id, item.category]));
  for (const change of items) {
    const category = byId.get(change.id);
    if (category !== undefined && category !== change.category)
      return `item ${change.id} is in ${category}; to move it, remove it there and add it under a new id`;
  }
  return null;
}

const monthEnd = (s: string) => (s.length === 7 ? `${s}-31` : s);

function filtered(model: Model, f: Record<string, unknown>, owners: string[]) {
  const str = (k: string) => {
    const v = f[k];
    return typeof v === "string" ? v : undefined;
  };
  const from = str("from"),
    to = str("to") && monthEnd(str("to")!),
    who = str("who"),
    flow = str("flow"),
    category = str("category"),
    search = str("search")?.toLowerCase();
  if (who && !owners.includes(who)) throw new Error("Unknown household owner");
  return model.txns.filter(
    (t) =>
      (f.analyticsOnly !== true || !t.excludedFromAnalytics) &&
      (!from || t.date >= from) &&
      (!to || t.date <= to) &&
      (!who || t.owner === who) &&
      (!flow || t.flow === flow) &&
      (!category || t.category === category) &&
      (!search || [t.brand, t.counterparty, t.merchant, t.note].some((s) => s.toLowerCase().includes(search))),
  );
}

export function financeFunctions(
  api: FinanceApi,
  email: string,
  scopes: readonly string[],
  dashboardAccess = false,
  planAndPaymentWrites = false,
) {
  let model: Promise<Model> | undefined;
  const load = () => (model ??= api.model());
  const write = (requiresNewConsent = false) => {
    if (!scopes.includes(WRITE)) throw new Error("This connection is read-only. Sign in again and allow finance:write.");
    if (requiresNewConsent && !planAndPaymentWrites) throw new Error("Reconnect and allow plan edits and payment deletion or restoration.");
  };
  const dashboard = () => {
    if (!dashboardAccess) throw new Error("Reconnect and consent again to access the expanded dashboard data and actions.");
  };
  const roster = () => api.household?.() ?? Promise.resolve(household);
  const changeMember = async (kind: "addMember" | "renameMember", input: unknown) => {
    dashboard();
    if (!scopes.includes(MEMBERS_WRITE)) throw new Error("Reconnect and allow finance:members.");
    if (!api[kind]) throw new Error("Household management unavailable");
    const result = await api[kind](checkedMember(input), email);
    model = undefined;
    return result;
  };
  const fns = {
    members: async () => { dashboard(); return roster(); },
    addMember: (input: unknown) => changeMember("addMember", input),
    renameMember: (input: unknown) => changeMember("renameMember", input),
    transactions: async (filter: unknown) => filtered(await load(), (filter ?? {}) as Record<string, unknown>, rosterOwners(await roster())),
    paymentLogos: async (merchants: unknown) => {
      dashboard();
      if (
        !Array.isArray(merchants) ||
        merchants.length > 18 ||
        !merchants.every((key) => typeof key === "string" && /^[^\p{Cc}]{1,200}$/u.test(key))
      ) {
        throw new Error("Provide up to 18 exact merchant keys");
      }
      return (await api.paymentLogos?.([...new Set(merchants)])) ?? {};
    },
    merchants: async () => {
      dashboard();
      const { txns } = await load();
      const defaults = merchantCategoryDefaults(txns);
      return merchantChoices(txns).map(({ name, value }) => {
        const category = defaults.get(name.toLowerCase());
        return category ? { name, value, category } : { name, value };
      });
    },
    reporting: () => { dashboard(); return Promise.resolve({ ...reporting, baseCurrency: "EUR" as const }); },
    categories: async () => {
      const m = await load();
      return { spending: m.spending, income: m.income };
    },
    accounts: async () => (await load()).accounts,
    subscriptions: async () => (await load()).subscriptions,
    feeds: () => api.feeds(),
    netWorth: async () => {
      dashboard();
      const worth = await api.netWorth();
      return { ...worth, total: worth.accounts.some((row) => row.feed !== "cash") ? netWorthTotal(worth.accounts) + worth.transit : null };
    },
    plan: async (month: unknown) => {
      dashboard();
      const m = month ?? helsinkiMonth();
      if (typeof m !== "string" || !isMonth(m)) throw new Error("month must be YYYY-MM");
      const [model, saved] = await Promise.all([load(), api.plan(m)]);
      return planView(model, m, saved);
    },
    savePlan: async (save: unknown) => {
      write(true);
      dashboard();
      const current = helsinkiMonth();
      const checked = parsePlanSave(save, current);
      if (!checked.ok)
        throw new Error(
          checked.status === 409
            ? `${(save as { month: string }).month} has ended; only ${current} or later can change`
            : "save must be {month: YYYY-MM, changes?: [{category, cents|null}], items?: [{category, id, name, cents} | {category, id, removed: true}]} with at least one change, each category and item id once, and amounts in whole nonnegative cents",
        );
      const [model, before] = await Promise.all([load(), api.plan(checked.month)]);
      const conflict = itemConflict(before, checked.items);
      if (conflict) throw new Error(conflict);
      return planView(model, checked.month, await api.savePlan(checked.month, checked.changes, checked.items, email));
    },
    forecast: async (who: unknown) => {
      dashboard();
      const owners = rosterOwners(await roster());
      if (who !== undefined && who !== "all" && (typeof who !== "string" || !owners.includes(who)))
        throw new Error(`who must be all or a configured owner: ${owners.join(", ")}`);
      const [model, feeds] = await Promise.all([load(), api.feeds()]);
      return forecastFor({ model, feeds, logos: {}, checkedAt: null }, who ?? "all");
    },
    places: async () => {
      dashboard();
      return (await load()).points;
    },
    dataStatus: async () => {
      dashboard();
      const [{ generated, problems, gaps }, feeds] = await Promise.all([load(), api.feeds()]);
      const checkedAt = feeds.length && feeds.every((f) => f.checkedAt) ? feeds.map((f) => f.checkedAt!).sort()[0] : null;
      return { generated, checkedAt, problems, gaps };
    },
    refresh: async () => {
      write();
      dashboard();
      return api.refresh();
    },
    setMerchantName: async (change: unknown) => {
      write();
      dashboard();
      const { id, name } = (change ?? {}) as { id?: unknown; name?: unknown };
      if (typeof id !== "string" || !/^[^\p{Cc}]{1,195}$/u.test(id)) throw new Error("id must be a valid payment id");
      if (name !== null && (typeof name !== "string" || !/^[^\p{Cc}]{1,100}$/u.test(name.trim())))
        throw new Error("name must be 1 to 100 characters, or null to clear");
      await api.setCategory(`name:${id}`, name === null ? null : name.trim(), email);
      model = undefined;
      return { saved: true };
    },
    setCategory: async (change: unknown) => {
      write();
      const { target, category } = (change ?? {}) as {
        target?: unknown;
        category?: unknown;
      };
      if (typeof target !== "string" || !/^(row|merchant):[^\p{Cc}]{1,200}$/u.test(target))
        throw new Error('target must be "row:<id>" or "merchant:<merchant>"');
      if (category !== null && (typeof category !== "string" || !/^[^\p{Cc}]{1,40}$/u.test(category.trim())))
        throw new Error("category must be a name of 1 to 40 characters, or null to clear");
      await api.setCategory(target, category === null ? null : category.trim(), email);
      model = undefined;
      return { saved: true };
    },
    savePaymentEdits: async (input: unknown) => {
      write();
      dashboard();
      if (!api.savePaymentEdits) throw new Error("Payment editing is unavailable");
      const envelope = !Array.isArray(input) && input && typeof input === "object" ? input as { changes?: unknown; analyticsExclusion?: unknown } : null;
      const items = envelope ? envelope.changes : input;
      const exclusion = parseAnalyticsExclusionChange(envelope?.analyticsExclusion);
      if (!Array.isArray(items) || (!items.length && !exclusion) || items.length > 3 ||
          (envelope?.analyticsExclusion !== undefined && !exclusion)) throw new Error("Expected one to three edits");
      if (exclusion && !(await load()).txns.some((t) => t.id === exclusion.id)) throw new Error("Payment not found");
      const targets = new Set<string>();
      const changes: PaymentEdit[] = items.map((item: unknown) => {
        const { target, category } = (item ?? {}) as {
          target?: unknown;
          category?: unknown;
        };
        if (typeof target !== "string" || !/^(row|merchant|name):[^\p{Cc}]{1,200}$/u.test(target) || targets.has(target))
          throw new Error("Invalid or duplicate payment edit target");
        if (
          category !== null &&
          (typeof category !== "string" ||
            !/^[^\p{Cc}]{1,100}$/u.test(category.trim()) ||
            (!target.startsWith("name:") && category.trim().length > 40))
        )
          throw new Error("Invalid payment edit value");
        targets.add(target);
        return { target, category: category === null ? null : category.trim() };
      });
      if (exclusion) await api.savePaymentEdits(changes, email, exclusion);
      else await api.savePaymentEdits(changes, email);
      model = undefined;
      return { saved: true };
    },
    deletedPayments: async () => {
      dashboard();
      const [m, records] = await Promise.all([load(), api.deletions()]);
      const by = new Map(records.map((d) => [d.id, d]));
      const shown = new Set(m.deleted.map((t) => t.id));
      return [
        ...m.deleted.flatMap((t) => {
          const d = by.get(t.id);
          return d ? [{ ...t, deletedBy: d.email, deletedAt: d.at, unresolved: false }] : [];
        }),
        ...records.filter((d) => !shown.has(d.id)).map((d) => ({ id: d.id, deletedBy: d.email, deletedAt: d.at, unresolved: true })),
      ];
    },
    setPaymentAnalyticsExcluded: async (arg: unknown) => {
      write();
      dashboard();
      if (!api.setAnalyticsExcluded) throw new Error("Analytics exclusion unavailable");
      const change = parseAnalyticsExclusionChange(arg);
      if (!change) throw new Error("change must be { id: string, excluded: boolean }");
      if (!(await load()).txns.some((t) => t.id === change.id)) throw new Error("Payment not found");
      await api.setAnalyticsExcluded(change, email);
      model = undefined;
      return { saved: true };
    },
    setPaymentDeleted: async (arg: unknown) => {
      write(true);
      dashboard();
      const change = parseDeletedChange(arg);
      if (!change) throw new Error("change must be { id: string, deleted: boolean }");
      if (change.deleted) {
        // Like the dashboard, which offers Delete only in a spending payment's editor.
        const t = (await load()).txns.find((t) => t.id === change.id);
        if (!t) throw new Error(`no payment ${change.id}; it may already be deleted`);
        if (t.flow !== "expense") throw new Error("only spending payments can be deleted");
      } else if (!(await api.deletions()).some((d) => d.id === change.id)) throw new Error(`payment ${change.id} is not deleted`);
      await api.setDeleted(change, email);
      model = undefined;
      return { saved: true };
    },
  };
  return fns;
}

export async function executeFinanceCode(
  api: FinanceApi,
  email: string,
  scopes: readonly string[],
  code: string,
  dashboardAccess = false,
  planAndPaymentWrites = false,
) {
  const out = await execute(code, financeFunctions(api, email, scopes, dashboardAccess, planAndPaymentWrites));
  const text = JSON.stringify({ result: out.result ?? null, ...(out.logs.length ? { logs: out.logs } : {}) }, null, 1);
  return out.error
    ? {
        isError: true,
        content: [{ type: "text" as const, text: `Error: ${out.error}${out.logs.length ? `\n${out.logs.join("\n")}` : ""}` }],
      }
    : { content: [{ type: "text" as const, text: text.length > 200_000 ? `${text.slice(0, 200_000)}\n… cut; return less` : text }] };
}
