import { expect, test } from "bun:test";
import { staticData } from "../scripts/static.ts";
import { PRIMARY_ID } from "../app/domain/Identity.ts";
import { buildModel } from "./model.ts";
import type { RawRow, Rules } from "../app/domain/contracts.ts";
import merchants from "../../rules/merchants.json";
import brands from "../../rules/brands.json";

test("Finnish public merchant catalog categorizes sample payments with local image assets", async () => {
  const keys = ["lidl", "prisma", "s-market", "k-market", "hesburger", "vr", "elisa", "fortum", "invented shop"];
  const rows = keys.map((merchant, i): RawRow => ({
    id: `catalog-${i}`, merchant, counterparty: merchant, date: "2026-01-01", amount: -10, amount_orig: -10,
    currency: "EUR", account: "op", owner: PRIMARY_ID, kind: "CARD PAYMENT", details: "", party: "", iban: "", source: "api",
  }));
  const rules: Omit<Rules, "logos"> = { merchants, brands, offsets: [], rebook: [], overrides: [], places: { online: [], brand_city: {}, points: {} } };
  const { txns } = buildModel(rows, rules);
  expect(keys.map((_, i) => txns.find((t) => t.id === `catalog-${i}`)?.category)).toEqual([
    "Groceries", "Groceries", "Groceries", "Groceries", "Restaurants & cafes", "Transport", "Utilities & phone", "Utilities & phone", "Other spending",
  ]);
  const data = await staticData();
  expect(data.rules.logos["lidl.fi"]).toBe("/logos/lidl.fi.png");
  expect(data.files.has("vr.fi.png")).toBe(true);
  expect(Object.keys(brands)).toHaveLength(54);
});
