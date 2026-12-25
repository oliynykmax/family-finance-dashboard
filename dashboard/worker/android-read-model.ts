import { household, type ResolvedHousehold } from "../app/domain/Identity.ts";
import { buildModel } from "../core/model.ts";
import { type MerchantProfile, withMerchantProfiles } from "../core/merchant-enrichment.ts";
import type { AnalyticsExclusion, Deletion, Edit, RawRow, Rules } from "../app/domain/contracts.ts";

type Model = ReturnType<typeof buildModel>;
type Revision = { token: string };
type Row = { row: string };
type Snapshot = [Revision[], Row[], (typeof Edit.Type)[], (typeof Deletion.Type)[], MerchantProfile[], (typeof AnalyticsExclusion.Type)[]];

const revision = "SELECT token FROM android_ledger_revision WHERE id = 1";
// LIMIT 0 stops SQLite before it reads the input table. A WHERE predicate can still walk the table on a hit.
const onlyChanged = `LIMIT CASE WHEN coalesce((${revision}), '') IS ? THEN 0 ELSE -1 END`;
export const androidModelQueries = [
  revision,
  `SELECT row FROM txns ${onlyChanged}`,
  `SELECT target, category, email, at FROM edits ${onlyChanged}`,
  `SELECT id, email, at FROM deleted ORDER BY at ${onlyChanged}`,
  `SELECT merchant, brand, domain, category, icon FROM merchant_enrichment WHERE state = 'enriched' ${onlyChanged}`,
  `SELECT id, email, at FROM analytics_exclusions ORDER BY at ${onlyChanged}`,
] as const;

const maxCachedRows = 10_000;
const maxCachedChars = 4_000_000;

/** One instance per Worker deployment/binding, serving the same canonical household ledger after authorization. */
export function androidReadModel() {
  let rulesForDeployment: Rules | undefined;
  let cached: { token: string; day: string; rosterKey: string; model: Model } | undefined;

  return async (
    day: string,
    snapshot: (token: string | null) => Promise<ReadonlyArray<ReadonlyArray<unknown>>>,
    loadRules: () => Promise<Rules>,
    roster: ResolvedHousehold = household,
  ): Promise<Model> => {
    const rosterKey = JSON.stringify(roster);
    const observed = cached;
    const candidate = observed?.day === day && observed.rosterKey === rosterKey ? observed : undefined;
    const [[revisions, rows, edits, deleted, profiles, analyticsExclusions], rules] = await Promise.all([
      snapshot(candidate?.token ?? null) as Promise<Snapshot>,
      rulesForDeployment ?? loadRules(),
    ]);
    rulesForDeployment ??= rules;
    const token = revisions[0]?.token;
    if (candidate && token === candidate.token) return candidate.model;
    const model = buildModel(
      rows.map(({ row }) => JSON.parse(row) as RawRow),
      withMerchantProfiles(rules, profiles),
      { today: day, edits, deleted, analyticsExclusions, roster },
    );
    // No request awaits or consumes another request's in-flight I/O. A slow earlier snapshot cannot
    // displace one installed while it awaited D1. A unique DB revision is still checked on every hit.
    if (cached === observed || !cached || cached.day < day) {
      const rowCount = rows.length + edits.length + deleted.length + profiles.length + analyticsExclusions.length;
      const chars =
        rows.reduce((sum, { row }) => sum + row.length, 0) +
        edits.reduce((sum, { target, category }) => sum + target.length + category.length, 0) +
        analyticsExclusions.reduce((sum, {id, email, at}) => sum + id.length + email.length + at.length, 0) +
        profiles.reduce((sum, profile) => sum + Object.values(profile).reduce((n, value) => n + (value?.length ?? 0), 0), 0);
      cached = token && rowCount <= maxCachedRows && chars <= maxCachedChars ? { token, day, rosterKey, model } : undefined;
    }
    return model;
  };
}
