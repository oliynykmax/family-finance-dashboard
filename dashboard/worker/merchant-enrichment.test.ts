import { PRIMARY_ID, accountFor } from "../app/domain/Identity.ts";
import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import type { Model, Rules } from "../app/domain/contracts.ts";
import { merchantCandidates, withMerchantLogos, withMerchantProfiles } from "../core/merchant-enrichment.ts";
import { parseMerchantCall, parseMerchantLogo } from "./merchant-enrichment.ts";

import { upsertTxnQuery } from "./txns.ts";

const goodIcon = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1cAAAAASUVORK5CYII=";
const example = {
  merchant: "example bakery",
  brand: "Example Bakery",
  category: "Restaurants & cafes",
  domain: "example.com",
  icon: goodIcon,
  evidence: "https://example.com/",
};
test("isolates merchant writes to validated types and bounded PNG assets", () => {
  expect(parseMerchantCall("finance_enrich_merchant", example)).toMatchObject({ kind: "apply" });
  expect(parseMerchantCall("finance_enrich_merchant", { ...example, icon: btoa("<svg/>") })).toBe(null);
  expect(parseMerchantCall("finance_enrich_merchant", { ...example, category: "invented" })).toBe(null);
  expect(parseMerchantCall("finance_enrich_merchant", { ...example, evidence: "javascript:alert(1)" })).toBe(null);
  expect(parseMerchantCall("finance_enrich_merchant", { ...example, amount: 25 })).toBe(null);
  expect(parseMerchantCall("finance_list_unknown_merchants", { account: "account" })).toBe(null);
  expect(parseMerchantCall("code", {})).toBeUndefined();
});
test("manual logos are bounded, shared by merchant key, and do not rewrite brands or categories", () => {
  const logo = { merchant: "example bakery", icon: goodIcon };
  expect(parseMerchantLogo(logo)).toEqual(logo);
  expect(parseMerchantLogo({ ...logo, icon: "https://example.com/logo.png" })).toBe(null);
  expect(parseMerchantLogo({ ...logo, icon: btoa("<svg/>") })).toBe(null);
  expect(parseMerchantLogo({ ...logo, icon: "A".repeat(5604) })).toBe(null);
  const source = {
    merchants: { "example bakery": { category: "Groceries" } },
    brands: { "example bakery": { brand: "Example Bakery", domain: "example.com" } },
    logos: { "example.com": "/logos/example.com.png" },
  } as unknown as Rules;
  const merged = withMerchantLogos(source, [logo]);
  expect(merged.merchants).toBe(source.merchants);
  expect(merged.brands[logo.merchant]).toEqual({ brand: "Example Bakery", domain: "merchant-logo:example bakery" });
  expect(merged.logos["merchant-logo:example bakery"]).toBe("data:image/png;base64," + goodIcon);
  expect(merged.logos["example.com"]).toBe(source.logos["example.com"]);
});

test("selects only unresolved expenses and emits only the merchant key", () => {
  const model = {
    txns: [
      { merchant: "example bakery", flow: "expense", confidence: "unknown", category: "Other spending", amount: -50 },
      { merchant: "some person", flow: "transfer", confidence: "unknown", category: "Other spending" },
      { merchant: "my choice", flow: "expense", confidence: "unknown", category: "Other spending", edited: "row:123" },
    ],
  } as unknown as Model;
  expect(merchantCandidates(model, ["example bakery", "some person", "my choice"])).toEqual([{ merchant: "example bakery" }]);
});
test("merges runtime profiles without overwriting explicitly configured rules or bundled logos", () => {
  const source = {
    merchants: { "example bakery": { category: "Groceries" } },
    brands: {},
    logos: { "example.com": "/logos/example.com.png" },
  } as unknown as Rules;
  const merged = withMerchantProfiles(source, [example, { ...example, merchant: "new cafe", domain: "cafe.example.com" }]);
  expect(merged.merchants["example bakery"]?.category).toBe("Groceries");
  expect(merged.merchants["new cafe"]?.category).toBe("Restaurants & cafes");
  expect(merged.logos["example.com"]).toBe("/logos/example.com.png");
  expect(merged.logos["cafe.example.com"]).toBe("data:image/png;base64," + goodIcon);
  expect(source.merchants["new cafe"]).toBeUndefined();
});
test("queues a newly booked expense once and never queues baseline history", async () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE txns(id TEXT PRIMARY KEY, source TEXT, pending INT, row TEXT)");
    const add = db.query("INSERT INTO txns VALUES (?, 'api', ?, ?)");
    const row = (merchant: string, amount: number) => JSON.stringify({ merchant, amount });
    add.run("old", 0, row("existing cafe", -10));
    db.exec(await Bun.file(new URL("../migrations/0011_merchant_enrichment.sql", import.meta.url)).text());
    add.run("old-again", 0, row("existing cafe", -12));
    add.run("pending", 1, row("new cafe", -21));
    add.run("income", 0, row("income source", 23));
    expect(db.query("SELECT merchant FROM merchant_enrichment WHERE state='pending'").all()).toEqual([]);
    db.exec("UPDATE txns SET pending=0 WHERE id='pending'");
    add.run("again", 0, row("new cafe", -30));
    expect(db.query("SELECT merchant FROM merchant_enrichment WHERE state='pending'").all()).toEqual([{ merchant: "new cafe" }]);
  } finally {
    db.close();
  }
});

test("bank upserts can book repeated merchants without undoing merchant enrichment", async () => {
  using db = new Database(":memory:");
  for (const migration of ["0001_init", "0004_scanned_at", "0011_merchant_enrichment", "0014_merchant_queue_conflict"])
    db.exec(await Bun.file(new URL(`../migrations/${migration}.sql`, import.meta.url)).text());
  const write = (id: string, pending: number) => {
    const at = "2026-12-10T12:00:00Z";
    db.query(upsertTxnQuery).run(
      id,
      accountFor("revolut", PRIMARY_ID),
      "2026-12-10",
      "api",
      pending,
      at,
      JSON.stringify({ merchant: "shared shop", amount: -10 }),
      at,
    );
  };
  write("first", 0);
  db.exec("UPDATE merchant_enrichment SET state='enriched' WHERE merchant='shared shop'");
  write("second", 1);
  write("second", 0);
  write("third", 0);
  expect(db.query("SELECT id FROM txns WHERE pending=0 ORDER BY id").all()).toEqual([{ id: "first" }, { id: "second" }, { id: "third" }]);
  expect(db.query("SELECT merchant,state FROM merchant_enrichment").all()).toEqual([{ merchant: "shared shop", state: "enriched" }]);
});
