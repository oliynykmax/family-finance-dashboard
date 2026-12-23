import type { D1 } from "@alchemy.run/cloudflare";
import { Effect } from "effect";
import type { Plan, PlanChange, PlanItem, PlanItemChange } from "../core/plans.ts";

export const readPlansQuery = "SELECT category, cents FROM plans WHERE month = ? ORDER BY category";
export const upsertPlanQuery =
  "INSERT INTO plans (month, category, cents, email, at) VALUES (?, ?, ?, ?, ?) " +
  "ON CONFLICT (month, category) DO UPDATE SET cents = excluded.cents, email = excluded.email, at = excluded.at";
export const deletePlanQuery = "DELETE FROM plans WHERE month = ? AND category = ?";
export const readItemsQuery = "SELECT category, id, name, cents FROM plan_items WHERE month = ? ORDER BY category, created, id";
export const upsertItemQuery =
  "INSERT INTO plan_items (month, category, id, name, cents, created, email, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?6) " +
  "ON CONFLICT (month, category, id) DO UPDATE SET name = excluded.name, cents = excluded.cents, email = excluded.email, at = excluded.at";
export const deleteItemQuery = "DELETE FROM plan_items WHERE month = ? AND category = ? AND id = ?";

/** The monthly plans and their items. They live in their own tables and never touch the transactions or the category edits. */
export function plansStore(db: D1.QueryDatabaseClient) {
  const readPlans = (month: string) => db.prepare(readPlansQuery).bind(month);
  const readItems = (month: string) => db.prepare(readItemsQuery).bind(month);
  return {
    read: (month: string) =>
      db
        .batch<Plan | PlanItem>([readPlans(month), readItems(month)])
        .pipe(Effect.map(([plans, items]) => ({ month, plans: plans.results, items: items.results }))),
    /** Writes only the changed categories and items in one atomic batch, and returns the month after them. */
    save: (month: string, changes: ReadonlyArray<PlanChange>, items: ReadonlyArray<PlanItemChange>, email: string, at: string) =>
      db
        .batch<Plan | PlanItem>([
          ...changes.map((c) =>
            c.cents === null
              ? db.prepare(deletePlanQuery).bind(month, c.category)
              : db.prepare(upsertPlanQuery).bind(month, c.category, c.cents, email, at),
          ),
          ...items.map((i) =>
            "removed" in i
              ? db.prepare(deleteItemQuery).bind(month, i.category, i.id)
              : db.prepare(upsertItemQuery).bind(month, i.category, i.id, i.name, i.cents, at, email),
          ),
          readPlans(month),
          readItems(month),
        ])
        .pipe(
          Effect.map((results) => ({
            month,
            plans: results.at(-2)!.results,
            items: results.at(-1)!.results,
          })),
        ),
  };
}
