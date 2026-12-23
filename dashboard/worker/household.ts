import type { D1 } from "@alchemy.run/cloudflare";
import { Effect } from "effect";
import { resolveHousehold, seedHousehold, validMemberId, type HouseholdMember, type ResolvedHousehold } from "../app/domain/Identity.ts";

export function checkedMember(input: unknown): HouseholdMember {
  if (!input || typeof input !== "object" || Object.keys(input).some((key) => key !== "id" && key !== "label"))
    throw new Error("Provide { id, label }");
  const { id, label } = input as { id?: unknown; label?: unknown };
  if (typeof id !== "string" || !validMemberId(id) || typeof label !== "string" ||
      !label.trim() || label.trim().length > 100 || /[\p{Cc}]/u.test(label))
    throw new Error("Invalid member ID or label");
  return { id, label: label.trim() };
}

export const rosterQueries = [
  "SELECT joint, joint_label, initialized FROM household_settings WHERE id=1",
  "SELECT id, label FROM household_members ORDER BY position",
] as const;
type Rows = ReadonlyArray<ReadonlyArray<Record<string, unknown>>>;
export function rosterFromRows([settings, members]: Rows): ResolvedHousehold {
  const s = settings[0];
  if (!s?.initialized || !members.length) throw new Error("Household not initialized");
  return resolveHousehold({
    joint: s.joint === 1,
    ...(typeof s.joint_label === "string" ? { jointLabel: s.joint_label } : {}),
    members: members.map(({ id, label }) => ({ id: String(id), label: String(label) })),
  });
}
export function householdStore(db: D1.QueryDatabaseClient) {
  const queries = () => rosterQueries.map((sql) => db.prepare(sql));
  const read = Effect.gen(function* () {
    const rows = yield* db.batch<Record<string, unknown>>(queries());
    if (rows[0].results[0]?.initialized === 1) return rosterFromRows(rows.map((r) => r.results));
    const at = new Date().toISOString();
    const seeded = yield* db.batch<Record<string, unknown>>([
      db.prepare("INSERT OR IGNORE INTO household_settings VALUES (1, ?, ?, 0)").bind(seedHousehold.joint ? 1 : 0, seedHousehold.jointLabel ?? null),
      ...seedHousehold.members.map(({ id, label }, position) =>
        db.prepare("INSERT OR IGNORE INTO household_members SELECT ?, ?, ?, 'setup', ? WHERE (SELECT initialized FROM household_settings WHERE id=1)=0").bind(id, label, position, at)),
      db.prepare("UPDATE household_settings SET initialized=1 WHERE id=1 AND initialized=0"),
      ...queries(),
    ]);
    return rosterFromRows(seeded.slice(-2).map((r) => r.results));
  });
  const change = (kind: "add" | "rename", input: HouseholdMember, actor: string) => Effect.gen(function* () {
    const { id, label } = checkedMember(input);
    yield* read;
    const at = new Date().toISOString();
    const changed = yield* db.batch<Record<string,unknown>>([
      kind === "add"
        ? db.prepare("INSERT INTO household_members SELECT ?, ?, coalesce(max(position),-1)+1, ?, ? FROM household_members WHERE true ON CONFLICT(id) DO NOTHING").bind(id,label,actor,at)
        : db.prepare("UPDATE household_members SET label=?, updated_by=?, updated_at=? WHERE id=? AND label<>?").bind(label,actor,at,id,label),
      ...queries(),
    ]);
    const roster = rosterFromRows(changed.slice(-2).map((r) => r.results));
    if (roster.members.find((m) => m.id === id)?.label !== label) throw new Error(kind === "add" ? "Member ID already exists" : "Unknown member ID");
    return roster;
  });
  return { read, queries, add: (member: HouseholdMember, actor: string) => change("add", member, actor), rename: (member: HouseholdMember, actor: string) => change("rename", member, actor) };
}
