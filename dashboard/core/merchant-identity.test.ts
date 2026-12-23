import { PRIMARY_ID } from "../app/domain/Identity.ts";
import { expect, test } from "bun:test";
import type { RawRow, Rules } from "../app/domain/contracts.ts";
import { buildModel } from "./model.ts";

const payments = (keys: string[]) =>
  keys.map((merchant, i): RawRow => ({
    id: `payment-${i}`,
    date: "2026-12-08",
    account: "op",
    owner: PRIMARY_ID,
    amount: -10,
    amount_orig: -10,
    currency: "EUR",
    counterparty: merchant.toUpperCase(),
    kind: "CARD PAYMENT",
    details: "",
    party: "",
    iban: "",
    merchant,
    source: "api",
  }));

test("groups Lidl and Intersport identities without merging unrelated card payments or their categories", () => {
  const keys = ["lidl", "lidlhelsinkiitakeskus", "lidlhelsinkitripla", "lidlvantaamyyrmanni", "intersport", "trading card", "trading card"];
  const rows = payments(keys);
  const rules: Omit<Rules, "logos"> = {
    merchants: { lidl: { category: "Groceries" }, intersport: { category: "Gifts & donations" } },
    brands: { lidl: { brand: "Lidl", domain: "lidl.fi" } },
    overrides: [{ note: "Card detail", match: { id: "payment-5" }, set: { brand: "Intersport", category: "Sports & hobbies" } }],
    offsets: [],
    rebook: [],
    places: { online: [], brand_city: {}, points: {} },
  };
  const expected = [
    ["lidl", "Lidl", "lidl.fi", "Groceries"],
    ["lidl", "Lidl", "lidl.fi", "Groceries"],
    ["lidl", "Lidl", "lidl.fi", "Groceries"],
    ["lidl", "Lidl", "lidl.fi", "Groceries"],
    ["intersport", "Intersport", "intersport.fi", "Gifts & donations"],
    ["intersport", "Intersport", "intersport.fi", "Sports & hobbies"],
    ["trading card", "TRADING CARD", "", "Other spending"],
  ];
  const byId = Object.fromEntries(buildModel(rows, rules).txns.map((x) => [x.id, x]));
  expect(
    rows.map((x) => {
      const t = byId[x.id];
      expect(t.counterparty).toBe(x.counterparty);
      expect(t.amount).toBe(x.amount);
      return [t.merchant, t.brand, t.domain, t.category];
    }),
  ).toEqual(expected);
});

test("groups matching brand and domain without merging sibling brands or overwriting payment categories", () => {
  const keys = ["k-market kamppi", "k-market myyrmaki", "k-supermarket center", "k-supermarket west", "sample one", "sample two", "sample"];
  const rows = payments(keys);
  const rules: Omit<Rules, "logos"> = {
    merchants: Object.fromEntries(keys.map((key) => [key, { category: "Groceries" }])),
    brands: {
      "k-market kamppi": { brand: "K-Market", domain: "k-ruoka.fi" },
      "k-market myyrmaki": { brand: "K-Market", domain: "k-ruoka.fi" },
      "k-supermarket center": { brand: "K-Supermarket", domain: "k-ruoka.fi" },
      "k-supermarket west": { brand: "K-Supermarket", domain: "k-ruoka.fi" },
      "sample one": { brand: "Sample", domain: "sample.fi" },
      "sample two": { brand: "Sample", domain: "sample.fi" },
      sample: { brand: "Sample", domain: "unrelated.example" },
    },
    overrides: [],
    offsets: [],
    rebook: [],
    places: { online: [], brand_city: {}, points: {} },
  };
  const edits = [{ target: "merchant:k-market kamppi", category: "Gifts & donations", email: "fixture@example.com", at: "2026-12-09" }];
  const byId = Object.fromEntries(buildModel(rows, rules, { edits }).txns.map((x) => [x.id, x]));
  expect(rows.map((x) => byId[x.id].merchant)).toEqual([
    "k-market",
    "k-market",
    "k-supermarket",
    "k-supermarket",
    "sample one",
    "sample two",
    "sample",
  ]);
  expect(byId["payment-0"].category).toBe("Gifts & donations");
  expect(byId["payment-1"].category).toBe("Groceries");
});
