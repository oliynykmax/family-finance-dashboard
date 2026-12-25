import { PRIMARY_ID } from "../app/domain/Identity.ts";
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { RawRow, Rules } from "../app/domain/contracts.ts";
import { androidModelQueries, androidReadModel } from "./android-read-model.ts";

const day = "2026-12-12";
const rules: Rules = {
  merchants: {},
  brands: {},
  offsets: [],
  rebook: [],
  overrides: [],
  logos: {},
  places: { online: [], brand_city: {}, points: {} },
};
const txn = {
  id: "fixture",
  date: day,
  owner: PRIMARY_ID,
  account: "op",
  counterparty: "Fixture Shop",
  kind: "CARD PAYMENT",
  amount: -1,
  amount_orig: -1,
  details: "",
  party: "",
  iban: "",
  currency: "EUR",
  source: "api",
  merchant: "fixture shop",
} satisfies RawRow;

function fixture() {
  const db = new Database(":memory:", { strict: true });
  for (const name of [
    "0001_init",
    "0002_edits",
    "0004_scanned_at",
    "0009_deleted",
    "0011_merchant_enrichment",
    "0014_merchant_queue_conflict",
    "0015_android_ledger_revision",
    "0017_analytics_exclusions",
  ]) {
    db.exec(readFileSync(`${import.meta.dir}/../migrations/${name}.sql`, "utf8"));
  }
  const insert = db.prepare("INSERT INTO txns (id, account, date, source, row) VALUES (?, ?, ?, ?, ?)");
  insert.run(txn.id, txn.account, txn.date, txn.source, JSON.stringify(txn));
  const read = androidReadModel();
  const snapshots = db.transaction((token: string | null) =>
    androidModelQueries.map((sql, i) => (i === 0 ? db.prepare(sql).all() : db.prepare(sql).all(token))),
  );
  const load = (today = day) =>
    read(
      today,
      (token) => Promise.resolve(snapshots(token)),
      () => Promise.resolve(rules),
    );
  const revision = () =>
    db.prepare("SELECT token FROM android_ledger_revision").get() as {
      token: string;
    };
  return { db, read, snapshots, load, revision };
}

describe("Android's revision-guarded ledger", () => {
  test("reuses just one model; a warm read returns no model inputs; midnight rebuilds", async () => {
    const { load, snapshots, revision } = fixture();
    const before = await load();
    expect(before.txns).toHaveLength(1);
    expect(await load()).toBe(before);
    expect(snapshots(revision().token).slice(1)).toEqual([[], [], [], [], []]);
    const tomorrow = await load("2026-12-13");
    expect(tomorrow.generated).toBe("2026-12-13");
    expect(tomorrow).not.toBe(before);
    expect(await load("2026-12-13")).toBe(tomorrow);
  });

  test("edit, merchant enrichment and delete/restore are visible on the very next read", async () => {
    const { db, load } = fixture();
    expect((await load()).txns[0]?.brand).toBe("Fixture Shop");
    db.run("UPDATE merchant_enrichment SET state='enriched', brand='New brand', category='Other spending' WHERE merchant=?", [
      txn.merchant,
    ]);
    expect((await load()).txns[0]?.brand).toBe("New brand");
    db.run("INSERT INTO edits VALUES (?,?,?,?)", [`row:${txn.id}`, "Travel & hotels", "fixture@example.test", day]);
    expect((await load()).txns[0]?.category).toBe("Travel & hotels");
    db.run("UPDATE edits SET category='Groceries'");
    expect((await load()).txns[0]?.category).toBe("Groceries");
    db.run("DELETE FROM edits");
    expect((await load()).txns[0]?.category).not.toBe("Groceries");
    db.run("INSERT INTO deleted VALUES (?,?,?)", [txn.id, "fixture@example.test", day]);
    expect((await load()).txns).toHaveLength(0);
    db.run("DELETE FROM deleted");
    expect((await load()).txns).toHaveLength(1);
    db.run("DELETE FROM merchant_enrichment");
    expect((await load()).txns[0]?.brand).toBe("Fixture Shop");
    db.run("DELETE FROM txns");
    expect((await load()).txns).toHaveLength(0);
  });

  test("analytics exclusions invalidate the cached ledger without changing raw rows or independent edits", async () => {
    const { db, load } = fixture();
    const before = await load();
    const raw = db.query("SELECT row FROM txns").get();
    db.run("INSERT INTO edits VALUES (?,?,?,?)", [`row:${txn.id}`, "Groceries", "fixture@example.test", day]);
    db.run("INSERT INTO analytics_exclusions VALUES (?,?,?)", [txn.id, "fixture@example.test", day]);
    const after = await load();
    expect(after.txns[0]).toMatchObject({ id: txn.id, amount: txn.amount, category: "Groceries", excludedFromAnalytics: true });
    expect(after.accounts).toEqual(before.accounts);
    expect(db.query("SELECT row FROM txns").get()).toEqual(raw);
    expect(await load()).toBe(after);
    db.run("UPDATE txns SET row=json_set(row, '$.amount', -2, '$.amount_orig', -2)");
    expect((await load()).txns[0]).toMatchObject({ amount: -2, excludedFromAnalytics: true });
    db.run("DELETE FROM analytics_exclusions");
    expect((await load()).txns[0]).toMatchObject({ amount: -2, category: "Groceries" });
    expect((await load()).txns[0]?.excludedFromAnalytics).toBeUndefined();
  });

  test("zero bank authorization is hidden until its ordinary booking updates the raw row", async () => {
    const { db, load } = fixture();
    db.run("UPDATE txns SET row=json_set(row, '$.amount', 0, '$.amount_orig', 0, '$.pending', json('true'))");
    expect((await load()).txns).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS count FROM txns").get()).toEqual({ count: 1 });
    db.run("UPDATE txns SET row=json_remove(json_set(row, '$.amount', -2, '$.amount_orig', -2), '$.pending')");
    expect((await load()).txns).toHaveLength(1);
    expect((await load()).txns[0]?.amount).toBe(-2);
  });

  test("unchanged feed rows, unrelated metadata and rolled-back changes do not churn revisions", () => {
    const { db, revision } = fixture();
    const original = revision();
    db.run("UPDATE txns SET row = row, scanned_at = '2026-12-12T10:00:00Z'");
    db.run("UPDATE merchant_enrichment SET state='review'");
    db.run("INSERT INTO feeds (feed) VALUES ('fixture')");
    expect(revision()).toEqual(original);
    expect(() =>
      db.transaction(() => {
        db.run("DELETE FROM txns");
        expect(revision()).not.toEqual(original);
        throw new Error("rollback");
      })(),
    ).toThrow("rollback");
    expect(revision()).toEqual(original);
  });

  test("a slow prior snapshot never takes over the cache after a newer read", async () => {
    const { db, load, read, snapshots } = fixture();
    const prior = snapshots(null);
    const late = Promise.withResolvers<typeof prior>();
    const pending = read(
      day,
      () => late.promise,
      () => Promise.resolve(rules),
    );
    db.run("UPDATE txns SET row=json_set(row, '$.amount', -2)");
    const newer = await load();
    late.resolve(prior);
    expect((await pending).txns[0]?.amount).toBe(-1);
    expect(newer.txns[0]?.amount).toBe(-2);
    expect(await load()).toBe(newer);
  });

  test("missing revision row disables reuse instead of dropping the input ledger", async () => {
    const { db, load } = fixture();
    await load();
    db.run("DELETE FROM android_ledger_revision");
    const fresh = await load();
    expect(fresh.txns).toHaveLength(1);
    expect(await load()).not.toBe(fresh);
  });
});
