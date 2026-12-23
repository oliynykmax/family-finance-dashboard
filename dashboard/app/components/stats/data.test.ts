import { expect, test } from "bun:test";
import { reportActivity, reportCoverage } from "./data.ts";

test("yearly coverage follows the selected rows, including December and repeated accounts", () => {
  expect(
    reportCoverage([
      { date: "2026-12-01", account: "a" },
      { date: "2026-02-01", account: "a" },
      { date: "2026-10-01", account: "b" },
    ]),
  ).toBe("Feb–Dec 2026 · 3 transactions · 2 accounts");
});

test("yearly coverage handles a single month and empty selections", () => {
  expect(reportCoverage([{ date: "2026-06-05", account: "a" }])).toBe("June 2026 · 1 transaction · 1 account");
  expect(reportCoverage([])).toBe("No transactions in this selection.");
});

test("yearly coverage names both years when the data spans New Year", () => {
  expect(
    reportCoverage([
      { date: "2026-12-31", account: "a" },
      { date: "2027-01-01", account: "a" },
    ]),
  ).toBe("December 2026 – January 2027 · 2 transactions · 1 account");
});

test("report activity counts distinct places and only includes wedding activity in the supplied rows", () => {
  const rows = [
    { flow: "expense", category: "Groceries", amount: -42, brand: "Shop" },
    { flow: "expense", category: "Groceries", amount: -17, brand: "Shop" },
    { flow: "income", category: "Salary", amount: 1500, brand: "Employer" },
  ] as const;
  expect(reportActivity(rows)).toMatchObject({ payments: 2, places: 1, deposits: 1, hasWedding: false });
  expect(
    reportActivity([
      ...rows,
      { flow: "income", category: "Wedding gifts", amount: 230, brand: "Guest" },
      { flow: "expense", category: "Wedding", amount: -320, brand: "Hall" },
    ]),
  ).toEqual({ payments: 3, places: 2, deposits: 2, hasWedding: true, gifts: 230, cost: 320 });
});
