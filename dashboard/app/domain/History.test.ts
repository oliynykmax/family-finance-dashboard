import { PRIMARY_ID, SECONDARY_ID } from "./Identity.ts";
import { expect, test } from "bun:test";
import type { Transaction } from "./contracts.ts";
import { categoryHistory, historyMonths, monthTotals } from "./History.ts";
import { monthSpending } from "./Spending.ts";

const txn = (date: string, category: string, amount: number, flow = "expense", owner: Transaction["owner"] = PRIMARY_ID) =>
  ({ date, category, amount, flow, owner }) as unknown as Transaction;

const txns = [
  txn("2026-09-03", "Salary", 3000, "income"),
  txn("2026-09-05", "Groceries", -200),
  txn("2026-09-09", "Groceries", -50, "expense", SECONDARY_ID),
  txn("2026-10-01", "Salary", 3100, "income"),
  txn("2026-10-02", "Kela", 300, "income", SECONDARY_ID),
  txn("2026-10-04", "Groceries", -120),
  // A refund nets into its category, so it lowers spending and is not income.
  txn("2026-10-06", "Groceries", 20),
  txn("2026-10-07", "Restaurants & cafes", -400),
  // Savings moves and offset purchases count as neither.
  txn("2026-10-08", "Transfer", -900, "transfer"),
  txn("2026-10-09", "Paid back", -60, "offset"),
  txn("2026-11-01", "Salary", 3200, "income"),
  txn("2026-11-02", "Groceries", -80),
  // Not yet happened.
  txn("2026-11-20", "Groceries", -999),
  txn("2026-11-21", "Salary", 999, "income"),
];
const today = "2026-11-10";

test("History lists the months up to the selected one, newest first", () => {
  const months = ["2026-08", "2026-09", "2026-10", "2026-11"];
  expect(historyMonths(months, "2026-10")).toEqual(["2026-10", "2026-09", "2026-08"]);
  expect(historyMonths(months, "2026-11")).toEqual(["2026-11", "2026-10", "2026-09", "2026-08"]);
});

test("a month's totals are its income and Analytics' spending, to today, for the people selected", () => {
  const months = ["2026-11", "2026-10", "2026-09"];
  expect(monthTotals(txns, "all", months, today)).toEqual([
    { month: "2026-11", earned: 3200, spent: 80 },
    { month: "2026-10", earned: 3400, spent: 500 },
    { month: "2026-09", earned: 3000, spent: 250 },
  ]);
  expect(monthTotals(txns, PRIMARY_ID, ["2026-10", "2026-09"], today)).toEqual([
    { month: "2026-10", earned: 3100, spent: 500 },
    { month: "2026-09", earned: 3000, spent: 200 },
  ]);
  expect(monthTotals(txns, "none", ["2026-10"], today)).toEqual([{ month: "2026-10", earned: 0, spent: 0 }]);
  for (const month of months) {
    const donut = monthSpending(txns, "all", month, today).reduce((sum, row) => sum + row.amount, 0);
    expect(monthTotals(txns, "all", [month], today)[0]?.spent).toBe(donut);
  }
});

test("a category's history is the donut's figure for each month, with months it had none at zero", () => {
  const history = categoryHistory(txns, "all", ["2026-11", "2026-10", "2026-09"], today);
  expect(history.categories).toEqual(["Groceries", "Restaurants & cafes"]);
  expect(history.of("Groceries")).toEqual([
    { month: "2026-11", amount: 80 },
    { month: "2026-10", amount: 100 },
    { month: "2026-09", amount: 250 },
  ]);
  expect(history.of("Restaurants & cafes")).toEqual([
    { month: "2026-11", amount: 0 },
    { month: "2026-10", amount: 400 },
    { month: "2026-09", amount: 0 },
  ]);
});
