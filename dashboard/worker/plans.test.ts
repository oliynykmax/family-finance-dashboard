import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deleteItemQuery, deletePlanQuery, readItemsQuery, readPlansQuery, upsertItemQuery, upsertPlanQuery } from "./plans.ts";

const migration = (name: string) => readFileSync(`${import.meta.dir}/../migrations/${name}`, "utf8");
const plansDb = () => {
  const db = new Database(":memory:");
  db.exec(migration("0007_plans.sql"));
  db.exec(migration("0008_plan_items.sql"));
  return db;
};

test("plans keep zero apart from no plan, per month, and a write touches only its category", () => {
  using db = plansDb();
  const upsert = db.query(upsertPlanQuery);
  upsert.run("2026-12", "Groceries", 40000, "member1@example.test", "1");
  upsert.run("2026-12", "Wedding", 0, "member1@example.test", "1");
  upsert.run("2026-11", "Groceries", 30000, "member1@example.test", "1");
  upsert.run("2026-12", "Groceries", 45050, "member2@example.test", "2");
  db.query(deletePlanQuery).run("2026-12", "Wedding");
  upsert.run("2026-12", "Transport", 0, "member2@example.test", "2");
  expect(db.query(readPlansQuery).all("2026-12")).toEqual([
    { category: "Groceries", cents: 45050 },
    { category: "Transport", cents: 0 },
  ]);
  expect(db.query(readPlansQuery).all("2026-11")).toEqual([{ category: "Groceries", cents: 30000 }]);
  expect(db.query("SELECT email, at FROM plans WHERE month = '2026-11'").get()).toEqual({ email: "member1@example.test", at: "1" });
});

test("the table refuses amounts that are not whole, nonnegative cents", () => {
  using db = plansDb();
  const upsert = db.query(upsertPlanQuery);
  expect(() => upsert.run("2026-12", "Groceries", -1, "e", "1")).toThrow();
  expect(() => upsert.run("2026-12", "Groceries", 1.5, "e", "1")).toThrow();
  expect(() => upsert.run("2026-12", "Groceries", "lots", "e", "1")).toThrow();
});

test("the items migration keeps the plans saved before it", () => {
  using db = new Database(":memory:");
  db.exec(migration("0007_plans.sql"));
  db.query(upsertPlanQuery).run("2026-12", "Groceries", 40000, "member1@example.test", "1");
  db.exec(migration("0008_plan_items.sql"));
  expect(db.query(readPlansQuery).all("2026-12")).toEqual([{ category: "Groceries", cents: 40000 }]);
  expect(db.query(readItemsQuery).all("2026-12")).toEqual([]);
});

test("an item write touches only its own month, category and id, and items keep the order they were added in", () => {
  using db = plansDb();
  const upsert = db.query(upsertItemQuery);
  // month, category, id, name, cents, at, email
  upsert.run("2026-12", "Gifts", "item-mom-0001", "Gift for Mom", 5000, "1", "member1@example.test");
  upsert.run("2026-12", "Gifts", "item-dad-0002", "Gift for Dad", 0, "2", "member2@example.test");
  upsert.run("2026-12", "Travel", "item-train-03", "Train", 4000, "3", "member1@example.test");
  upsert.run("2026-11", "Gifts", "item-mom-0001", "Old gift", 100, "1", "member1@example.test");
  upsert.run("2026-12", "Gifts", "item-mom-0001", "Gift for Mom", 6000, "4", "member2@example.test");
  db.query(deleteItemQuery).run("2026-12", "Travel", "item-train-03");
  db.query(deleteItemQuery).run("2026-12", "Gifts", "item-train-03");
  expect(db.query(readItemsQuery).all("2026-12")).toEqual([
    { category: "Gifts", id: "item-mom-0001", name: "Gift for Mom", cents: 6000 },
    { category: "Gifts", id: "item-dad-0002", name: "Gift for Dad", cents: 0 },
  ]);
  expect(db.query("SELECT created, email, at FROM plan_items WHERE id = 'item-mom-0001' AND month = '2026-12'").get()).toEqual({
    created: "1",
    email: "member2@example.test",
    at: "4",
  });
  expect(db.query(readItemsQuery).all("2026-11")).toEqual([{ category: "Gifts", id: "item-mom-0001", name: "Old gift", cents: 100 }]);
  expect(() => upsert.run("2026-12", "Gifts", "item-bad-0004", "Bad", -1, "5", "e")).toThrow();
  expect(() => upsert.run("2026-12", "Gifts", "item-bad-0004", "Bad", 1.5, "5", "e")).toThrow();
});
