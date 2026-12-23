import { PRIMARY_ID, SECONDARY_ID } from "../app/domain/Identity.ts";
// bun scripts/backtest-forecast.ts [categorized JSON] from dashboard/. Defaults to pipeline.export's parity file.
// Use complete calendar months after a three-month warm-up. Omit the latest month, which may be partial.
// Replay transaction dates with today's categories. Historical feed snapshots aren't available, so assume
// every bank seen by each cutoff had refreshed through that day. Cash has no bank refresh.
import type { Transaction } from "../app/domain/contracts.ts";
import { forecastOf } from "../app/domain/Forecast.ts";
import { counts } from "../app/domain/Member.ts";

const file = process.argv[2] ?? new URL("../../build/parity.json", import.meta.url);
const data = (await Bun.file(file).json()) as Record<string, Transaction> | Transaction[];
const rows = Object.values(data);
const months = [...new Set(rows.map((t) => t.date.slice(0, 7)))].sort();
const targets = months.slice(3, -1);
if (!targets.length) throw new Error("Need three warm-up months, a completed target month and a later month.");
const median = (xs: number[]) => {
  xs.sort((a, b) => a - b);
  return (xs[(xs.length - 1) >> 1] + xs[xs.length >> 1]) / 2;
};
const spending = (xs: Transaction[]) => xs.reduce((sum, t) => sum - t.amount, 0);
const summaries = [];
for (const member of ["all", PRIMARY_ID, SECONDARY_ID] as const) {
  let n = 0,
    absolute = 0,
    baseline = 0,
    hits = 0,
    intervalScore = 0;
  const expenses = rows.filter((t) => counts(member, t.owner) && t.flow === "expense");
  for (const month of targets) {
    const actual = spending(expenses.filter((t) => t.date.startsWith(month)));
    for (const day of [1, 7, 14, 21, 28]) {
      const cutoff = month + "-" + String(day).padStart(2, "0");
      const known = rows.filter((t) => t.date <= cutoff && (!t.paid || t.paid <= cutoff));
      const coverage = new Map(known.filter((t) => t.account !== "cash").map((t) => [t.account, cutoff]));
      const forecast = forecastOf(
        known,
        months.filter((m) => m <= month),
        member,
        cutoff,
        coverage,
      );
      if (!forecast.estimable) continue;
      const { lo, mid, hi } = forecast.cone.at(-1)!;
      const prior = known.filter(
        (t) => counts(member, t.owner) && t.flow === "expense" && t.category !== "Wedding" && +t.date.slice(8) > day,
      );
      const usualRemainder = median(months.filter((m) => m < month).map((m) => spending(prior.filter((t) => t.date.startsWith(m)))));
      baseline += Math.abs(forecast.soFar + usualRemainder - actual);
      absolute += Math.abs(mid - actual);
      if (lo <= actual && actual <= hi) hits++;
      // Gneiting & Raftery (2007), interval score with alpha = 0.2. Lower is better.
      intervalScore += hi - lo + 10 * Math.max(lo - actual, actual - hi, 0);
      n++;
    }
  }
  summaries.push({
    member,
    forecasts: n,
    "MAE (€)": n ? Math.round(absolute / n) : null,
    "median remainder MAE (€)": n ? Math.round(baseline / n) : null,
    "inside band": hits + "/" + n,
    "interval score (€)": n ? Math.round(intervalScore / n) : null,
  });
}
console.log(`Month-end spending, ${targets[0]} through ${targets.at(-1)}. Forecasts on days 1, 7, 14, 21 and 28.`);
console.table(summaries);
