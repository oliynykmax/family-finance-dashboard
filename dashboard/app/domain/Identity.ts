import { PRIMARY_ID as legacyPrimary, SECONDARY_ID as legacySecondary } from "../../member-ids.local.ts";
import legacyLabels from "../../member-labels.local.json";
import profile from "../../members.local.toml";

export type HouseholdMember = { readonly id: string; readonly label: string };
export type ResolvedHousehold = { readonly members: readonly HouseholdMember[]; readonly joint: boolean; readonly jointLabel?: string };
export type HouseholdProfile = {
  readonly members: readonly HouseholdMember[];
  readonly joint?: boolean;
  readonly jointLabel?: string;
};
const config = profile as HouseholdProfile;
const fallback = [
  { id: legacyPrimary, label: legacyLabels.member1 },
  { id: legacySecondary, label: legacyLabels.member2 },
];
export function resolveHousehold(
  input: HouseholdProfile,
  legacy: readonly HouseholdMember[] = fallback,
): ResolvedHousehold {
  if (
    !input ||
    Object.keys(input).some((key) => !["members", "joint", "jointLabel", "reporting"].includes(key)) ||
    !Array.isArray(input.members) ||
    (input.joint !== undefined && typeof input.joint !== "boolean") ||
    (input.jointLabel !== undefined &&
      (typeof input.jointLabel !== "string" || !input.jointLabel.trim() || /[\p{Cc}]/u.test(input.jointLabel)))
  )
    throw new Error("Invalid household profile");
  const members: readonly HouseholdMember[] = input.members.length ? (input.members as readonly HouseholdMember[]) : legacy;

  if (
    !members.length ||
    members.some(
      (m) =>
        !m ||
        Object.keys(m).some((key) => !["id", "label"].includes(key)) ||
        typeof m.id !== "string" ||
        !validMemberId(m.id) ||
        typeof m.label !== "string" ||
        !m.label.trim() ||
        /[\p{Cc}]/u.test(m.label),
    ) ||
    new Set(members.map((m) => m.id)).size !== members.length
  )
    throw new Error("Invalid or overlapping household IDs and labels");
  return { members, joint: input.joint ?? members.length > 1, ...(input.jointLabel === undefined ? {} : { jointLabel: input.jointLabel }) };
}
const reserved = new Set(["joint", "all", "none", "self", "cash", "constructor", "prototype", "__proto__"]);
export function validMemberId(id: string) { return /^[a-z][a-z0-9_]{0,20}$/.test(id) && !reserved.has(id); }
export const seedHousehold = resolveHousehold(config);
export const household = resolveHousehold((globalThis as { __financeHousehold?: HouseholdProfile }).__financeHousehold ?? seedHousehold, seedHousehold.members);
export const rosterOwners = (roster: ResolvedHousehold) => [...roster.members.map((m) => m.id), ...(roster.joint ? ["joint"] : [])];
export const rosterLabel = (roster: ResolvedHousehold, id: string) => id === "joint" ? (roster.jointLabel ?? legacyLabels.joint) : roster.members.find((m) => m.id === id)?.label ?? id;
export const LEGACY_SECONDARY_ID = seedHousehold.members[1]?.id ?? "";
export const MEMBER_IDS: string[] = household.members.map((m) => m.id);
export const OWNER_IDS: string[] = rosterOwners(household);
export const isMember = (id: string) => MEMBER_IDS.includes(id);
export const isOwner = (id: string) => OWNER_IDS.includes(id);
export const PRIMARY_ID: string = MEMBER_IDS[0];
// Legacy statement adapter only; never use this fallback to enumerate active members.
export const SECONDARY_ID: string = MEMBER_IDS[1] ?? "";
export const accountFor = <P extends string, O extends string>(provider: P, owner: O) => `${provider}_${owner}` as const;
export const labelFor = (id: string) =>
  rosterLabel(household, id);
export const ownerColor = (owner: string) => {
  if (owner === "joint") return "var(--joint)";
  const index = MEMBER_IDS.indexOf(owner);
  if (index === 0) return "var(--member1)";
  if (index === 1) return "var(--member2)";
  return `hsl(${Math.round(Math.max(2, index) * 137.508) % 360} 58% 36%)`;
};
export const ownerInk = (owner: string) => {
  const color = ownerColor(owner);
  return color.startsWith("var(") ? color.replace(/\)$/, "-ink)") : "#ffffff";
};
export function assertIdentity() {
  resolveHousehold(config);
}
