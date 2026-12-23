import { PRIMARY_ID } from "../app/domain/Identity.ts";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { Deletion, Edit, RawRow, Rules } from "../app/domain/contracts.ts";
import { buildModel } from "../core/model.ts";
import { deleteQuery, deletedWrite, parseDeletedChange, readDeletedQuery, restoreQuery } from "./deleted.ts";
import { executeFinanceCode, financeFunctions, READ, WRITE, type FinanceApi } from "./mcp-code.ts";
import { upsertTxnQuery } from "./txns.ts";

const dir = `${import.meta.dir}/../migrations`;
const migrated = () => {
  const db = new Database(":memory:");
  for (const name of readdirSync(dir).sort()) db.exec(readFileSync(`${dir}/${name}`, "utf8"));
  return db;
};

const row = (id: string, merchant: string, amount: number, date = "2026-12-02"): RawRow => ({
  id,
  date,
  account: "t212",
  owner: PRIMARY_ID,
  amount,
  amount_orig: amount,
  currency: "EUR",
  counterparty: merchant,
  kind: "CARD PAYMENT",
  details: "",
  party: "",
  iban: "",
  merchant,
  source: "api",
});

const rules: Omit<Rules, "logos"> = {
  merchants: {
    yalla: { category: "Restaurants & cafes" },
    "k-market": { category: "Groceries" },
    netflix: { category: "Subscriptions & software" },
  },
  brands: {},
  offsets: [],
  rebook: [],
  overrides: [],
  places: { online: [], brand_city: {}, points: {} },
};

const refresh = (db: Database, r: RawRow, at: string) =>
  db.query(upsertTxnQuery).run(r.id, r.account, r.date, r.source, 0, at, JSON.stringify(r), at);

// What the Worker's /api/data and MCP read: every txn row, the edits and the deletions.
const read = (db: Database) => ({
  rows: db
    .query<{ row: string }, []>("SELECT row FROM txns")
    .all()
    .map((x) => JSON.parse(x.row) as RawRow),
  edits: db.query<typeof Edit.Type, []>("SELECT target, category, email, at FROM edits").all(),
  deleted: db.query<typeof Deletion.Type, []>(readDeletedQuery).all(),
});

const spent = (txns: ReadonlyArray<{ flow: string; amount: number }>) =>
  -txns.filter((t) => t.flow === "expense").reduce((sum, t) => sum + t.amount, 0);

test("a deleted payment stays deleted through bank refreshes and counts in no total, and restoring brings back its edits", () => {
  using db = migrated();
  const yalla = row("t212:dup", "yalla", -18.9);
  refresh(db, row("t212:a", "yalla", -18.9), "2026-12-02T10:00:00Z");
  refresh(db, yalla, "2026-12-02T10:00:00Z");
  refresh(db, row("t212:b", "k-market", -32.45), "2026-12-02T10:00:00Z");
  db.query("INSERT INTO edits (target, category, email, at) VALUES (?, ?, ?, ?)").run("row:t212:dup", "Gifts & donations", PRIMARY_ID, "1");
  db.query("INSERT INTO edits (target, category, email, at) VALUES (?, ?, ?, ?)").run("name:t212:dup", "Yalla Kallio", PRIMARY_ID, "1");

  db.query(deleteQuery).run("t212:dup", "member2@example.test", "2026-12-02T11:00:00Z");
  // The feed writes the row again, changed, and a pending row is dropped and written back: neither resurrects it.
  refresh(db, { ...yalla, amount: -19.9, amount_orig: -19.9 }, "2026-12-02T12:00:00Z");
  db.query("DELETE FROM txns WHERE id = ?").run("t212:dup");
  refresh(db, yalla, "2026-12-02T13:00:00Z");

  const deleted = buildModel(read(db).rows, rules, { today: "2026-12-03", ...read(db) });
  expect(deleted.txns.map((t) => t.id).sort()).toEqual(["t212:a", "t212:b"]);
  expect(spent(deleted.txns)).toBeCloseTo(51.35);
  expect(deleted.deleted).toMatchObject([{ id: "t212:dup", brand: "Yalla Kallio", category: "Gifts & donations" }]);
  expect(deleted.spending).toContain("Gifts & donations");
  expect(read(db).deleted).toEqual([{ id: "t212:dup", email: "member2@example.test", at: "2026-12-02T11:00:00Z" }]);

  db.query(restoreQuery).run("t212:dup");
  const restored = buildModel(read(db).rows, rules, { today: "2026-12-03", ...read(db) });
  expect(restored.deleted).toEqual([]);
  expect(restored.txns.find((t) => t.id === "t212:dup")).toMatchObject({
    category: "Gifts & donations",
    merchantName: "Yalla Kallio",
    edited: "row:t212:dup",
  });
  expect(spent(restored.txns)).toBeCloseTo(51.35 + 18.9);
});

test("a deleted charge leaves the subscriptions and the MCP totals", async () => {
  const charges = ["2026-09-05", "2026-10-05", "2026-11-05"].map((date, i) => row(`t212:n${i}`, "netflix", -15.99, date));
  const build = (deleted: ReadonlyArray<typeof Deletion.Type>) =>
    buildModel([...charges, row("t212:k", "k-market", -10, "2026-11-06")], rules, { today: "2026-12-03", deleted });
  const all = build([]);
  const gone = build([{ id: "t212:n2", email: PRIMARY_ID, at: "1" }]);
  expect(all.subscriptions[0]).toMatchObject({ brand: "netflix", charges: 3 });
  expect(gone.subscriptions[0]).toMatchObject({ charges: 2, last: "2026-10-05" });

  const api: FinanceApi = {
    model: () => Promise.resolve(gone),
    plan: () => Promise.reject(new Error("unused")),
    savePlan: () => Promise.reject(new Error("unused")),
    feeds: () => Promise.resolve([]),
    netWorth: () => Promise.reject(new Error("unused")),
    refresh: () => Promise.reject(new Error("unused")),
    setCategory: () => Promise.reject(new Error("unused")),
    deletions: () => Promise.reject(new Error("unused")),
    setDeleted: () => Promise.reject(new Error("unused")),
  };
  const finance = financeFunctions(api, "agent@example.test", [READ], true);
  const transactions = finance["transactions"];
  if (!transactions) throw new Error("no transactions function");
  const november = (await transactions({ from: "2026-11", to: "2026-11", flow: "expense" })) as Array<{ flow: string; amount: number }>;
  expect(spent(november)).toBe(10);
});

test("a deletion change needs an id and a boolean", () => {
  expect(parseDeletedChange({ id: "t212:a", deleted: true })).toEqual({ id: "t212:a", deleted: true });
  expect(parseDeletedChange({ id: "t212:a", deleted: false })).toEqual({ id: "t212:a", deleted: false });
  for (const bad of [
    null,
    "t212:a",
    {},
    { id: "t212:a" },
    { id: "", deleted: true },
    { id: "a\nb", deleted: true },
    { id: 1, deleted: true },
  ])
    expect(parseDeletedChange(bad)).toBeNull();
  expect(parseDeletedChange({ id: "t212:a", deleted: "yes" })).toBeNull();
});

// The Worker's FinanceApi over a migrated SQLite database, counting model reads.
function sqliteApi(db: Database) {
  const reads = { model: 0 };
  const api: FinanceApi = {
    model: () => {
      reads.model++;
      return Promise.resolve(buildModel(read(db).rows, rules, { today: "2026-12-03", ...read(db) }));
    },
    plan: () => Promise.resolve({ plans: [], items: [] }),
    savePlan: () => Promise.reject(new Error("unused")),
    feeds: () => Promise.resolve([]),
    netWorth: () => Promise.reject(new Error("unused")),
    refresh: () => Promise.reject(new Error("unused")),
    setCategory: () => Promise.reject(new Error("unused")),
    deletions: () => Promise.resolve(read(db).deleted),
    setDeleted: (change, email) => {
      const write = deletedWrite(change, email, "2026-12-03T09:00:00Z");
      db.query(write.sql).run(...write.params);
      return Promise.resolve();
    },
  };
  return { api, reads };
}

const seeded = () => {
  const db = migrated();
  refresh(db, row("t212:a", "yalla", -18.9), "2026-12-02T10:00:00Z");
  refresh(db, row("t212:b", "k-market", -32.45), "2026-12-02T10:00:00Z");
  refresh(db, { ...row("t212:pay", "employer", 2500), kind: "SALARY" }, "2026-12-02T10:00:00Z");
  return db;
};

const run = async (api: FinanceApi, code: string, scopes = [READ, WRITE], dashboard = true) => {
  const out = await executeFinanceCode(api, "agent@example.test", scopes, code, dashboard, true);
  const text = out.content[0]?.text ?? "";
  if (out.isError) throw new Error(text);
  return (JSON.parse(text) as { result: unknown }).result;
};

test("MCP deletes and restores a payment, and the same call sees totals change", async () => {
  using db = seeded();
  const { api, reads } = sqliteApi(db);
  const result = await run(
    api,
    `async () => {
      const total = async () => (await finance.transactions({ flow: "expense" })).reduce((s, t) => s - t.amount, 0);
      const before = await total();
      const cone = (await finance.forecast()).soFar;
      await finance.setPaymentDeleted({ id: "t212:a", deleted: true });
      const deleted = await finance.deletedPayments();
      const after = await total();
      const coneAfter = (await finance.forecast()).soFar;
      const subscriptions = (await finance.subscriptions()).length;
      await finance.setPaymentDeleted({ id: "t212:a", deleted: false });
      return { before, cone, deleted, after, coneAfter, subscriptions, restored: await total(), left: await finance.deletedPayments() };
    }`,
  );
  expect(result).toMatchObject({
    before: 51.35,
    cone: 51.35,
    deleted: [
      {
        id: "t212:a",
        brand: "yalla",
        amount: -18.9,
        category: "Restaurants & cafes",
        deletedBy: "agent@example.test",
        deletedAt: "2026-12-03T09:00:00Z",
        unresolved: false,
      },
    ],
    after: 32.45,
    coneAfter: 32.45,
    restored: 51.35,
    left: [],
  });
  expect(reads.model).toBe(3);
  expect(read(db).deleted).toEqual([]);
});

test("MCP lists a deletion whose payment no feed has any more, and can restore it", async () => {
  using db = seeded();
  db.query(deleteQuery).run("t212:gone", "member2@example.test", "2026-11-01T08:00:00Z");
  db.query(deleteQuery).run("t212:b", "member1@example.test", "2026-12-02T11:00:00Z");
  const { api } = sqliteApi(db);
  expect(await run(api, "async () => finance.deletedPayments()", [READ])).toMatchObject([
    { id: "t212:b", brand: "k-market", deletedBy: "member1@example.test", unresolved: false },
    { id: "t212:gone", deletedBy: "member2@example.test", deletedAt: "2026-11-01T08:00:00Z", unresolved: true },
  ]);
  await run(api, `async () => finance.setPaymentDeleted({ id: "t212:gone", deleted: false })`);
  expect(read(db).deleted.map((d) => d.id)).toEqual(["t212:b"]);
});

test("MCP deletion checks access, ids and flags and writes nothing on a refusal", async () => {
  using db = seeded();
  const { api } = sqliteApi(db);
  const fails = async (code: string, message: string, scopes = [READ, WRITE], dashboard = true) => {
    expect(
      await run(api, `async () => ${code}`, scopes, dashboard).then(
        () => "",
        (error: unknown) => String(error),
      ),
    ).toContain(message);
  };
  const oldGrant = await executeFinanceCode(
    api,
    "agent@example.test",
    [READ, WRITE],
    'async () => finance.setPaymentDeleted({id:"t212:a",deleted:true})',
    true,
  );
  expect(oldGrant.isError).toBe(true);
  expect(oldGrant.content[0]?.text).toContain("Reconnect");
  await fails(`finance.setPaymentDeleted({ id: "t212:a", deleted: true })`, "read-only", [READ]);
  await fails(`finance.setPaymentDeleted({ id: "t212:a", deleted: true })`, "Reconnect", [READ, WRITE], false);
  await fails(`finance.deletedPayments()`, "Reconnect", [READ], false);
  for (const bad of [
    `{ id: "t212:a" }`,
    `{ id: "t212:a", deleted: "yes" }`,
    `{ id: "", deleted: true }`,
    `{ id: "a\\nb", deleted: true }`,
    `"t212:a"`,
  ])
    await fails(`finance.setPaymentDeleted(${bad})`, "change must be");
  await fails(`finance.setPaymentDeleted({ id: "t212:nope", deleted: true })`, "no payment t212:nope");
  await fails(`finance.setPaymentDeleted({ id: "t212:pay", deleted: true })`, "only spending");
  await fails(`finance.setPaymentDeleted({ id: "t212:a", deleted: false })`, "is not deleted");
  expect(read(db).deleted).toEqual([]);
  expect(read(db).rows).toHaveLength(3);
});
