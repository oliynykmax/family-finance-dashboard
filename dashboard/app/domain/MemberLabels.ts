import { PRIMARY_ID, SECONDARY_ID, OWNER_IDS, labelFor } from "./Identity.ts";
export const memberLabels = {
  member1: labelFor(PRIMARY_ID),
  member2: labelFor(SECONDARY_ID),
  joint: labelFor("joint"),
};
export const ownerLabels: Readonly<Record<string, string>> = Object.fromEntries(OWNER_IDS.map((id) => [id, labelFor(id)]));
