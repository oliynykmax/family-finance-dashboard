import { Schema } from "effect";
import type { PlanChange, PlanItemChange } from "../../core/plans.ts";
import { MonthPlan } from "#domain/Planning.ts";
import { getJson, query } from "./DashboardData.ts";

const decodePlan = Schema.decodeUnknownSync(MonthPlan);

// One month's plan, loaded the first time Planning shows. Nothing else loads it, and saving it reloads nothing else.
export const monthPlan = (month: string) => query(async () => decodePlan(await getJson(`/api/plans?month=${month}`)));

// What a save came back with: the month's plans after it, or the month it now is when the page's month has ended.
export type SaveResult = { readonly saved: MonthPlan } | { readonly stale: string };

export async function savePlan(
  month: string,
  changes: ReadonlyArray<PlanChange>,
  items: ReadonlyArray<PlanItemChange>,
): Promise<SaveResult> {
  const response = await fetch("/api/plans", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ month, changes, items }),
    cache: "no-store",
    redirect: "manual",
  });
  if (response.status === 401 || response.type === "opaqueredirect") {
    location.assign("/auth/login");
    throw new Error("Session expired.");
  }
  if (response.status === 409) {
    const { month: now } = (await response.json()) as { month?: unknown };
    return { stale: typeof now === "string" ? now : "" };
  }
  if (!response.ok) throw new Error(`Request failed (HTTP ${response.status}).`);
  return { saved: decodePlan(await response.json()) };
}
