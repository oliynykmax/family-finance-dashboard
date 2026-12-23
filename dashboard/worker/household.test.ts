import { expect, test } from "bun:test";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { Effect } from "effect";
import type { D1 } from "@alchemy.run/cloudflare";
import { readdirSync, readFileSync } from "node:fs";
import { seedHousehold } from "../app/domain/Identity.ts";
import { householdStore } from "./household.ts";
import { importSql } from "./seed.ts";

const run = <A, E, R>(effect: Effect.Effect<A,E,R>) => Effect.runPromise(effect as Effect.Effect<A,E,never>);
function fixture() {
  const sqlite = new Database(":memory:");
  for (const name of readdirSync(import.meta.dir + "/../migrations").sort())
    sqlite.exec(readFileSync(import.meta.dir + "/../migrations/" + name, "utf8"));
  type Statement = { sql: string; args: SQLQueryBindings[] };
  const prepare = (sql: string) => ({ sql, args: [], bind: (...args: SQLQueryBindings[]) => ({ sql, args }) });
  const batch = (statements: Statement[]) => Effect.sync(() => sqlite.transaction(() =>
    statements.map(({ sql, args }) => ({ results: sqlite.query(sql).all(...args) })))());
  const store = householdStore({ prepare, batch } as unknown as D1.QueryDatabaseClient);
  return { sqlite, store };
}
test("D1 roster persists across reads and adds people without changing the configured seed", async () => {
  const { sqlite, store } = fixture();
  try {
    expect(await run(store.read)).toEqual(seedHousehold);
    const person = { id: "dynamic_test", label: "New person" };
    const after = await run(store.add(person, "tester@example.test"));
    expect(after.members).toEqual([...seedHousehold.members, person]);
    expect(await run(store.add(person, "tester@example.test"))).toEqual(after);
    expect(await run(store.add({ ...person, label: "Conflict" }, "tester")).then(() => "", (e: unknown) => String(e))).not.toBe("");
    const row = { id: "dynamic", date: "2026-03-01", account: "revolut_dynamic_test", owner: person.id, amount: -20, counterparty: "Example" };
    sqlite.exec(importSql([row]));
    const before = sqlite.query("SELECT row FROM txns").all();
    const changed = await run(store.rename({ ...person, label: "Renamed" }, "tester"));
    expect(changed.members.at(-1)).toEqual({ ...person, label: "Renamed" });
    expect(await run(store.read)).toEqual(changed);
    expect(sqlite.query("SELECT row FROM txns").all()).toEqual(before);
    expect(() => sqlite.exec(importSql([{ ...row, owner: "not_enrolled" }]))).toThrow();
    expect(() => sqlite.exec("DELETE FROM household_members WHERE id='dynamic_test'")).toThrow();
    expect(() => sqlite.exec("UPDATE household_members SET id='other' WHERE id='dynamic_test'")).toThrow();
  } finally { sqlite.close(); }
});

test("initialization refuses to orphan existing ledger rows", async () => {
  const { sqlite, store } = fixture();
  try {
    sqlite.exec(importSql([{ id:"existing", date:"2026-03-01", account:"personal", owner:"not_seeded", amount:-1, counterparty:"Example" }]));
    expect(await run(store.read).then(() => "", (e: unknown) => String(e))).toContain("Seed roster");
    expect(sqlite.query("SELECT count(*) AS n FROM household_members").get()).toEqual({ n: 0 });
    expect(sqlite.query("SELECT count(*) AS n FROM txns").get()).toEqual({ n: 1 });
  } finally { sqlite.close(); }
});
