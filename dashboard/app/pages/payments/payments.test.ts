import { PRIMARY_ID, SECONDARY_ID } from "../../domain/Identity.ts";
import { expect, test } from "bun:test";
import { merchantCategoryDefaults } from "../../../core/merchant.ts";
import { paymentOrder, transferEndpoints } from "./payments.ts";

test("uses first scanner sighting when a same-day payment has no bank time", () => {
  type Row = Parameters<typeof paymentOrder>[0] & { id: string };
  const rows: Row[] = [
    { id: "statement", date: "2026-11-30", time: "", scanned_at: "", amount: -50 },
    { id: "first", date: "2026-11-30", time: "", scanned_at: "2026-11-30T09:00:00.000Z", amount: -10 },
    { id: "later", date: "2026-11-30", time: "", scanned_at: "2026-11-30T11:00:00.000Z", amount: -1 },
    { id: "timed", date: "2026-11-30", time: 12 * 3600, scanned_at: "2026-11-30T08:00:00.000Z", amount: -100 },
  ];

  expect([...rows].sort(paymentOrder).map((row) => row.id)).toEqual(["timed", "later", "first", "statement"]);
});

test("uses short, directional account names without discarding the full labels", () => {
  const endpoints = transferEndpoints(
    {
      source: { bank: "Revolut", label: "Revolut (Member B)" },
      target: { bank: "Monobank", label: "Monobank (Member B, UAH)" },
    },
    { out: { account: "source", owner: SECONDARY_ID }, in: { account: "target", owner: SECONDARY_ID } },
  );

  expect(endpoints).toEqual({
    from: { full: "Revolut (Member B)", short: "Revolut" },
    to: { full: "Monobank (Member B, UAH)", short: "Monobank" },
  });
});

test("distinguishes accounts at the same bank and falls back for missing metadata", () => {
  const accounts = {
    source: { bank: "OP", label: "OP current account" },
    savings: { bank: "OP", label: "OP savings" },
  };

  expect(
    transferEndpoints(accounts, { out: { account: "source", owner: PRIMARY_ID }, in: { account: "savings", owner: PRIMARY_ID } }),
  ).toEqual({
    from: { full: "OP current account", short: "OP current account" },
    to: { full: "OP savings", short: "OP savings" },
  });
  expect(
    transferEndpoints(accounts, { out: { account: "source", owner: PRIMARY_ID }, in: { account: "unmapped", owner: PRIMARY_ID } }).to,
  ).toEqual({
    full: "unmapped",
    short: "unmapped",
  });
});

test("keeps both owners visible on a transfer between people", () => {
  const endpoints = transferEndpoints(
    {
      source: { bank: "Revolut", label: "Revolut (Member A)" },
      target: { bank: "Revolut", label: "Revolut (Member B)" },
    },
    { out: { account: "source", owner: PRIMARY_ID }, in: { account: "target", owner: SECONDARY_ID } },
  );

  expect(endpoints.from.short).toBe("Member A · Revolut");
  expect(endpoints.to.short).toBe("Member B · Revolut");
});

const knownShop = {
  flow: "expense",
  brand: "Lidl",
  merchant: "lidl",
  category: "Groceries",
  confidence: "high",
} as const;

test("defaults to the merchant's consistent spending category across store variants", () => {
  const defaults = merchantCategoryDefaults([knownShop, { ...knownShop, brand: "LIDL", merchant: "lidl city centre" }]);
  expect(defaults.get("lidl")).toBe("Groceries");
});

test("does not default from guesses, uncategorized payments, or income alone", () => {
  const defaults = merchantCategoryDefaults([
    { ...knownShop, confidence: "low" },
    { ...knownShop, category: "Other spending" },
    { ...knownShop, flow: "income" },
  ]);
  expect(defaults.has("lidl")).toBe(false);
  expect(merchantCategoryDefaults([{ ...knownShop, confidence: "low", edited: "row:1" }]).get("lidl")).toBe("Groceries");
});

test("does not guess between conflicting categories", () => {
  const defaults = merchantCategoryDefaults([knownShop, { ...knownShop, category: "Clothing" }, knownShop]);
  expect(defaults.get("lidl")).toBeNull();
});
