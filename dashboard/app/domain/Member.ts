import { PRIMARY_ID, SECONDARY_ID } from "./Identity.ts";
import { Schema } from "effect";
import type { Owner } from "./contracts.ts";

// Whose payments the dashboard counts: both of us, one, or a saved empty selection from the old checkboxes.
export const Member = Schema.Literals(["all", PRIMARY_ID, SECONDARY_ID, "none"]);
export type Member = typeof Member.Type;

export const counts = (member: Member, owner: Owner) => member === "all" || owner === member;
