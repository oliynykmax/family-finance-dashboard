import { MEMBER_IDS, OWNER_IDS, labelFor } from "./Identity.ts";
import { Schema } from "effect";
import type { Owner } from "./contracts.ts";

// Whose payments the dashboard counts: both of us, one, or a saved empty selection from the old checkboxes.
export const Member = Schema.Literals(["all", ...OWNER_IDS, "none"]);
export type Member = typeof Member.Type;

export const counts = (member: Member, owner: Owner) => member === "all" || owner === member;

export function memberLabel(member: Member) {
  return member === "all"
    ? MEMBER_IDS.length === 2
      ? "Both"
      : MEMBER_IDS.length === 1
        ? labelFor(MEMBER_IDS[0])
        : "Everyone"
    : member === "none"
      ? "None"
      : labelFor(member);
}
export function nextMember(member: Member): Member {
  const choices = ["all", ...MEMBER_IDS, ...OWNER_IDS.filter((id) => id === "joint")];
  return choices[(choices.indexOf(member) + 1) % choices.length];
}
