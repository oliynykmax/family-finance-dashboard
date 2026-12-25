import { PRIMARY_ID, accountFor } from "../app/domain/Identity.ts";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dataBody, dataQueries } from "./data.ts";
import { upsertTxnQuery } from "./txns.ts";

const dir = `${import.meta.dir}/../migrations`;
const migrated = () => {
  const db = new Database(":memory:");
  for (const name of readdirSync(dir).sort()) db.exec(readFileSync(`${dir}/${name}`, "utf8"));
  return db;
};

test("/api/data answers with every table's rows in the body the dashboard reads", () => {
  using db = migrated();
  const txn = (id: string, merchant: string) =>
    db
      .query(upsertTxnQuery)
      .run(id, "t212", "2026-12-02", "api", 0, "1", JSON.stringify({ id, merchant, amount: -1 }), "2026-12-02T10:00:00Z");
  txn("t212:a", "yalla");
  txn("t212:b", "k-market");
  db.query("INSERT INTO feeds (feed, ok_at, checked_at, error) VALUES (?, ?, ?, ?)").run("trading212", "a", "2026-12-02T10:00:00Z", null);
  db.query("INSERT INTO feeds (feed, ok_at, checked_at, error) VALUES (?, ?, ?, ?)").run(
    accountFor("monobank", PRIMARY_ID),
    null,
    "2026-12-02T09:00:00Z",
    "down",
  );
  db.query("INSERT INTO edits (target, category, email, at) VALUES (?, ?, ?, ?)").run("row:t212:a", "Groceries", "member1", "1");
  db.query("INSERT INTO deleted (id, email, at) VALUES (?, ?, ?)").run("t212:c", "fixture-member2", "2");
  db.query("INSERT INTO merchant_logos (merchant, icon) VALUES (?, ?)").run("yalla", "data:image/png;base64,AA==");
  db.query(
    "UPDATE merchant_enrichment SET state = 'enriched', brand = 'Yalla', domain = 'yalla.fi', category = 'Restaurants & cafes' WHERE merchant = ?",
  ).run("yalla");

  expect(dataBody(dataQueries.map((query) => db.query(query).all() as Array<Record<string, unknown>>))).toBe(
    '{"rows":[{"id":"t212:a","merchant":"yalla","amount":-1,"scanned_at":"2026-12-02T10:00:00Z"},' +
      '{"id":"t212:b","merchant":"k-market","amount":-1,"scanned_at":"2026-12-02T10:00:00Z"}],' +
      '"feeds":[{"feed":"trading212","okAt":"a","checkedAt":"2026-12-02T10:00:00Z","error":null},{"feed":"' +
      accountFor("monobank", PRIMARY_ID) +
      '","okAt":null,"checkedAt":"2026-12-02T09:00:00Z","error":"down"}],' +
      '"checkedAt":"2026-12-02T09:00:00Z",' +
      '"edits":[{"target":"row:t212:a","category":"Groceries","email":"member1","at":"1"}],' +
      '"deleted":[{"id":"t212:c","email":"fixture-member2","at":"2"}],' +
      '"analyticsExclusions":[],"merchantProfiles":[{"merchant":"yalla","brand":"Yalla","domain":"yalla.fi","category":"Restaurants & cafes","icon":null}],' +
      '"merchantLogos":[{"merchant":"yalla","icon":"data:image/png;base64,AA=="}]}',
  );
});
