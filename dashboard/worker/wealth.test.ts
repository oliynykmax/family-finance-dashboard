import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { historyQuery, withOpeningCash } from "./wealth.ts";

test("history keeps earlier account sets and chooses the latest snapshot on each day", () => {
  using db = new Database(":memory:");
  db.exec(`
    CREATE TABLE wealth_history (day TEXT, scope TEXT, as_of TEXT, eur REAL, transit REAL DEFAULT 0);
    INSERT INTO wealth_history (day, scope, as_of, eur) VALUES
      ('2026-11-30', 'before', '2026-11-30T12:00:00Z', 100),
      ('2026-12-01', 'before', '2026-12-01T10:00:00Z', 110),
      ('2026-12-01', 'after', '2026-12-01T12:00:00Z', 120),
      ('2026-12-02', 'after', '2026-12-02T12:00:00Z', 130);
  `);
  expect(db.query(historyQuery).all()).toEqual([
    { day: "2026-11-30", eur: 100, transit: 0 },
    { day: "2026-12-01", eur: 120, transit: 0 },
    { day: "2026-12-02", eur: 130, transit: 0 },
  ]);
});

test("migration and guarded snapshot upsert reject a concurrent stale baseline", () => {
  using db = new Database(":memory:");
  db.exec(
    `CREATE TABLE wealth_history (day TEXT NOT NULL, scope TEXT NOT NULL, as_of TEXT NOT NULL, eur REAL NOT NULL, PRIMARY KEY (scope, day));`,
  );
  db.exec(readFileSync(import.meta.dir + "/../migrations/0006_transit.sql", "utf8"));
  const insert = db.query(`INSERT INTO wealth_history (day, scope, as_of, eur, transit, accounts, estimates, seen)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE coalesce((SELECT max(as_of) FROM wealth_history WHERE scope = ? AND accounts IS NOT NULL), '') = ?
    ON CONFLICT (scope, day) DO UPDATE SET as_of = excluded.as_of, eur = excluded.eur, transit = excluded.transit, accounts = excluded.accounts, estimates = excluded.estimates, seen = excluded.seen
    WHERE excluded.as_of >= wealth_history.as_of`);
  insert.run("2026-12-01", "scope", "1", 100, 0, "[]", "[]", "{}", "scope", "");
  insert.run("2026-12-01", "scope", "2", 200, 0, "[]", "[]", "{}", "scope", "1");
  insert.run("2026-12-01", "scope", "3", 300, 0, "[]", "[]", "{}", "scope", "1");
  expect(db.query("SELECT eur FROM wealth_history").get()).toEqual({ eur: 200 });
});

test("opening cash changes balances and only the covered net worth history, without changing stored snapshots", () => {
  using db = new Database(":memory:");
  db.exec(readFileSync(import.meta.dir + "/../migrations/0013_opening_cash.sql", "utf8"));
  db.query("INSERT INTO opening_cash VALUES (?, ?, ?, ?, ?)").run("USD", 10000, 9100, "2026-11-30", "2026-12-01");
  const history = [
    { day: "2026-11-29", eur: 600, transit: 20 },
    { day: "2026-11-30", eur: 650, transit: 15 },
    { day: "2026-12-01", eur: 700, transit: 0 },
  ];
  const entries = db
    .query<{ currency: "USD"; amount_cents: number; eur_cents: number; effective_day: string }, []>(
      "SELECT currency, amount_cents, eur_cents, effective_day FROM opening_cash",
    )
    .all();
  const result = withOpeningCash(history, entries, "2026-12-01");
  expect(result.accounts).toEqual([
    { feed: "cash", currency: "EUR", amount: 0, eur: 0, asOf: "" },
    { feed: "cash", currency: "USD", amount: 100, eur: 91, asOf: "2026-11-30" },
  ]);
  expect(result.history.map((p) => [p.eur, p.transit])).toEqual([
    [600, 20],
    [741, 15],
    [791, 0],
  ]);
  expect(history[1]?.eur).toBe(650);
  expect(withOpeningCash(history.slice(0, 1), entries, "2026-11-29").accounts[1]?.asOf).toBe("");
});
