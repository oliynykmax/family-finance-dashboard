import { reporting } from "../core/reporting.ts";
import { describe, expect, test } from "bun:test";
import type { Model } from "../app/domain/contracts.ts";
import { financeFunctions, READ, WRITE, MEMBERS_WRITE, type FinanceApi } from "./mcp-code.ts";

const model = {
  txns: [],
  spending: [],
  income: [],
  accounts: {},
  subscriptions: [],
  generated: "2026-12-01",
  problems: [],
  gaps: ["Cash held separately"],
  points: { "Shop|Helsinki": { lat: 60, lon: 25, approx: true } },
} as unknown as Model;
const calls: unknown[] = [];
const api: FinanceApi = {
  model: () => Promise.resolve(model),
  plan: () => Promise.reject(new Error("unused")),
  savePlan: () => Promise.reject(new Error("unused")),
  feeds: () => Promise.resolve([]),
  netWorth: () =>
    Promise.resolve({
      accounts: [
        { feed: "op", currency: "EUR", amount: 100, eur: 100, asOf: "2026-12-01" },
        { feed: "t212", currency: "USD", amount: 50, eur: 40, part: "investments", asOf: "2026-11-30" },
      ],
      history: [{ day: "2026-11-30", eur: 130, transit: 0 }],
      transit: 0,
      snapshotAt: null,
      unavailable: 1,
    }),
  refresh: () => {
    calls.push("refresh");
    return Promise.resolve({ refreshed: true });
  },
  setCategory: (...args) => {
    calls.push(args);
    return Promise.resolve();
  },
  deletions: () => Promise.resolve([]),
  setDeleted: () => Promise.reject(new Error("unused")),
};

describe("MCP dashboard coverage", () => {
  test("reports configured display policy without changing canonical EUR net worth", async () => {
    const fns = financeFunctions(api, "member1@example.com", [READ], true);
    expect(await fns.reporting()).toEqual({ ...reporting, baseCurrency:"EUR" });
    expect((await fns.netWorth()).total).toBe(140);
  });
  test("returns balances, stale status, history, places and data gaps", async () => {
    const fns = financeFunctions(api, "member1@example.com", [READ], true);
    expect(await fns.netWorth()).toEqual({
      total: 140,
      accounts: (await api.netWorth()).accounts,
      history: [{ day: "2026-11-30", eur: 130, transit: 0 }],
      transit: 0,
      snapshotAt: null,
      unavailable: 1,
    });
    expect(await fns.places()).toEqual(model.points);
    expect(await fns.dataStatus()).toEqual({ generated: model.generated, checkedAt: null, gaps: model.gaps, problems: [] });
  });
  test("does not report zero for missing balance readings", async () => {
    const fns = financeFunctions(
      { ...api, netWorth: () => Promise.resolve({ accounts: [], history: [], transit: 0, snapshotAt: null, unavailable: 1 }) },
      "member1@example.com",
      [READ],
      true,
    );
    expect(await fns.netWorth()).toEqual({ total: null, accounts: [], history: [], transit: 0, snapshotAt: null, unavailable: 1 });
  });
  test("requires renewed consent for expanded dashboard data", async () => {
    const fns = financeFunctions(api, "member1@example.com", [READ, WRITE]);
    expect(
      await fns.netWorth().then(
        () => "",
        (error: unknown) => String(error),
      ),
    ).toContain("Reconnect");
    expect(
      await fns.refresh().then(
        () => "",
        (error: unknown) => String(error),
      ),
    ).toContain("Reconnect");
  });
  test("requires write permission for refresh and merchant names", async () => {
    calls.length = 0;
    const fns = financeFunctions(api, "member1@example.com", [READ], true);
    expect(
      await fns.setMerchantName({ id: "shop", name: "Shop" }).then(
        () => "",
        (error: unknown) => String(error),
      ),
    ).toContain("read-only");
    expect(
      await fns.refresh().then(
        () => "",
        (error: unknown) => String(error),
      ),
    ).toContain("read-only");
    expect(calls).toEqual([]);
  });
  test("saves and clears names and refreshes with write access", async () => {
    calls.length = 0;
    const fns = financeFunctions(api, "member1@example.com", [READ, WRITE], true);
    await fns.setMerchantName({ id: "shop", name: " Shop " });
    await fns.setMerchantName({ id: "shop", name: null });
    expect(await fns.refresh()).toEqual({ refreshed: true });
    expect(calls).toEqual([["name:shop", "Shop", "member1@example.com"], ["name:shop", null, "member1@example.com"], "refresh"]);
  });
});

test("uses read-only consent for bounded merchant logo batches", async () => {
  const mock: FinanceApi = {
    ...api,
    paymentLogos: (merchants) => Promise.resolve(Object.fromEntries(merchants.map((key) => [key, "example"]))),
  };
  const enabled = financeFunctions(mock, "member1@example.com", [READ], true);
  expect(await enabled.paymentLogos(["one shop", "one shop"])).toEqual({ "one shop": "example" });
  const reason = (job: Promise<unknown>) =>
    job.then(
      () => "",
      (error: unknown) => String(error),
    );
  expect(await reason(enabled.paymentLogos(Array(19).fill("one shop")))).toContain("18");
  expect(await reason(enabled.paymentLogos(["bad\nshop"]))).toContain("merchant");
  const noConsent = financeFunctions(mock, "member1@example.com", [READ], false);
  expect(await reason(noConsent.paymentLogos(["one shop"]))).toContain("Reconnect");
});

test("payment edits validate every change before handing off one atomic batch", async () => {
  const batches: unknown[] = [];
  const stub = {
    ...api,
    savePaymentEdits: (...args: unknown[]) => {
      batches.push(args);
      return Promise.resolve();
    },
  };
  const writer = financeFunctions(stub, "member1@example.com", [READ, WRITE], true);
  const reader = financeFunctions(stub, "member1@example.com", [READ], true);
  const edits = [
    { target: "name:payment", category: " Lidl " },
    { target: "row:payment", category: "Groceries" },
  ];
  expect(await reader.savePaymentEdits(edits).catch(String)).toContain("read-only");
  expect(await writer.savePaymentEdits([edits[0], edits[0]]).catch(String)).toContain("duplicate");
  expect(await writer.savePaymentEdits([edits[0], { target: "row:payment", category: "x".repeat(41) }]).catch(String)).toContain("value");
  expect(batches).toEqual([]);
  expect(await writer.savePaymentEdits(edits)).toEqual({ saved: true });
  expect(batches).toEqual([[[{ target: "name:payment", category: "Lidl" }, edits[1]], "member1@example.com"]]);
});

test("merchant catalog uses canonical choices and does not expose bank rows", async () => {
  const fixtures = [
    { flow: "expense", merchant: "lidl", brand: "Lidl", amount: -17, category: "Groceries", confidence: "high" },
    { flow: "expense", merchant: "card", brand: "Sample Books", amount: -30, category: "Shopping", confidence: "high" },
    { flow: "expense", merchant: "card", brand: "Sample Books", amount: -12, category: "Gifts", edited: "row:1" },
    { flow: "expense", merchant: "card", brand: "Sample Café", amount: -8 },
    { flow: "transfer", merchant: "transfer", brand: "Sample transfer", amount: 12 },
  ];
  const stub = { ...api, model: () => Promise.resolve({ ...model, txns: fixtures as unknown as Model["txns"] }) };
  const reader = financeFunctions(stub, "member1@example.com", [READ], true);
  expect(await reader.merchants()).toEqual([
    { name: "Lidl", value: "Lidl", category: "Groceries" },
    { name: "Sample Books", value: "Sample Books" },
    { name: "Sample Café", value: "Sample Café" },
  ]);
});

test("member changes require explicit separate consent and never change access", async () => {
  const original = { members: [{ id: "original", label: "Original" }], joint: false };
  let roster = original;
  const dynamic: FinanceApi = { ...api, household: () => Promise.resolve(roster),
    addMember: (member) => Promise.resolve(roster = { ...roster, members: [...roster.members, member] }),
    renameMember: (member) => Promise.resolve(roster = { ...roster, members: roster.members.map((m) => m.id === member.id ? member : m) }),
  };
  const person = { id: "new_person", label: "New person" };
  expect(await financeFunctions(dynamic, "tester", [READ, WRITE], true).addMember(person).then(() => "", (e: unknown) => String(e))).toContain("finance:members");
  expect(await financeFunctions(dynamic, "tester", [READ, MEMBERS_WRITE]).addMember(person).then(() => "", (e: unknown) => String(e))).toContain("Reconnect");
  const fns = financeFunctions(dynamic, "tester", [READ, MEMBERS_WRITE], true);
  expect(await fns.addMember({ ...person, email: "private@example.test" }).then(() => "", (e: unknown) => String(e))).not.toBe("");
  expect(await fns.members()).toEqual(original);
  expect((await fns.addMember(person)).members.at(-1)).toEqual(person);
  expect((await fns.renameMember({ ...person, label: "Changed" })).members.at(-1)?.label).toBe("Changed");
  expect(await fns.transactions({ who: person.id })).toEqual([]);
  expect(await fns.transactions({ who: "unknown" }).then(() => "", (e: unknown) => String(e))).not.toBe("");
});
