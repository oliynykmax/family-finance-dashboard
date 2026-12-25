import { PRIMARY_ID, SECONDARY_ID, accountFor } from "./Identity.ts";
// The forecast's promises: what it does with bills that repeat, with history that has none, with a month that
// runs at its own pace, and that the same data always draws the same cone.
import { describe, expect, test } from "bun:test";
import type { DashboardData, Owner, Transaction } from "./contracts.ts";
import { forecastFor, forecastOf } from "./Forecast.ts";

const t = (date: string, amount: number, owner: Owner = PRIMARY_ID, brand = "Shop", category = "Other spending"): Transaction => ({
  id: `${date}|${amount}|${brand}|${category}`,
  date,
  account: "op",
  owner,
  amount,
  amount_orig: amount,
  currency: "EUR",
  counterparty: brand,
  merchant: "shop",
  flow: "expense",
  category,
  peer: "",
  confidence: "high",
  note: "",
  brand,
  domain: "",
  paid: "",
  loc: "",
  pending: "",
  time: "",
  scanned_at: "",
});

// Six months of history with everyday spending and two bills, then this November. What the banks have recorded
// of November decides where its forecast starts, so the tests say that too.
const months = ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
const history = () => {
  const xs: Transaction[] = [];
  for (const m of months.slice(0, 6)) {
    for (let d = 1; d <= 28; d += 2) xs.push(t(`${m}-${String(d).padStart(2, "0")}`, -20)); // €10 a day on average
    xs.push(t(`${m}-02`, -600, PRIMARY_ID, "Landlord")); // rent, steady day
    xs.push(t(`${m}-25`, -30, PRIMARY_ID, "Gym")); // a bill late in the month
  }
  return xs;
};

describe("forecastOf", () => {
  test("counts only the member's spending up to today", () => {
    const xs = [
      ...history(),
      t("2026-11-02", -600, PRIMARY_ID, "Landlord"),
      t("2026-11-04", -100, SECONDARY_ID),
      t("2026-11-05", -50, PRIMARY_ID),
      t("2026-12-01", -70, PRIMARY_ID),
    ];
    const f = forecastOf(xs, months, PRIMARY_ID, "2026-11-10");
    expect(f.soFar).toBe(650); // rent 600 + 50, never Member B's or December's
    expect(f.recordedDay).toBe(5);
  });

  test("with the month recorded through, the cone closes at the spending so far", () => {
    const xs = [...history(), t("2026-11-04", -25), t("2026-11-30", -25)];
    const f = forecastOf(xs, months, "all", "2026-11-30");
    expect(f.cone).toHaveLength(1);
    expect(f.cone[0].mid).toBe(f.soFar);
  });

  test("a bill already charged this month is never predicted twice", () => {
    const xs = [...history(), t("2026-11-02", -600, PRIMARY_ID, "Landlord"), t("2026-11-10", -20)]; // rent landed on the 2nd
    const f = forecastOf(xs, months, PRIMARY_ID, "2026-11-10");
    expect(f.scheduled.map((s) => s.brand)).not.toContain("Landlord");
    expect(f.scheduled.find((s) => s.brand === "Gym")).toEqual({ day: 25, brand: "Gym", amount: 30 });
  });

  test("a steady bill whose recorded days passed without it is not invented", () => {
    const xs = [...history(), t("2026-11-10", -20)]; // no rent anywhere in November's record
    const f = forecastOf(xs, months, PRIMARY_ID, "2026-11-10");
    expect(f.scheduled.map((s) => s.brand)).not.toContain("Landlord");
  });

  test("a wandering bill lands inside the remaining days", () => {
    const xs = [...history(), t("2026-11-03", -600, PRIMARY_ID, "Landlord")]; // late this month, as rent wanders
    const days = [3, 9, 15, 21, 6, 12];
    months.slice(0, 6).forEach((m, i) => xs.push(t(`${m}-${String(days[i]).padStart(2, "0")}`, -45, PRIMARY_ID, "Wanderer")));
    xs.push(t("2026-11-10", -20));
    const f = forecastOf(xs, months, PRIMARY_ID, "2026-11-10");
    expect(f.scheduled.find((s) => s.brand === "Wanderer")?.day).toBeNull();
    expect(f.cone.at(-1)!.lo).toBeGreaterThanOrEqual(f.soFar + 45); // every simulated month pays it
  });

  test("the cone widens over the days left, and every day's range holds its median", () => {
    const xs = [...history(), t("2026-11-10", -80)];
    const f = forecastOf(xs, months, "all", "2026-11-10");
    expect(f.cone[0].day).toBe(10);
    expect(f.cone.at(-1)!.day).toBe(30);
    for (const p of f.cone) expect(p.lo).toBeLessThanOrEqual(p.mid);
    for (const p of f.cone) expect(p.mid).toBeLessThanOrEqual(p.hi);
    const widths = f.cone.map((p) => p.hi - p.lo);
    expect(widths.at(-1)!).toBeGreaterThan(widths[1]);
  });

  test("the same data draws the same cone", () => {
    const xs = [...history(), t("2026-11-10", -80)];
    const a = forecastOf(xs, months, "all", "2026-11-10"),
      b = forecastOf(xs, months, "all", "2026-11-10");
    expect(a.cone).toEqual(b.cone);
  });

  test("a month at its own pace forecasts to that pace", () => {
    const busy = [...history(), ...Array.from({ length: 5 }, (_, i) => t(`2026-11-${String(i * 2 + 1).padStart(2, "0")}`, -200))];
    const quiet = [...history(), ...Array.from({ length: 5 }, (_, i) => t(`2026-11-${String(i * 2 + 1).padStart(2, "0")}`, -2))];
    const a = forecastOf(busy, months, PRIMARY_ID, "2026-11-10"),
      b = forecastOf(quiet, months, PRIMARY_ID, "2026-11-10");
    expect(a.pace).toBeGreaterThan(1);
    expect(b.pace).toBeLessThan(1);
    expect(a.cone.at(-1)!.mid).toBeGreaterThan(b.cone.at(-1)!.mid);
  });

  test("the wedding is never predicted", () => {
    const xs = [
      ...history(),
      ...Array.from({ length: 20 }, (_, i) => t(`2026-08-${String(i + 1).padStart(2, "0")}`, -800, PRIMARY_ID, "Venue", "Wedding")),
    ];
    const f = forecastOf(xs, months, PRIMARY_ID, "2026-11-10");
    expect(f.cone.at(-1)!.mid).toBeLessThan(4000); // and it is not predicted to happen again
  });

  test("with no history, this month's own days teach the rates", () => {
    const xs = [
      ...Array.from({ length: 4 }, (_, i) => t(`2026-11-${String(i * 2 + 1).padStart(2, "0")}`, -50)),
      t("2026-11-02", -100, PRIMARY_ID, "Landlord"),
    ];
    const f = forecastOf(xs, ["2026-11"], PRIMARY_ID, "2026-11-08");
    expect(f.recordedDay).toBe(7);
    expect(f.cone.at(-1)!.mid).toBeGreaterThan(f.soFar); // the rest of the month is still expected to cost
    expect(f.scheduled).toEqual([]); // one charge does not make a bill
  });

  test("the first day of a fresh month still forecasts one", () => {
    const f = forecastOf(history(), months, "all", "2026-11-01");
    expect(f.soFar).toBe(0);
    expect(f.cone).toHaveLength(31); // the anchor at nothing, then every day of the month
    expect(f.cone.at(-1)!.mid).toBeGreaterThan(600); // rent plus the everyday spending of a month
  });

  test("an ended bill is not scheduled", () => {
    const xs = [...history()];
    for (const m of ["2026-01", "2026-02", "2026-03", "2026-04"]) xs.push(t(`${m}-15`, -45, PRIMARY_ID, "OldGym"));
    const f = forecastOf(xs, [...months, "2026-01", "2026-02", "2026-03", "2026-04"].sort(), PRIMARY_ID, "2026-11-10");
    expect(f.scheduled.map((s) => s.brand)).not.toContain("OldGym");
  });
});

const rentMonths = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
const rentHistory = rentMonths.slice(0, -1).map((m) => t(m + "-25", -600, PRIMARY_ID, "Rent"));

test("an early rent payment settles this month's bill", () => {
  const f = forecastOf([...rentHistory, t("2026-11-10", -600, PRIMARY_ID, "Rent")], rentMonths, PRIMARY_ID, "2026-11-10");
  expect(f.scheduled).toEqual([]);
  expect(f.cone.at(-1)?.hi).toBe(600);
});

test("an excluded current bill does not get forecast as a second charge", () => {
  const charge = { ...t("2026-11-10", -600, PRIMARY_ID, "Rent"), excludedFromAnalytics: true as const };
  const f = forecastOf([...rentHistory, charge], rentMonths, PRIMARY_ID, "2026-11-10");
  expect(f.soFar).toBe(0);
  expect(f.recordedDay).toBe(10);
  expect(f.scheduled).toEqual([]);
  expect(f.cone.at(-1)?.hi).toBe(0);
});

test("new activity on one account leaves the other account's outstanding rent in the forecast", () => {
  const xs = [...rentHistory, t("2026-11-10", -12), t("2026-11-30", -8, SECONDARY_ID)];
  for (const [member, total] of [
    [PRIMARY_ID, 612],
    ["all", 620],
  ] as const) {
    const f = forecastOf(xs, rentMonths, member, "2026-11-30");
    expect(f.recordedDay).toBe(10);
    expect(f.cone.at(-1)?.mid).toBe(total);
  }
});

test("a shop that became a frequent stop stays in everyday spending", () => {
  const xs = rentMonths
    .slice(0, -1)
    .flatMap((m, i) => (i < 2 ? [15] : [1, 5, 10, 15, 20, 25]).map((d) => t(m + "-" + String(d).padStart(2, "0"), -50)));
  const f = forecastOf(xs, rentMonths, PRIMARY_ID, "2026-11-01");
  expect(f.scheduled).toEqual([]);
  expect(f.cone.at(-1)!.mid).toBeGreaterThan(0);
});

test("a successful feed refresh covers quiet days for that account", () => {
  const f = forecastOf(rentHistory, rentMonths, PRIMARY_ID, "2026-11-30", new Map([["op", "2026-11-30"]]));
  expect(f.recordedDay).toBe(30);
  expect(f.cone.at(-1)?.mid).toBe(0);
});

test("a separate deposit and a change of bank preserve the monthly rent", () => {
  const rows = [
    t("2026-08-05", -50),
    t("2026-08-31", -283),
    t("2026-09-30", -283),
    { ...t("2026-10-31", -283), account: accountFor("revolut", PRIMARY_ID) },
  ];
  const forecast = (xs: Transaction[]) => forecastOf(xs, rentMonths, PRIMARY_ID, "2026-11-29");
  expect(forecast(rows).scheduled).toEqual([{ brand: "Shop", amount: 283, day: 30 }]);
  expect(forecast([...rows, t("2026-11-12", -283)]).scheduled).toEqual([]);
});

test("a stale account leaves other accounts' recorded spending visible", () => {
  const rows = [...rentHistory, { ...t("2026-11-12", -42), account: accountFor("revolut", PRIMARY_ID) }];
  const f = forecastOf(rows, rentMonths, "all", "2026-11-29");
  expect(f.recordedDay).toBe(0);
  expect(f.actual).toHaveLength(12);
  expect(f.actual.at(-1)).toBe(42);
  expect(f.cone.at(-1)?.lo).toBe(642);
});

test("a one-off on a new card counts in full and does not multiply the rest of the month", () => {
  const withPurchase = (amount: number) =>
    forecastOf(
      [...history(), { ...t("2026-11-01", -amount, PRIMARY_ID, "Appliance"), account: "new-card" }],
      months,
      "all",
      "2026-11-01",
      new Map([["op", "2026-11-01"]]),
    );
  const small = withPurchase(500),
    large = withPurchase(5000);
  expect(large.soFar).toBe(5000);
  for (const q of ["lo", "mid", "hi"] as const) expect(large.cone.at(-1)![q] - small.cone.at(-1)![q]).toBeCloseTo(4500, 6);
});

test("quiet covered days slow the forecast and future rows cannot change its range", () => {
  const cutoff = "2026-11-14";
  const coverage = new Map([["op", cutoff]]);
  const f = forecastOf(history(), months, PRIMARY_ID, cutoff, coverage);
  expect(f.pace).toBeLessThan(1);
  const future = [t("2026-11-15", -20000), { ...t("2026-10-31", -8000), paid: "2026-11-15" }];
  expect(forecastOf([...history(), ...future], months, PRIMARY_ID, cutoff, coverage).cone).toEqual(f.cone);
});

test("one late first payment cannot establish a monthly pace", () => {
  const rows = [t("2026-11-22", -400)];
  expect(forecastOf(rows, ["2026-11"], PRIMARY_ID, "2026-11-22").estimable).toBe(false);
  expect(forecastOf(rows, ["2026-11"], PRIMARY_ID, "2026-11-28", new Map([["op", "2026-11-28"]])).estimable).toBe(true);
});

test("a bill can still land after its usual date within its observed payment window", () => {
  const xs = [2, 3, 4, 5].map((day, i) => t(rentMonths[i] + "-0" + day, -600, PRIMARY_ID, "Rent"));
  const f = forecastOf(xs, rentMonths, PRIMARY_ID, "2026-11-04", new Map([["op", "2026-11-04"]]));
  expect(f.scheduled).toEqual([{ brand: "Rent", day: 5, amount: 600 }]);
  expect(f.cone.at(-1)!.lo).toBe(600);
});

test("last month compares actual spending by calendar day across the year boundary", () => {
  const rows = [
    t("2026-12-02", -90, PRIMARY_ID, "Venue", "Wedding"),
    t("2026-12-02", -10, SECONDARY_ID),
    t("2026-12-04", 20),
    { ...t("2026-12-05", -500), flow: "transfer" as const },
    t("2026-12-31", -4),
    t("2027-01-01", -40),
  ];
  const f = forecastOf(rows, ["2026-12", "2027-01"], PRIMARY_ID, "2027-01-01");
  expect(f.previousMonth).toBe("2026-12");
  expect(f.previousActual.slice(0, 5)).toEqual([0, 90, 90, 70, 70]);
  expect(f.previousActual).toHaveLength(31);
  expect(f.previousActual.at(-1)).toBe(74);
  expect(forecastOf(rows, ["2026-12", "2027-01"], "all", "2027-01-01").previousActual.at(-1)).toBe(84);
});

test("comparison uses the immediately preceding month's real length", () => {
  const rows = [t("2028-01-31", -11), t("2028-02-29", -29)];
  const months = ["2028-01", "2028-02", "2028-03"];
  expect(forecastOf(rows, months, "all", "2028-02-02").previousActual).toHaveLength(31);
  const march = forecastOf(rows, months, "all", "2028-03-01");
  expect(march.previousActual).toHaveLength(29);
  expect(march.previousActual.at(-1)).toBe(29);
  expect(forecastOf(rows, months, "all", "2028-04-01").previousActual).toEqual([]);
});

test("forecast reuse follows the ledger, member and effective feed day, not the dashboard wrapper", () => {
  const model: DashboardData["model"] = {
    generated: "2026-11-18",
    txns: [...history(), t("2026-11-08", -30)],
    spending: [],
    income: [],
    deleted: [],
    gaps: [],
    accounts: {},
    subscriptions: [],
    problems: [],
    points: {},
  };
  const input = (okAt: string): DashboardData => ({
    model,
    feeds: [{ feed: "op", okAt, checkedAt: okAt, error: null }],
    logos: {},
    checkedAt: null,
  });
  const first = forecastFor(input("2026-11-16T17:00:00Z"), "all");
  expect(forecastFor(input("2026-11-16T21:59:59Z"), "all")).toBe(first);
  expect(forecastFor(input("2026-11-16T21:59:59Z"), PRIMARY_ID)).not.toBe(first);
  // Coverage can advance without the ledger changing (a quiet day at the bank).
  const tomorrow = input("2026-11-16T22:00:00Z");
  const second = forecastFor(tomorrow, "all");
  expect(second.recordedDay).toBe(first.recordedDay + 1);
  expect(forecastFor({ ...tomorrow, model: { ...model, generated: "2026-11-19" } }, "all").todayDay).toBe(19);
});
