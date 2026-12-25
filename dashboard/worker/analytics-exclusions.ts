export const readAnalyticsExclusionsQuery = "SELECT id, email, at FROM analytics_exclusions ORDER BY at";
export type AnalyticsExclusionChange = { readonly id: string; readonly excluded: boolean };

export function parseAnalyticsExclusionChange(body: unknown): AnalyticsExclusionChange | null {
  if (typeof body !== "object" || body === null || !("id" in body) || !("excluded" in body)) return null;
  const { id, excluded } = body;
  return typeof id === "string" && /^[^\p{Cc}]{1,200}$/u.test(id) && typeof excluded === "boolean" ? { id, excluded } : null;
}

export const analyticsExclusionWrite = (change: AnalyticsExclusionChange, email: string, at: string) =>
  change.excluded
    ? { sql: "INSERT INTO analytics_exclusions (id, email, at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING", params: [change.id, email, at] }
    : { sql: "DELETE FROM analytics_exclusions WHERE id = ?", params: [change.id] };
