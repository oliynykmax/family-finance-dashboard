import { PRIMARY_ID, SECONDARY_ID } from "./Identity.ts";
import { expect, test } from "bun:test";
import type { Transaction } from "./contracts.ts";
import {
  budgetLevel,
  centsText,
  changesOf,
  dailyAllowance,
  editorItems,
  type ItemDraft,
  itemChangesOf,
  monthPace,
  parseEuros,
  type PlanRow,
  planTable,
  shiftMonth,
  withItemChanges,
} from "./Planning.ts";
import { monthSpending } from "./Spending.ts";

test("typed euros become cents; an empty field is no plan and other text is not an amount", () => {
  expect(parseEuros("120")).toBe(12000);
  expect(parseEuros(" 120.5 ")).toBe(12050);
  expect(parseEuros("1 200,05 €")).toBe(120005);
  expect(parseEuros("0")).toBe(0);
  expect(parseEuros("")).toBeNull();
  expect(parseEuros("  ")).toBeNull();
  for (const text of ["-5", "1.234", "12e3", "abc", "1.2.3", "9007199254740992", "€", "1€20"]) expect(parseEuros(text)).toBeUndefined();
  for (const cents of [0, 5, 12000, 12050, 120005]) expect(parseEuros(centsText(cents))).toBe(cents);
  expect(centsText(undefined)).toBe("");
});

test("only categories whose typed amount differs from the saved plan are changes", () => {
  const saved = new Map([
    ["Groceries", 40000],
    ["Wedding", 0],
  ]);
  const drafts = new Map([
    ["Groceries", "400"],
    ["Wedding", ""],
    ["Transport", "0"],
    ["Clothing", ""],
    ["Electronics", "lots"],
  ]);
  expect(changesOf(saved, drafts)).toEqual({
    changes: [
      { category: "Wedding", cents: null },
      { category: "Transport", cents: 0 },
    ],
    invalid: ["Electronics"],
  });
});

const txn = (date: string, category: string, amount: number, flow = "expense", owner: Transaction["owner"] = PRIMARY_ID) =>
  ({ date, category, amount, flow, owner }) as unknown as Transaction;

test("actuals use Analytics spending: refunds net out, later days and other months and income are left out", () => {
  const txns = [
    txn("2026-12-01", "Groceries", -100),
    txn("2026-12-02", "Groceries", 20),
    txn("2026-12-02", "Pet care", -15.5, "expense", SECONDARY_ID),
    txn("2026-12-05", "Groceries", -999),
    txn("2026-11-30", "Groceries", -50),
    txn("2026-12-01", "Salary", 3000, "income"),
    txn("2026-12-02", "Clothing", -30, "expense", "joint"),
    txn("2026-12-02", "Clothing", 30),
  ];
  expect(monthSpending(txns, "all", "2026-12", "2026-12-03")).toEqual([
    { category: "Groceries", amount: 80 },
    { category: "Pet care", amount: 15.5 },
  ]);
});

test("the household total counts unplanned categories and tells zero apart from no plan", () => {
  const table = planTable(
    ["Groceries", "Transport", "Wedding"],
    new Map([
      ["Groceries", 10000],
      ["Wedding", 0],
    ]),
    [
      { category: "Groceries", amount: 120.5 },
      { category: "Transport", amount: 30 },
      { category: "Pet care", amount: 15.5 },
    ],
  );
  expect(table.rows).toMatchObject([
    { category: "Groceries", planned: 10000, actual: 12050, left: -2050 },
    { category: "Transport", planned: null, actual: 3000, left: null },
    { category: "Wedding", planned: 0, actual: 0, left: 0 },
    { category: "Pet care", planned: null, actual: 1550, left: null },
  ]);
  expect(table).toMatchObject({ planned: 10000, actual: 16600, left: -6600, unplanned: 4550 });
  expect(planTable(["Groceries"], new Map(), [{ category: "Groceries", amount: 5 }])).toMatchObject({
    planned: null,
    actual: 500,
    left: null,
  });
});

const item = (category: string, id: string, name: string, cents: number) => ({ category, id, name, cents });

test("a category without a set amount budgets the sum of its items, a zero item included, and counts once", () => {
  const table = planTable(
    ["Gifts & donations", "Groceries", "Travel"],
    new Map([
      ["Groceries", 40000],
      ["Travel", 10000],
    ]),
    [
      { category: "Gifts & donations", amount: 20 },
      { category: "Travel", amount: 30 },
    ],
    [
      item("Gifts & donations", "mom-gift-1", "Gift for Mom", 5000),
      item("Gifts & donations", "dad-gift-2", "Gift for Dad", 0),
      item("Travel", "train-3333", "Train", 4000),
      item("Travel", "hotel-4444", "Hotel", 8000),
    ],
  );
  expect(
    table.rows.map(({ category, set, planned, actual, left, unallocated }) => ({ category, set, planned, actual, left, unallocated })),
  ).toEqual([
    { category: "Gifts & donations", set: null, planned: 5000, actual: 2000, left: 3000, unallocated: null },
    { category: "Groceries", set: 40000, planned: 40000, actual: 0, left: 40000, unallocated: null },
    { category: "Travel", set: 10000, planned: 10000, actual: 3000, left: 7000, unallocated: -2000 },
  ]);
  expect(table).toMatchObject({ planned: 55000, actual: 5000, left: 50000, unplanned: 0 });
  const zero = planTable(["Gifts"], new Map(), [], [item("Gifts", "zero-item-1", "Card", 0)]);
  expect(zero).toMatchObject({ planned: 0, rows: [{ planned: 0, left: 0 }] });
});

test("item changes: new, edited and removed items are changes, untouched or blank new ones are not", () => {
  const saved = [
    item("Gifts", "mom-gift-1", "Gift for Mom", 5000),
    item("Gifts", "dad-gift-2", "Gift for Dad", 3000),
    item("Travel", "train-3333", "Train", 4000),
  ];
  const draft = (d: ItemDraft) => [d.id, d] as const;
  const drafts = new Map([
    draft({ category: "Gifts", id: "mom-gift-1", name: " Gift for Mom ", amount: "50" }),
    draft({ category: "Gifts", id: "dad-gift-2", name: "Gift for Dad", amount: "30", removed: true }),
    draft({ category: "Travel", id: "train-3333", name: "Train", amount: "45" }),
    draft({ category: "Gifts", id: "sis-gift-4", name: "Gift for Sis", amount: "0" }),
    draft({ category: "Gifts", id: "blank-5555", name: "", amount: "" }),
    draft({ category: "Gifts", id: "noname-666", name: "  ", amount: "20" }),
    draft({ category: "Gifts", id: "noamount-7", name: "Flowers", amount: "" }),
    draft({ category: "Gifts", id: "gone-new-8", name: "Never saved", amount: "5", removed: true }),
  ]);
  const { items, invalid } = itemChangesOf(saved, drafts);
  expect(items).toEqual([
    { category: "Gifts", id: "dad-gift-2", removed: true },
    item("Travel", "train-3333", "Train", 4500),
    item("Gifts", "sis-gift-4", "Gift for Sis", 0),
  ]);
  expect(invalid).toEqual(["noname-666", "noamount-7"]);
  expect(withItemChanges(saved, items)).toEqual([
    item("Gifts", "mom-gift-1", "Gift for Mom", 5000),
    item("Travel", "train-3333", "Train", 4500),
    item("Gifts", "sis-gift-4", "Gift for Sis", 0),
  ]);
  expect(editorItems(saved, drafts).map((d) => [d.id, d.name, d.amount])).toEqual([
    ["mom-gift-1", " Gift for Mom ", "50"],
    ["train-3333", "Train", "45"],
    ["sis-gift-4", "Gift for Sis", "0"],
    ["blank-5555", "", ""],
    ["noname-666", "  ", "20"],
    ["noamount-7", "Flowers", ""],
  ]);
});

test("months step across the new year both ways", () => {
  expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  expect(shiftMonth("2027-01", -1)).toBe("2026-12");
  expect(shiftMonth("2026-06", -1)).toBe("2026-05");
  expect(shiftMonth("2026-03", 25)).toBe("2028-04");
  expect(shiftMonth("2026-03", -27)).toBe("2023-12");
});

test("a category's level follows the share of its plan still left", () => {
  const row = (planned: number | null, actual: number): PlanRow => ({
    category: "Groceries",
    set: planned,
    items: [],
    planned,
    actual,
    left: planned === null ? null : planned - actual,
    unallocated: null,
  });
  expect(budgetLevel(row(null, 500))).toBeNull();
  expect(budgetLevel(row(0, 0))).toBe("plenty");
  expect(budgetLevel(row(0, 1))).toBe("over");
  expect(budgetLevel(row(10000, 0))).toBe("plenty");
  expect(budgetLevel(row(10000, 5000))).toBe("plenty");
  expect(budgetLevel(row(10000, 5001))).toBe("low");
  expect(budgetLevel(row(10000, 8000))).toBe("low");
  expect(budgetLevel(row(10000, 8001))).toBe("out");
  expect(budgetLevel(row(10000, 10000))).toBe("out");
  expect(budgetLevel(row(10000, 10001))).toBe("over");
});

test("the pace through a month is today's day over its days, only in the month it is", () => {
  expect(monthPace("Groceries", "2026-12", "2026-12-07")).toBeCloseTo(7 / 31);
  expect(monthPace("Groceries", "2028-02", "2028-02-29")).toBe(1);
  expect(monthPace("Groceries", "2027-02", "2027-02-14")).toBe(0.5);
  expect(monthPace("Groceries", "2026-11", "2026-12-07")).toBeNull();
});

test("only spending that runs through the month has a pace", () => {
  expect(monthPace("Restaurants & cafes", "2026-12", "2026-12-07")).toBeCloseTo(7 / 31);
  expect(monthPace("Rent & housing", "2026-12", "2026-12-07")).toBeNull();
  expect(monthPace("Transport", "2026-12", "2026-12-07")).toBeNull();
  expect(monthPace("Subscriptions & software", "2026-12", "2026-12-07")).toBeNull();
});

test("daily allowance includes today and rounds down to whole cents", () => {
  const row = { category: "Groceries", left: 31350 };
  expect(dailyAllowance(row, "2026-12", "2026-12-12")).toBe(1567);
  expect(dailyAllowance(row, "2026-12", "2026-12-31")).toBe(31350);
  expect(dailyAllowance({ ...row, left: 1 }, "2026-12", "2026-12-12")).toBe(0);
  expect(dailyAllowance(row, "2028-02", "2028-02-28")).toBe(15675);
  expect(dailyAllowance(row, "2028-02", "2027-12-31")).toBe(1081);
});

test("only everyday categories with money remaining show a daily allowance", () => {
  const daily = (category: string, left: number | null) => dailyAllowance({ category, left }, "2026-12", "2026-12-12");
  for (const category of ["Restaurants & cafes", "Alcohol & bars", "Shopping & household"]) expect(daily(category, 20000)).toBe(1000);
  for (const category of ["Rent & housing", "Transport", "Subscriptions & software"]) expect(daily(category, 20000)).toBeNull();
  for (const left of [null, 0, -100]) expect(daily("Groceries", left)).toBeNull();
  expect(dailyAllowance({ category: "Groceries", left: 5000 }, "2026-11", "2026-12-12")).toBeNull();
});
