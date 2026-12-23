import { expect, test } from "bun:test";
import { parsePlanSave } from "./plans.ts";

const save = (changes: unknown, month: unknown = "2026-12") => parsePlanSave({ month, changes }, "2026-12");

test("a save of the current month keeps each change, a null amount clearing the plan", () => {
  expect(
    save([
      { category: "Groceries", cents: 45050 },
      { category: "Travel & hotels", cents: 0 },
      { category: "Wedding", cents: null },
    ]),
  ).toEqual({
    ok: true,
    month: "2026-12",
    changes: [
      { category: "Groceries", cents: 45050 },
      { category: "Travel & hotels", cents: 0 },
      { category: "Wedding", cents: null },
    ],
    items: [],
  });
});

const gift = { category: "Gifts & donations", id: "6f1c2a9e-0b3d-4c1e-9a2b-1d2e3f4a5b6c", name: "Gift for Mom", cents: 5000 };

test("a save can change named items alone, or items and categories together", () => {
  const removal = { category: "Gifts & donations", id: "a1b2c3d4-e5f6", removed: true } as const;
  expect(parsePlanSave({ month: "2026-12", items: [gift, { ...gift, id: "zero-item-1", cents: 0 }, removal] }, "2026-12")).toEqual({
    ok: true,
    month: "2026-12",
    changes: [],
    items: [gift, { ...gift, id: "zero-item-1", cents: 0 }, removal],
  });
  expect(save([{ category: "Gifts & donations", cents: 10000 }])).toMatchObject({ ok: true, items: [] });
  expect(
    parsePlanSave({ month: "2026-12", changes: [{ category: "Gifts & donations", cents: null }], items: [gift] }, "2026-12"),
  ).toMatchObject({
    ok: true,
    changes: [{ category: "Gifts & donations", cents: null }],
    items: [gift],
  });
});

test("items need a plain name, an id, whole cents, and one change each", () => {
  const bad = [
    [{ ...gift, name: "" }],
    [{ ...gift, name: " Gift" }],
    [{ ...gift, name: "Gift\tfor Mom" }],
    [{ ...gift, name: "x".repeat(81) }],
    [{ ...gift, id: "short" }],
    [{ ...gift, id: "has space in-it" }],
    [{ ...gift, cents: -1 }],
    [{ ...gift, cents: null }],
    [{ category: gift.category, id: gift.id, removed: false }],
    [gift, { category: gift.category, id: gift.id, removed: true }],
    Array.from({ length: 201 }, (_, i) => ({ ...gift, id: `item-${String(i).padStart(4, "0")}` })),
  ];
  for (const items of bad)
    expect(parsePlanSave({ month: "2026-12", items }, "2026-12")).toEqual({ ok: false, status: 400, error: "invalid change" });
  expect(parsePlanSave({ month: "2026-12", changes: [], items: [] }, "2026-12")).toMatchObject({ status: 400 });
  expect(parsePlanSave({ month: "2026-11", items: [gift] }, "2026-12")).toMatchObject({ status: 409 });
});

test("a save for a month that has ended is stale, after the request itself checks out", () => {
  expect(save([{ category: "Groceries", cents: 100 }], "2026-11")).toEqual({ ok: false, status: 409, error: "stale month" });
  expect(save([{ category: "Groceries", cents: 100 }], "2025-12")).toMatchObject({ status: 409 });
  expect(save([{ category: "Groceries", cents: -1 }], "2026-11")).toMatchObject({ status: 400 });
});

test("the months after the current one can be planned ahead, across the new year too", () => {
  for (const month of ["2027-01", "2027-06", "2030-12"])
    expect(save([{ category: "Groceries", cents: 100 }], month)).toEqual({
      ok: true,
      month,
      changes: [{ category: "Groceries", cents: 100 }],
      items: [],
    });
});

test("amounts must be whole, nonnegative cents and categories plain, distinct names", () => {
  const bad = [
    [],
    [{ category: "Groceries", cents: -1 }],
    [{ category: "Groceries", cents: 1.5 }],
    [{ category: "Groceries", cents: "100" }],
    [{ category: "Groceries", cents: Number.MAX_SAFE_INTEGER + 1 }],
    [{ category: "Groceries" }],
    [{ category: " Groceries", cents: 1 }],
    [{ category: "", cents: 1 }],
    [{ category: "Gro\nceries", cents: 1 }],
    [{ category: "x".repeat(101), cents: 1 }],
    [
      { category: "Groceries", cents: 1 },
      { category: "Groceries", cents: 2 },
    ],
    Array.from({ length: 101 }, (_, i) => ({ category: `C${i}`, cents: 1 })),
    "Groceries",
  ];
  for (const changes of bad) expect(save(changes)).toEqual({ ok: false, status: 400, error: "invalid change" });
  for (const month of ["2026-13", "2026-1", "december", null])
    expect(save([{ category: "Groceries", cents: 1 }], month)).toMatchObject({ status: 400 });
  expect(parsePlanSave(null, "2026-12")).toMatchObject({ status: 400 });
});
