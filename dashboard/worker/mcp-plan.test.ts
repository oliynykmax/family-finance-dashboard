import { PRIMARY_ID, SECONDARY_ID } from "../app/domain/Identity.ts";
// finance.plan and finance.savePlan, run through the MCP code tool's QuickJS sandbox against the real plan SQL in SQLite.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Model } from "../app/domain/contracts.ts";
import { shiftMonth } from "../app/domain/Planning.ts";
import { helsinkiMonth } from "../core/plans.ts";
import { executeFinanceCode, READ, WRITE, type FinanceApi, type SavedPlan } from "./mcp-code.ts";
import { deleteItemQuery, deletePlanQuery, readItemsQuery, readPlansQuery, upsertItemQuery, upsertPlanQuery } from "./plans.ts";

const month = helsinkiMonth();
const remainingDays = (today: string) => {
  const date = new Date(today + "T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.getUTCDate() - Number(today.slice(8)) + 1;
};
const past = shiftMonth(month, -1);
const txn = (date: string, category: string, amount: number, owner: string = PRIMARY_ID, flow = "expense") => ({
  date,
  category,
  amount,
  owner,
  flow,
});
const model = {
  spending: ["Groceries", "Gifts & donations", "Transport"],
  txns: [
    txn(`${month}-01`, "Groceries", -50.25),
    txn(`${month}-01`, "Groceries", 5, SECONDARY_ID),
    txn(`${month}-01`, "Gifts & donations", -20, "joint"),
    txn(`${month}-01`, "Restaurants", -12.5),
    txn(`${month}-01`, "Salary", 3000, PRIMARY_ID, "income"),
    txn(`${past}-15`, "Groceries", -99),
  ],
} as unknown as Model;

let db: Database;
let writes: unknown[][];
const read = (m: string): SavedPlan => ({
  plans: db.query(readPlansQuery).all(m) as SavedPlan["plans"],
  items: db.query(readItemsQuery).all(m) as SavedPlan["items"],
});
const api: FinanceApi = {
  model: () => Promise.resolve(model),
  plan: (m) => Promise.resolve(read(m)),
  savePlan: (m, changes, items, email) => {
    writes.push([m, changes, items, email]);
    db.transaction(() => {
      for (const c of changes)
        if (c.cents === null) db.query(deletePlanQuery).run(m, c.category);
        else db.query(upsertPlanQuery).run(m, c.category, c.cents, email, "2");
      for (const i of items)
        if ("removed" in i) db.query(deleteItemQuery).run(m, i.category, i.id);
        else db.query(upsertItemQuery).run(m, i.category, i.id, i.name, i.cents, "2", email);
    })();
    return Promise.resolve(read(m));
  },
  feeds: () => Promise.resolve([]),
  netWorth: () => Promise.reject(new Error("unused")),
  refresh: () => Promise.reject(new Error("unused")),
  deletions: () => Promise.resolve([]),
  setDeleted: () => Promise.reject(new Error("unused")),
  setCategory: () => Promise.reject(new Error("unused")),
};

beforeEach(() => {
  db = new Database(":memory:");
  for (const file of ["0007_plans.sql", "0008_plan_items.sql"]) db.exec(readFileSync(`${import.meta.dir}/../migrations/${file}`, "utf8"));
  db.query(upsertPlanQuery).run(month, "Groceries", 40000, "member1@example.test", "1");
  db.query(upsertItemQuery).run(month, "Gifts & donations", "gift-mom-0001", "Gift for Mom", 5000, "0", "member1@example.test");
  db.query(upsertItemQuery).run(month, "Gifts & donations", "gift-dad-0002", "Gift for Dad", 3000, "2", "member1@example.test");
  db.query(upsertPlanQuery).run(past, "Groceries", 30000, "member1@example.test", "1");
  writes = [];
});

afterEach(() => db.close());

const run = async (code: string, scopes = [READ, WRITE], dashboardAccess = true) => {
  const out = await executeFinanceCode(api, "agent@example.test", scopes, code, dashboardAccess, true);
  const text = out.content[0].text;
  return out.isError ? { error: text } : (JSON.parse(text) as { result: unknown }).result;
};
/** The error a call ends with, or "" when it succeeds. */
const failure = async (code: string, scopes = [READ, WRITE], dashboardAccess = true) => {
  const out = (await run(code, scopes, dashboardAccess)) as { error?: string };
  return out.error ?? "";
};

describe("finance.plan", () => {
  test("shows the Planning page's budgets, items, household actuals and totals in cents", async () => {
    const plan = (await run("async () => finance.plan()")) as Record<string, unknown> & { today: string };
    expect(plan.today).toMatch(new RegExp(`^${month}-\\d\\d$`));
    expect(plan).toEqual({
      month,
      today: plan.today,
      editable: true,
      unit: "cents",
      categories: [
        {
          category: "Groceries",
          set: 40000,
          items: [],
          planned: 40000,
          actual: 4525,
          left: 35475,
          dailyAllowance: Math.floor(35475 / remainingDays(plan.today)),
          unallocated: null,
        },
        {
          category: "Gifts & donations",
          set: null,
          items: [
            { id: "gift-mom-0001", name: "Gift for Mom", cents: 5000 },
            { id: "gift-dad-0002", name: "Gift for Dad", cents: 3000 },
          ],
          planned: 8000,
          actual: 2000,
          left: 6000,
          dailyAllowance: null,
          unallocated: null,
        },
        { category: "Transport", set: null, items: [], planned: null, actual: 0, left: null, dailyAllowance: null, unallocated: null },
        { category: "Restaurants", set: null, items: [], planned: null, actual: 1250, left: null, dailyAllowance: null, unallocated: null },
      ],
      total: { planned: 48000, actual: 7775, left: 40225, unplanned: 1250 },
    });
  });

  test("reads an earlier month as not editable, and rejects a malformed month", async () => {
    expect(await run(`async () => { const p = await finance.plan("${past}"); return [p.editable, p.categories[0], p.total]; }`)).toEqual([
      false,
      { category: "Groceries", set: 30000, items: [], planned: 30000, actual: 9900, left: 20100, dailyAllowance: null, unallocated: null },
      { planned: 30000, actual: 9900, left: 20100, unplanned: 0 },
    ]);
    expect(await failure('async () => finance.plan("2026-13")')).toContain("month must be YYYY-MM");
  });

  test("needs the dashboard consent", async () => {
    expect(await failure("async () => finance.plan()", [READ, WRITE], false)).toContain("Reconnect");
  });
});

describe("finance.savePlan", () => {
  test("sets and clears category amounts and adds, edits and removes items in one save", async () => {
    const result = (await run(`async () => finance.savePlan({
      month: "${month}",
      changes: [{ category: "Groceries", cents: 45050 }, { category: "Transport", cents: 0 }],
      items: [
        { category: "Gifts & donations", id: "gift-mom-0001", name: "Flowers for Mom", cents: 6000 },
        { category: "Gifts & donations", id: "gift-dad-0002", removed: true },
        { category: "Groceries", id: "party-snacks-${month}", name: "Party snacks", cents: 2500 },
      ],
    })`)) as { categories: unknown[]; total: unknown; today: string };
    expect(result.categories.slice(0, 3)).toEqual([
      {
        category: "Groceries",
        set: 45050,
        items: [{ id: `party-snacks-${month}`, name: "Party snacks", cents: 2500 }],
        planned: 45050,
        actual: 4525,
        left: 40525,
        dailyAllowance: Math.floor(40525 / remainingDays(result.today)),
        unallocated: 42550,
      },
      {
        category: "Gifts & donations",
        set: null,
        items: [{ id: "gift-mom-0001", name: "Flowers for Mom", cents: 6000 }],
        planned: 6000,
        actual: 2000,
        left: 4000,
        dailyAllowance: null,
        unallocated: null,
      },
      { category: "Transport", set: 0, items: [], planned: 0, actual: 0, left: 0, dailyAllowance: null, unallocated: null },
    ]);
    expect(result.total).toEqual({ planned: 51050, actual: 7775, left: 43275, unplanned: 1250 });
    expect(writes[0][3]).toBe("agent@example.test");

    await run(`async () => finance.savePlan({ month: "${month}", changes: [{ category: "Transport", cents: null }] })`);
    expect(read(month).plans).toEqual([{ category: "Groceries", cents: 45050 }]);
  });

  test("refuses without write access or dashboard consent, and writes nothing", async () => {
    const save = `async () => finance.savePlan({ month: "${month}", changes: [{ category: "Groceries", cents: 1 }] })`;
    expect((await executeFinanceCode(api, "agent@example.test", [READ, WRITE], save, true)).content[0].text).toContain("Reconnect");
    expect(await failure(save, [READ])).toContain("read-only");
    expect(await failure(save, [READ, WRITE], false)).toContain("Reconnect");
    expect(writes).toEqual([]);
  });

  test("refuses ended months and invalid or misleading changes, and writes nothing", async () => {
    const refusal = (body: string) => failure(`async () => finance.savePlan(${body})`);
    expect(await refusal(`{ month: "${past}", changes: [{ category: "Groceries", cents: 1 }] }`)).toContain(
      `${past} has ended; only ${month} or later can change`,
    );
    for (const body of [
      `{ month: "${month}" }`,
      `{ month: "${month}", changes: [{ category: "Groceries", cents: 1.5 }] }`,
      `{ month: "${month}", changes: [{ category: "Groceries", cents: -1 }] }`,
      `{ month: "${month}", changes: [{ category: "Groceries", cents: 1 }, { category: "Groceries", cents: 2 }] }`,
      `{ month: "${month}", items: [{ category: "Gifts & donations", id: "short", name: "Card", cents: 100 }] }`,
      `{ month: "${month}", items: [{ category: "Gifts & donations", id: "gift-card-0003", name: " ", cents: 100 }] }`,
      `{ month: "2026-1", changes: [{ category: "Groceries", cents: 1 }] }`,
    ])
      expect(await refusal(body)).toContain("save must be {month: YYYY-MM");
    expect(
      await refusal(`{ month: "${month}", items: [{ category: "Groceries", id: "gift-mom-0001", name: "Mom", cents: 1 }] }`),
    ).toContain("item gift-mom-0001 is in Gifts & donations");
    expect(writes).toEqual([]);
  });
});
