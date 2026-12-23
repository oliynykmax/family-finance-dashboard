import { SECONDARY_ID } from "../app/domain/Identity.ts";
import { expect, test } from "bun:test";
import type { Balance } from "../app/domain/NetWorth.ts";
import { reconcileTransit, type Observed } from "./transit.ts";
const accounts = [
  { account: "nordea", iban: "FI1" },
  { account: "revolut", iban: "LT2" },
];
const at = "2026-12-01T10:00:00Z",
  prior = "2026-12-01T09:00:00Z";
const balances = (n: number, r = 0): Balance[] => [
  { feed: "nordea", currency: "EUR", amount: n, eur: n, asOf: at },
  { feed: "revolut", currency: "EUR", amount: r, eur: r, asOf: at },
];
const debit: Observed = {
  id: "a",
  date: "2026-12-01",
  account: "nordea",
  owner: SECONDARY_ID,
  amount: -120,
  amount_orig: -120,
  currency: "EUR",
  counterparty: "",
  kind: "",
  details: "",
  party: "",
  iban: "LT2",
  merchant: "",
  source: "api",
  scanned_at: "2026-12-01T08:30:00Z",
  changed: true,
};
const fresh = new Set(["nordea", "revolut"]);
const estimate = { id: "a", from: "nordea", to: "revolut", eur: 120, started: debit.scanned_at, debitDate: debit.date };
test("isolated booked debit whose source balance moved creates an estimate, including after a pending observation", () => {
  expect(reconcileTransit(accounts, [debit], balances(200), balances(80), prior, at, [], fresh)).toEqual([estimate]);
  expect(reconcileTransit(accounts, [{ ...debit, pending: true }], balances(200), balances(80), prior, at, [], fresh)).toEqual([estimate]);
  expect(reconcileTransit(accounts, [debit], balances(200), balances(200), prior, at, [], fresh)).toEqual([]);
  expect(reconcileTransit(accounts, [debit, { ...debit, id: "b" }], balances(200), balances(80), prior, at, [], fresh)).toEqual([]);
  expect(reconcileTransit(accounts, [debit], balances(200), balances(80, 120), prior, at, [], fresh)).toEqual([]);
  expect(reconcileTransit(accounts, [debit], balances(200), balances(80), prior, at, [], new Set(["nordea"]))).toEqual([]);
});
test("estimate ends only when a unique booked matching credit has a matching balance movement", () => {
  const credit = { ...debit, id: "b", account: "revolut", amount: 120, iban: "FI1" };
  expect(reconcileTransit(accounts, [credit], balances(80), balances(80, 120), prior, at, [estimate], fresh)).toEqual([
    { ...estimate, resolved: true },
  ]);
  expect(reconcileTransit(accounts, [{ ...credit, pending: true }], balances(80), balances(80), prior, at, [estimate], fresh)).toEqual([
    estimate,
  ]);
  expect(reconcileTransit(accounts, [{ ...credit, iban: "" }], balances(80), balances(80, 120), prior, at, [estimate], fresh)).toEqual([
    { ...estimate, resolved: true },
  ]);
  expect(reconcileTransit(accounts, [credit], balances(80), balances(80, 120), prior, at, [estimate], new Set(["nordea"]))).toEqual([
    estimate,
  ]);
});
test("estimates expire without being renewed", () => {
  expect(reconcileTransit(accounts, [], balances(80), balances(80), prior, "2026-12-04T10:00:00Z", [estimate], new Set())).toEqual([]);
});

test("an observed reversal clears an estimate but an unrelated destination increase does not", () => {
  expect(
    reconcileTransit(accounts, [{ ...debit, id: "refund", amount: 120 }], balances(80), balances(200), prior, at, [estimate], fresh),
  ).toEqual([{ ...estimate, resolved: true }]);
  expect(reconcileTransit(accounts, [], balances(80), balances(200), prior, at, [estimate], fresh)).toEqual([estimate]);
  expect(reconcileTransit(accounts, [], balances(80), balances(80, 120), prior, at, [estimate], fresh)).toEqual([estimate]);
});
