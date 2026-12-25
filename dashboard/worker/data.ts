import type { ResolvedHousehold } from "../app/domain/Identity.ts";
import { readAnalyticsExclusionsQuery } from "./analytics-exclusions.ts";
import { readDeletedQuery } from "./deleted.ts";

export const merchantProfilesQuery = "SELECT merchant, brand, domain, category, icon FROM merchant_enrichment WHERE state = 'enriched'";

/** What /api/data reads, in one D1 batch. `dataBody` takes the answers in this order. */
export const dataQueries = [
  "SELECT row FROM txns",
  "SELECT json_object('feed', feed, 'okAt', ok_at, 'checkedAt', checked_at, 'error', error) AS f, checked_at FROM feeds",
  "SELECT json_object('target', target, 'category', category, 'email', email, 'at', at) AS e FROM edits",
  readDeletedQuery,
  "SELECT merchant, icon FROM merchant_logos",
  merchantProfilesQuery,
  readAnalyticsExclusionsQuery,
] as const;

type Rows = ReadonlyArray<Record<string, unknown>>;

/** The /api/data body from the answers to `dataQueries`. */
export function dataBody([rows, feeds, edits, deleted, logos, profiles, analyticsExclusions]: ReadonlyArray<Rows>, roster?: ResolvedHousehold): string {
  const fs = feeds as ReadonlyArray<{ f: string; checked_at: string | null }>;
  // The oldest feed's check, so one bank answering does not hide another that has not been read for hours.
  const checkedAt = fs.some((f) => !f.checked_at)
    ? null
    : fs.reduce<string | null>((m, f) => (!m || f.checked_at! < m ? f.checked_at : m), null);
  // Rows are stored as JSON text; joining them avoids parsing ~2,000 rows per request.
  return (
    `{"rows":[${(rows as ReadonlyArray<{ row: string }>).map((r) => r.row).join(",")}],"feeds":[${fs.map((f) => f.f).join(",")}],"checkedAt":${JSON.stringify(checkedAt)},` +
    `"edits":[${(edits as ReadonlyArray<{ e: string }>).map((r) => r.e).join(",")}],"deleted":${JSON.stringify(deleted)},"analyticsExclusions":${JSON.stringify(analyticsExclusions ?? [])},"merchantProfiles":${JSON.stringify(profiles)},"merchantLogos":${JSON.stringify(logos)}${roster ? `,"household":${JSON.stringify(roster)}` : ""}}`
  );
}
