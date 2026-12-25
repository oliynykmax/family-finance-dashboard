import { PRIMARY_ID, SECONDARY_ID, MEMBER_IDS, household, accountFor } from "../app/domain/Identity.ts";
// Local dashboard on http://localhost:5173 (or PORT) with the statement history (build/history.json) and a pretend API:
// edits stay in memory and the banks are never called. The page is bundled again on every load.
import { join } from "node:path";
import { helsinkiMonth, isMonth, parsePlanSave, type PlanItem } from "../core/plans.ts";
import { parseAnalyticsExclusionChange } from "../worker/analytics-exclusions.ts";
import { parseDeletedChange } from "../worker/deleted.ts";
import { parseMerchantLogo } from "../worker/merchant-enrichment.ts";
import { page } from "./page.ts";
import { root, staticData } from "./static.ts";
import { vendorFiles } from "./vendor.ts";

const checkedAt = new Date().toISOString();
const feeds = [
  "op",
  accountFor("revolut", PRIMARY_ID),
  ...MEMBER_IDS.slice(1).flatMap((id) => [accountFor("revolut", id), accountFor("nordea", id)]),
  ...MEMBER_IDS.map((id) => accountFor("monobank", id)),
  "t212",
].map((feed) => ({
  feed,
  checkedAt,
  okAt: checkedAt,
  error: null,
}));
// Made-up balances for /net-worth. NET_WORTH=one shows a single day of history, NET_WORTH=empty no balances at all.
const hour = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * hour).toISOString();
const netWorthAccounts = [
  { feed: "op", currency: "EUR", amount: 4210.55, eur: 4210.55, asOf: ago(1) },
  {
    feed: accountFor("revolut", PRIMARY_ID),
    currency: "EUR",
    amount: 312.4,
    eur: 312.4,
    asOf: ago(1),
  },
  {
    feed: accountFor("monobank", PRIMARY_ID),
    currency: "UAH",
    amount: 18250.3,
    eur: 376.12,
    asOf: ago(1),
  },
  {
    feed: accountFor("monobank", PRIMARY_ID),
    currency: "USD",
    amount: 120,
    eur: 110.5,
    asOf: ago(1),
  },
  {
    feed: "t212",
    currency: "EUR",
    amount: 1563.04,
    eur: 1563.04,
    asOf: ago(2),
    part: "cash",
  },
  {
    feed: "t212",
    currency: "EUR",
    amount: 8312.16,
    eur: 8312.16,
    asOf: ago(2),
    part: "investments",
  },
  ...(SECONDARY_ID
    ? [
        {
          feed: accountFor("nordea", SECONDARY_ID),
          currency: "EUR",
          amount: 2640,
          eur: 2640,
          asOf: ago(1),
        },
        {
          feed: accountFor("revolut", SECONDARY_ID),
          currency: "EUR",
          amount: -42.18,
          eur: -42.18,
          asOf: ago(30),
        },
        {
          feed: accountFor("revolut", SECONDARY_ID),
          currency: "EUR",
          amount: 3000,
          eur: 3000,
          asOf: ago(30),
          part: "savings",
        },
        {
          feed: accountFor("monobank", SECONDARY_ID),
          currency: "UAH",
          amount: 0,
          eur: 0,
          asOf: ago(1),
        },
      ]
    : []),
  ...(household.joint
    ? [
        {
          feed: "revolut_joint",
          currency: "EUR",
          amount: 815,
          eur: 815,
          asOf: ago(1),
        },
      ]
    : []),
  ...MEMBER_IDS.slice(2).map((id, i) => ({
    feed: accountFor("revolut", id),
    currency: "EUR",
    amount: 200 + i * 50,
    eur: 200 + i * 50,
    asOf: ago(1),
  })),
];
const netWorthTotal = netWorthAccounts.reduce((total, row) => total + row.eur, 0);
const netWorthHistory = Array.from({ length: 24 }, (_, i) => ({
  day: new Date(Date.now() - (23 - i) * 24 * hour).toISOString().slice(0, 10),
  eur: Math.round((netWorthTotal - (23 - i) * 95 + Math.sin((23 - i) / 2) * 600) * 100) / 100,
  transit: 0,
}));
const netWorth =
  process.env.NET_WORTH === "empty"
    ? { accounts: [], history: [], transit: 0, snapshotAt: checkedAt, unavailable: 9 }
    : process.env.NET_WORTH === "one"
      ? { accounts: netWorthAccounts, history: netWorthHistory.slice(-1), transit: 0, snapshotAt: checkedAt, unavailable: 1 }
      : { accounts: netWorthAccounts, history: netWorthHistory, transit: 0, snapshotAt: checkedAt, unavailable: 2 };
const logos = new Map<string, { merchant: string; icon: string }>();
const edits = new Map<string, { target: string; category: string; email: string; at: string }>();
const analyticsExclusions = new Map<string, { id: string; email: string; at: string }>();
const deleted = new Map<string, { id: string; email: string; at: string }>();
// The plans by month, then category, in cents, and the named items by month in the order they were added. PLANS=fail
// makes every save fail, PLANS=stale answers every save as if the month had ended.
const plans = new Map<string, Map<string, number>>();
const planItems = new Map<string, Map<string, PlanItem>>();
const byCategory = (a: { category: string }, b: { category: string }) => (a.category < b.category ? -1 : a.category > b.category ? 1 : 0);
const monthPlans = (month: string) => ({
  month,
  plans: [...(plans.get(month) ?? [])].map(([category, cents]) => ({ category, cents })).sort(byCategory),
  items: [...(planItems.get(month)?.values() ?? [])].sort(byCategory),
});
const noStore = { headers: { "Cache-Control": "no-store" } };
let built: Awaited<ReturnType<typeof page>> | undefined;
let assets: ReturnType<typeof staticData> | undefined;
const app = async () => {
  built = await page({ production: false });
  return new Response(built.html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 5173),
  routes: {
    "/auth/logout": () => Response.redirect("/", 303),
    "/api/me": () => Response.json({ email: "family@example.test" }, noStore),
    "/api/refresh": { POST: () => Response.json({ refreshed: false }, noStore) },
    "/api/net-worth": () => Response.json(netWorth, noStore),
    "/api/data": async () => {
      const demo = (await Bun.file(join(root, "examples/demo-transactions.json")).json()) as Array<{
        id: string;
        date: string;
        owner: string;
        account: string;
        amount: number;
        amount_orig: number;
      }>;
      const rows = demo.map((row) => {
        const owner =
          row.owner === "member1"
            ? PRIMARY_ID
            : row.owner === "member2"
              ? SECONDARY_ID || PRIMARY_ID
              : household.joint
                ? "joint"
                : PRIMARY_ID;
        return {
          ...row,
          owner,
          account: row.account.replace(/_(member1|member2|joint)$/, "_" + owner),
        };
      });
      const sample = demo.find((row) => row.account === "revolut_member2" && row.amount < 0);
      if (sample)
        for (const [i, id] of MEMBER_IDS.slice(2).entries()) {
          const amount = -(20 + i * 5);
          rows.push({
            ...sample,
            id: `demo-member-${id}`,
            owner: id,
            amount,
            amount_orig: amount,
            account: accountFor("revolut", id),
          });
        }
      return Response.json(
        { household, rows, feeds, checkedAt, edits: [...edits.values()], deleted: [...deleted.values()], analyticsExclusions: [...analyticsExclusions.values()], merchantLogos: [...logos.values()] },
        noStore,
      );
    },
    "/api/edits": {
      POST: async (req) => {
        const { changes, logo, analyticsExclusion } = (await req.json()) as {
          changes: Array<{ target: string; category: string | null }>;
          logo?: unknown;
          analyticsExclusion?: unknown;
        };
        const parsed = parseMerchantLogo(logo);
        if (logo !== undefined && !parsed) return Response.json({ error: "invalid logo" }, { status: 400 });
        const exclusion = parseAnalyticsExclusionChange(analyticsExclusion);
        if (analyticsExclusion !== undefined && !exclusion) return Response.json({ error: "invalid exclusion" }, { status: 400 });
        if (exclusion?.excluded) analyticsExclusions.set(exclusion.id, { id: exclusion.id, email: "family@example.test", at: new Date().toISOString() });
        else if (exclusion) analyticsExclusions.delete(exclusion.id);
        if (parsed) logos.set(parsed.merchant, parsed);
        for (const { target, category } of changes) {
          if (category === null) edits.delete(target);
          else edits.set(target, { target, category, email: "family@example.test", at: new Date().toISOString() });
        }
        return Response.json({ saved: true }, noStore);
      },
    },
    "/api/analytics-exclusions": {
      POST: async (req) => {
        const change = parseAnalyticsExclusionChange(await req.json().catch(() => null));
        if (!change) return Response.json({ error: "invalid change" }, { status: 400 });
        if (change.excluded) analyticsExclusions.set(change.id, { id: change.id, email: "family@example.test", at: new Date().toISOString() });
        else analyticsExclusions.delete(change.id);
        return Response.json({ saved: true }, noStore);
      },
    },
    "/api/deleted": {
      POST: async (req) => {
        const change = parseDeletedChange(await req.json().catch(() => null));
        if (!change) return Response.json({ error: "invalid change" }, { status: 400 });
        if (change.deleted) deleted.set(change.id, { id: change.id, email: "family@example.test", at: new Date().toISOString() });
        else deleted.delete(change.id);
        return Response.json({ saved: true }, noStore);
      },
    },
    "/api/plans": {
      GET: (req) => {
        const month = new URL(req.url).searchParams.get("month") ?? helsinkiMonth();
        return isMonth(month) ? Response.json(monthPlans(month), noStore) : Response.json({ error: "invalid month" }, { status: 400 });
      },
      PUT: async (req) => {
        const current = process.env.PLANS === "stale" ? "2999-01" : helsinkiMonth();
        if (process.env.PLANS === "fail") return Response.json({ error: "pretend failure" }, { status: 500 });
        const save = parsePlanSave(await req.json().catch(() => null), current);
        if (!save.ok) return Response.json({ error: save.error, month: current }, { status: save.status });
        const month = plans.get(save.month) ?? new Map<string, number>();
        plans.set(save.month, month);
        for (const { category, cents } of save.changes) {
          if (cents === null) month.delete(category);
          else month.set(category, cents);
        }
        const items = planItems.get(save.month) ?? new Map<string, PlanItem>();
        planItems.set(save.month, items);
        for (const item of save.items) {
          const key = `${item.category}\u0000${item.id}`;
          if ("removed" in item) items.delete(key);
          else items.set(key, { category: item.category, id: item.id, name: item.name, cents: item.cents });
        }
        return Response.json(monthPlans(save.month), noStore);
      },
    },
    "/rules.json": async () => {
      assets = staticData(); // rules may have changed since the last load
      return Response.json((await assets).rules, noStore);
    },
    "/logos/:name": async (req) => {
      const file = (await (assets ??= staticData())).files.get(decodeURIComponent(req.params.name));
      return file ? new Response(Bun.file(file)) : new Response("Not found", { status: 404 });
    },
    "/assets/:name": (req) => {
      const asset = built?.assets.find((a) => a.name === req.params.name);
      return asset
        ? new Response(asset.body, { headers: { "Content-Type": "text/javascript" } })
        : new Response("Not found", { status: 404 });
    },
    // The app's own paths. Anything else is a file from public/ or a 404.
    "/": app,
    "/net-worth": app,
    "/planning": app,
  },
  fetch: async (req) => {
    const pathname = new URL(req.url).pathname;
    if (pathname.startsWith("/vendor/")) {
      const file = vendorFiles.get(pathname.slice(8));
      return file ? new Response(Bun.file(file)) : new Response("Not found", { status: 404 });
    }
    const file = Bun.file(join(root, "dashboard/public", pathname));
    // Production serves the app for every unknown path (single-page-application), so the dev server does too.
    return (await file.exists()) ? new Response(file) : app();
  },
});
console.log(`Dashboard on ${server.url.href}`);
