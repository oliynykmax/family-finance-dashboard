import { expect, test } from "bun:test";
import { categorySummary } from "./summary.ts";

test("a single payment shows its share of the selected spending", () => {
  expect(categorySummary([{ amount: -410 }], 890)).toEqual({ total: 410, detail: "1 payment · 46% of spending" });
});

test("refunds reduce the total without counting as payments", () => {
  const rows = [{ amount: -21.1 }, { amount: -10.2 }, { amount: 1.3 }];
  expect(categorySummary(rows, 60)).toEqual({ total: 30, detail: "2 payments · 1 refund · 50% of spending" });
  expect(categorySummary(rows)).toEqual({ total: 30, detail: "2 payments · 1 refund" });
});

test("empty, refunded and negative spending selections omit misleading percentages", () => {
  expect(categorySummary([], 0)).toEqual({ total: 0, detail: "0 payments" });
  expect(categorySummary([{ amount: 5 }], -5)).toEqual({ total: -5, detail: "1 refund" });
  expect(categorySummary([{ amount: -5 }], 0)).toEqual({ total: 5, detail: "1 payment" });
});
