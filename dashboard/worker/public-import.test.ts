import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { importSql } from "./seed.ts";
const row = { id: "fixture-1", date: "2026-03-01", account: "joint-card", owner: "joint", amount: -20, counterparty: "Example Shop's" };
test("import is idempotent and preserves unrelated rows", async () => {
  const db = new Database(":memory:");
  db.exec(await Bun.file(new URL("../migrations/0001_init.sql", import.meta.url)).text());
  db.exec("INSERT INTO txns(id,account,date,source,pending,row) VALUES('api:existing','card','2026-03-01','api',0,'{}')");
  db.exec(importSql([row]));
  db.exec(importSql([{ ...row, amount: -24 }]));
  expect(db.query("SELECT count(*) AS n FROM txns").get()).toEqual({ n: 2 });
  const entry = db.query<{ row: string }, []>("SELECT row FROM txns WHERE id='import:fixture-1'").get();
  const imported = JSON.parse(entry!.row) as { amount: number; counterparty: string };
  expect(imported.amount).toBe(-24);
  expect(imported.counterparty).toBe("Example Shop's");
});
test("invalid data and duplicate IDs fail before emitting SQL", () => {
  expect(() => importSql([row, row])).toThrow();
  expect(() => importSql([{ ...row, date: "2026-02-31" }])).toThrow();
  expect(() => importSql([{ ...row, owner: "INVALID!" }])).toThrow();
});
