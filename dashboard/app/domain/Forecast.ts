import { analyticsTransactions } from "./Analytics.ts";
import { reporting } from "../../core/reporting.ts";
// Forecast remaining household spending from calendar-aligned blocks of past daily totals, after accounting for monthly bills.
import { counts, type Member } from "./Member.ts";
import type { DashboardData, Model, Transaction } from "./contracts.ts";

// A day of the forecast: the likely range (10th–90th percentile) and the median of the simulated months.
export interface ForecastPoint {
  readonly day: number;
  readonly lo: number;
  readonly mid: number;
  readonly hi: number;
}

// A charge that repeats every month and is still to come: on `day`, or on a day nobody can know (null).
export interface ScheduledCharge {
  readonly day: number | null;
  readonly brand: string;
  readonly amount: number;
}

export interface Forecast {
  readonly month: string;
  readonly days: number;
  // Day of the month today, and the last day the bank feeds have covered (they can lag behind today).
  readonly todayDay: number;
  readonly recordedDay: number;
  // Recorded spending through the latest selected account update, including partially covered days.
  readonly actual: ReadonlyArray<number>;
  readonly soFar: number;
  // The cone from recordedDay to the month's end, anchored at the last fully covered total.
  readonly cone: ReadonlyArray<ForecastPoint>;
  readonly scheduled: ReadonlyArray<ScheduledCharge>;
  // Actual cumulative net spending for each calendar day of the preceding month.
  readonly previousMonth: string;
  readonly previousActual: ReadonlyArray<number>;
  // How far this month's own pace has tilted the simulation: 1 is exactly the usual pace.
  readonly pace: number;
  readonly paths: number;
  readonly estimable: boolean;
}

const dayNum = (s: string) => +s.slice(8, 10);
const monthOf = (s: string) => s.slice(0, 7);
const daysInMonth = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
const median = (xs: ReadonlyArray<number>) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
// Most of the values near their median: what "a similar amount each time" and "a steady day" mean.
const mostlyNear = (xs: ReadonlyArray<number>, within: number) => {
  const mid = median(xs);
  return xs.filter((x) => Math.abs(x - mid) <= within).length >= 0.7 * xs.length;
};

// A stable pseudo-random stream: the same data draws the same cone on every redraw.
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

const PATHS = 2000;
const HALF_LIFE = 3; // months
const BLOCK_DAYS = 7;

const keyOf = (t: Transaction) => `${t.brand}\u0000${t.owner}`;
const similarAmount = (amount: number, bill: number) => Math.abs(amount - bill) <= 0.4 * bill;

interface Bill {
  // The day of the month it charges, when that is steady; null when it wanders.
  readonly day: number | null;
  readonly amount: number;
  readonly latestDay: number;
  readonly lastMonth: string;
  readonly account: string;
}

// Charges that repeat every month: one per month (same-day charges merged), in most of the months they span,
// for a similar amount each time (a stray like the deposit with the first rent cannot break it).
function recurringCharges(xs: ReadonlyArray<Transaction>, months: ReadonlyArray<string>) {
  const order = new Map(months.map((m) => [m, monthIndex(m)]));
  const byKey = new Map<string, Map<string, Array<{ day: number; amount: number; account: string }>>>();
  for (const t of xs) {
    const key = keyOf(t);
    const byMonth = byKey.get(key) ?? byKey.set(key, new Map()).get(key)!;
    const days = byMonth.get(monthOf(t.date)) ?? [];
    const same = days.find((d) => d.day === dayNum(t.date));
    if (same) same.amount += -t.amount;
    else days.push({ day: dayNum(t.date), amount: -t.amount, account: t.account });
    byMonth.set(monthOf(t.date), days);
  }
  const matched = new Set<Transaction>();
  const found = new Map<string, Bill>();
  for (const [key, byMonth] of byKey) {
    // A bill charges once a month; a place that comes several times a month is everyday spending, not a bill.
    const singles = [...byMonth.values()].filter((days) => days.length === 1);
    if (singles.length < 2) continue;
    const candidate = median(singles.map(([charge]) => charge.amount));
    const bills = [...byMonth]
      .flatMap(([month, days]) => {
        const similar = days.filter((d) => similarAmount(d.amount, candidate));
        return similar.length === 1 ? [{ month, ...similar[0] }] : [];
      })
      .sort((a, b) => a.month.localeCompare(b.month));
    const indices = [...byMonth.keys()].map((m) => order.get(m) ?? monthIndex(m));
    if (bills.length < 3 || bills.length < 0.7 * (Math.max(...indices) - Math.min(...indices) + 1)) continue;
    const amount = median(bills.map((b) => b.amount));
    const steady = mostlyNear(
      bills.map((b) => b.day),
      5,
    );
    found.set(key, {
      day: steady ? Math.round(median(bills.map((b) => b.day))) : null,
      amount,
      latestDay: Math.max(...bills.map((b) => b.day)),
      lastMonth: bills.at(-1)!.month,
      account: bills.at(-1)!.account,
    });
  }
  for (const t of xs) {
    const key = keyOf(t);
    const bill = found.get(key);
    const days = byKey.get(key)?.get(monthOf(t.date));
    if (!bill || !days) continue;
    const hits = days.filter((d) => similarAmount(d.amount, bill.amount));
    if (hits.length === 1 && hits[0].day === dayNum(t.date)) matched.add(t);
  }
  return { found, matched };
}

function matchBills(rows: Transaction[], months: ReadonlyArray<string>, month: string, observedRows: Transaction[]) {
  const history = rows.filter((t) => t.date < month && t.flow === "expense");
  // An excluded actual charge still settles a known bill; never predict it again this month.
  const thisMonth = observedRows.filter((t) => t.date.startsWith(month) && t.flow === "expense");
  const { found: recurring, matched } = recurringCharges(
    history.filter((t) => t.category !== "Wedding"),
    months,
  );
  const chargedThisMonth = new Set<string>();
  const byDate = new Map<string, Transaction[]>();
  for (const t of thisMonth) {
    if (!recurring.has(keyOf(t)) || t.category === "Wedding") continue;
    const key = keyOf(t) + t.date;
    const group = byDate.get(key) ?? [];
    group.push(t);
    byDate.set(key, group);
  }
  for (const group of byDate.values()) {
    const key = keyOf(group[0]);
    if (chargedThisMonth.has(key)) continue;
    const bill = recurring.get(key)!;
    const amount = bill.amount;
    const matches = (value: number) =>
      similarAmount(value, amount) ||
      ((bill.day === null || Math.abs(dayNum(group[0].date) - bill.day) <= 5) && Math.abs(value - amount) <= 0.5 * amount);
    const single = group.find((t) => matches(-t.amount));
    const payments = single ? [single] : group;
    if (!matches(-payments.reduce((sum, t) => sum + t.amount, 0))) continue;
    chargedThisMonth.add(key);
    for (const t of payments) matched.add(t);
  }
  return { recurring, matched, chargedThisMonth };
}

const accountOf = (t: Transaction) => t.owner + "|" + t.account;
const monthIndex = (month: string) => +month.slice(0, 4) * 12 + +month.slice(5, 7) - 1;
const monthAt = (index: number) => new Date(Date.UTC(Math.floor(index / 12), index % 12, 1)).toISOString().slice(0, 7);

interface HistoricalMonth {
  length: number;
  weekday: number;
  weight: number;
  all: Float64Array;
  accounts: Map<string, Float64Array>;
}

function dailyHistory(history: Transaction[], current: number, everyday: (t: Transaction) => boolean) {
  const first = history.reduce((earliest, t) => Math.min(earliest, monthIndex(t.date)), current);
  const donors: HistoricalMonth[] = Array.from({ length: current - first }, (_, i) => {
    const m = monthAt(first + i);
    const length = daysInMonth(m);
    return {
      length,
      weekday: new Date(m + "-01T00:00:00Z").getUTCDay(),
      weight: 2 ** (-(current - first - 1 - i) / HALF_LIFE),
      all: new Float64Array(length),
      accounts: new Map<string, Float64Array>(),
    };
  });
  const firstMonth = new Map<string, number>();
  for (const t of history) {
    const i = monthIndex(t.date) - first;
    const donor = donors[i];
    const key = accountOf(t);
    firstMonth.set(key, Math.min(firstMonth.get(key) ?? i, i));
    if (!everyday(t)) continue;
    const d = dayNum(t.date) - 1;
    let daily = donor.accounts.get(key);
    if (!daily) {
      daily = new Float64Array(donor.length);
      donor.accounts.set(key, daily);
    }
    daily[d] -= t.amount;
    donor.all[d] -= t.amount;
  }

  return { donors, firstMonth };
}

function prepareWeeks(donors: HistoricalMonth[], covered: Map<string, number>, ordinaryDay: Float64Array, lastObserved: number) {
  const days = ordinaryDay.length - 1;
  // Only compare spending from accounts that had reported by that day. Cap the influence
  // of exceptional days on pace, but keep their full amounts in actuals and historical weeks.
  const positiveDays = donors.flatMap((donor) => [...donor.all].filter((v) => v > 0)).sort((a, b) => a - b);
  const cap = 1.5 * (positiveDays[Math.floor(0.8 * (positiveDays.length - 1))] ?? 0);
  const clip = (value: number) => Math.min(cap, Math.max(0, value));
  const totalWeight = donors.reduce((sum, donor) => sum + donor.weight, 0);
  let expected = 0,
    observed = 0;
  // Each target day may have a different subset of accounts still awaiting bank data.
  const pooled = donors.map((donor) =>
    Array.from({ length: days + 1 }, (_, day) => {
      if (day > lastObserved) return donor.all;
      if (day === 0) return new Float64Array(donor.length);
      const gap = new Float64Array(donor.length);
      const known = new Float64Array(donor.length);
      for (const [key, daily] of donor.accounts) {
        const through = covered.get(key);
        if (through === undefined) continue;
        const into = day > through ? gap : known;
        for (let j = 0; j < daily.length; j++) into[j] += daily[j];
      }
      expected += ((known.reduce((sum, v) => sum + clip(v), 0) / donor.length) * donor.weight) / totalWeight;
      return gap;
    }),
  );
  for (let d = 1; d <= lastObserved; d++) observed += clip(ordinaryDay[d]);
  const pace = expected > 0 ? Math.max(0.5, Math.min(1.5, 1 + ((observed / expected - 1) * lastObserved) / (lastObserved + 28))) : 1;

  return { pooled, pace, totalWeight };
}

interface Simulation {
  totals: Float64Array[];
  weekday: number;
  pace: number;
  rand: () => number;
}

function sampleHouseholdWeeks(
  { totals, weekday, pace, rand }: Simulation,
  donors: HistoricalMonth[],
  pooled: Float64Array[][],
  totalWeight: number,
  recordedDay: number,
) {
  const days = totals.length - 1;
  // Each path keeps its donor month's spending level. Sample consecutive days to retain bursts.
  // Align half the blocks to calendar dates and the others to weekdays.
  for (let p = 0; p < PATHS / 2; p++) {
    let pick = rand() * totalWeight,
      i = 0;
    while (i < donors.length - 1 && pick >= donors[i].weight) {
      pick -= donors[i].weight;
      i++;
    }
    const donor = donors[i];
    for (let start = recordedDay + 1; start <= days; start += BLOCK_DAYS) {
      const offset = (weekday + start - 1 - donor.weekday + 7) % 7;
      const source =
        rand() < 0.5
          ? Math.round(((start - 1) * (donor.length - 1)) / (days - 1))
          : offset + 7 * Math.floor(rand() * Math.ceil((donor.length - offset) / 7));
      for (let j = 0; j < BLOCK_DAYS && start + j <= days; j++) {
        const day = start + j;
        totals[day][p] += pooled[i][day][(source + j) % donor.length] * pace;
      }
    }
  }
}

function sampleAccountDays(
  { totals, weekday, pace, rand }: Simulation,
  donors: HistoricalMonth[],
  firstMonth: Map<string, number>,
  covered: Map<string, number>,
) {
  const days = totals.length - 1;
  // Sample a weekday from each bank's own past. Independent accounts can contribute even
  // when they have only recently become visible. Include quiet days since the account opened.
  for (const [key, after] of covered) {
    const first = firstMonth.get(key);
    if (first === undefined || after === days) continue;
    const weekdays = Array.from({ length: 7 }, () => ({ amounts: [] as number[], weights: [] as number[], sum: 0 }));
    for (const donor of donors.slice(first)) {
      const daily = donor.accounts.get(key);
      for (let j = 0; j < donor.length; j++) {
        const pool = weekdays[(donor.weekday + j) % 7];
        pool.amounts.push(daily?.[j] ?? 0);
        pool.sum += donor.weight;
        pool.weights.push(pool.sum);
      }
    }
    for (let day = after + 1; day <= days; day++) {
      const pool = weekdays[(weekday + day - 1) % 7];
      for (let p = PATHS / 2; p < PATHS; p++) {
        const at = rand() * pool.sum;
        let lo = 0,
          hi = pool.amounts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (pool.weights[mid] <= at) lo = mid + 1;
          else hi = mid;
        }
        totals[day][p] += pool.amounts[lo] * pace;
      }
    }
  }
}

function cumulative(daily: Float64Array, through: number) {
  let total = 0;
  return Array.from({ length: through }, (_, i) => (total += daily[i + 1]));
}

// A closed month's recorded curve uses the ledger as it stands today, including later rebookings.
function recordedMonth(rows: ReadonlyArray<Transaction>, month: string) {
  const daily = new Float64Array(daysInMonth(month) + 1);
  let seen = false;
  for (const t of rows) {
    if (!t.date.startsWith(month)) continue;
    seen = true;
    if (t.flow === "expense") daily[dayNum(t.date)] -= t.amount;
  }
  return cumulative(daily, seen ? daily.length - 1 : 0);
}

export function forecastOf(
  txns: ReadonlyArray<Transaction>,
  months: ReadonlyArray<string>,
  member: Member,
  today: string,
  coverage: ReadonlyMap<string, string> = new Map(),
): Forecast {
  const month = monthOf(today);
  const days = daysInMonth(month);
  const todayDay = dayNum(today);
  const current = monthIndex(month);
  const previous = monthAt(current - 1);
  const ledgerRows = txns.filter((t) => counts(member, t.owner) && t.date <= today && (!t.paid || t.paid <= today));
  const rows = analyticsTransactions(ledgerRows);
  const history = rows.filter((t) => t.date < month && t.flow === "expense");
  const thisMonth = rows.filter((t) => t.date >= month);
  const { recurring, matched, chargedThisMonth } = matchBills(rows, months, month, ledgerRows);
  const everyday = (t: Transaction) => t.category !== "Wedding" && !matched.has(t);

  // A quiet but refreshed account is covered. A lagging account still has unobserved days alongside
  // another bank's recorded payments. Dormant statement accounts only contribute to historical totals.
  const covered = new Map<string, number>();
  for (const t of ledgerRows) {
    const through = coverage.get(t.account) ?? "";
    if (through < previous && t.date < previous) continue;
    const latest = through > t.date ? through : t.date;
    const day = latest < month ? 0 : latest > today ? todayDay : dayNum(latest);
    covered.set(accountOf(t), Math.max(covered.get(accountOf(t)) ?? 0, day));
  }
  const recordedDay = covered.size ? Math.min(...covered.values()) : 0;
  const lastObserved = Math.max(0, ...covered.values());
  const actualDay = new Float64Array(days + 1);
  const ordinaryDay = new Float64Array(days + 1);
  for (const t of thisMonth) {
    if (t.flow !== "expense") continue;
    const day = dayNum(t.date);
    actualDay[day] -= t.amount;
    if (everyday(t)) ordinaryDay[day] -= t.amount;
  }
  const actual = cumulative(actualDay, lastObserved);
  const previousActual = recordedMonth(rows, previous);
  const soFar = actual.at(-1) ?? 0;

  const scheduled: ScheduledCharge[] = [];
  const fixed = new Float64Array(days + 1);
  const floating: Array<{ after: number; amount: number }> = [];
  for (const [key, bill] of recurring) {
    const [brand, owner] = key.split("\u0000");
    const after = covered.get(owner + "|" + bill.account);
    if (after === undefined || after === days || bill.lastMonth !== previous || chargedThisMonth.has(key)) continue;
    // Allow bills with variable dates to be a few days later than their median.
    if (bill.day !== null && after >= Math.min(days, bill.latestDay)) continue;
    const day = bill.day === null ? null : Math.max(after + 1, Math.min(days, bill.day));
    scheduled.push({ day, brand, amount: bill.amount });
    if (day === null) floating.push({ after, amount: bill.amount });
    else fixed[day] += bill.amount;
  }

  const { donors, firstMonth } = dailyHistory(history, current, everyday);
  const { pooled, totalWeight, pace } = prepareWeeks(donors, covered, ordinaryDay, lastObserved);
  const totals = Array.from({ length: days + 1 }, () => new Float64Array(PATHS));
  const weekday = new Date(month + "-01T00:00:00Z").getUTCDay();
  const rand = mulberry32(hash(month + "|" + member));
  const simulation = { totals, weekday, pace, rand };
  const firstDay = thisMonth.reduce((min, t) => Math.min(min, dayNum(t.date)), days + 1);
  const prefix = lastObserved - firstDay + 1;
  const estimable = covered.size > 0 && (donors.length > 0 || (prefix >= BLOCK_DAYS && thisMonth.some((t) => t.flow === "expense")));
  // Equal mixture of household-week paths and account-weekday paths.
  if (donors.length && covered.size) {
    sampleHouseholdWeeks(simulation, donors, pooled, totalWeight, recordedDay);
    sampleAccountDays(simulation, donors, firstMonth, covered);
  } else if (estimable) {
    // Bootstrap the observed prefix, starting with the first evidence of account activity.
    for (let p = 0; p < PATHS; p++) {
      for (let start = lastObserved + 1; start <= days; start += BLOCK_DAYS) {
        const source = Math.floor(rand() * prefix);
        for (let j = 0; j < BLOCK_DAYS && start + j <= days; j++) totals[start + j][p] += ordinaryDay[firstDay + ((source + j) % prefix)];
      }
    }
  }
  for (let p = 0; p < PATHS; p++) {
    for (const bill of floating) totals[bill.after + 1 + Math.floor(rand() * (days - bill.after))][p] += bill.amount;
    let cum = actual[recordedDay - 1] ?? 0;
    totals[recordedDay][p] = cum;
    for (let d = recordedDay + 1; d <= days; d++) {
      cum += actualDay[d] + fixed[d] + totals[d][p];
      totals[d][p] = cum;
    }
  }
  const cone = totals.slice(recordedDay).map((row, i) => {
    row.sort();
    return {
      day: recordedDay + i,
      lo: row[Math.floor(0.1 * (PATHS - 1))],
      mid: row[Math.floor(0.5 * (PATHS - 1))],
      hi: row[Math.floor(0.9 * (PATHS - 1))],
    };
  });
  return {
    month,
    days,
    todayDay,
    recordedDay,
    actual,
    soFar,
    cone,
    scheduled,
    previousMonth: previous,
    previousActual,
    pace,
    paths: PATHS,
    estimable,
  };
}

const helsinkiDay = new Intl.DateTimeFormat("sv-SE", { timeZone: reporting.timeZone });
type ForecastCache = { coverage: Map<string, string>; byMember: Map<Member, Forecast> };
const kept = new WeakMap<Model, ForecastCache>();
const byView = new WeakMap<DashboardData, ForecastCache>();
export function forecastFor(data: DashboardData, member: Member): Forecast {
  const { model } = data;
  let entry = byView.get(data);
  if (!entry) {
    const coverage = new Map<string, string>();
    for (const feed of data.feeds) {
      if (feed.okAt) {
        const observed = new Date(feed.okAt);
        if (Number.isFinite(observed.getTime())) coverage.set(feed.feed, helsinkiDay.format(observed));
      }
    }
    entry = kept.get(model);
    // Android reads feed status on every forecast request, even when it reuses its canonical ledger.
    if (!entry || entry.coverage.size !== coverage.size || [...entry.coverage].some(([feed, day]) => coverage.get(feed) !== day)) {
      entry = { coverage, byMember: new Map<Member, Forecast>() };
      kept.set(model, entry);
    }
    byView.set(data, entry);
  }
  const cached = entry.byMember.get(member);
  if (cached) return cached;
  const { txns, generated } = model;
  const months = [...new Set(txns.map((t) => monthOf(t.date)))].sort();
  const forecast = forecastOf(txns, months, member, generated, entry.coverage);
  entry.byMember.set(member, forecast);
  return forecast;
}

type SpendingChart = Pick<
  Forecast,
  "month" | "days" | "todayDay" | "recordedDay" | "actual" | "cone" | "scheduled" | "previousMonth" | "previousActual"
>;

export function spendingChartFor(data: DashboardData, member: Member, month: string): SpendingChart {
  if (month === monthOf(data.model.generated)) {
    const forecast = forecastFor(data, member);
    return forecast.estimable ? forecast : { ...forecast, cone: [] };
  }
  const rows = analyticsTransactions(data.model.txns).filter((t) => counts(member, t.owner));
  const previousMonth = monthAt(monthIndex(month) - 1);
  const days = daysInMonth(month);
  return {
    month,
    days,
    todayDay: days,
    recordedDay: days,
    actual: recordedMonth(rows, month),
    cone: [],
    scheduled: [],
    previousMonth,
    previousActual: recordedMonth(rows, previousMonth),
  };
}
