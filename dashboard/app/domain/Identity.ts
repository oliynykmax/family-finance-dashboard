import { PRIMARY_ID, SECONDARY_ID } from "../../member-ids.local.ts";
export { PRIMARY_ID, SECONDARY_ID };
export const accountFor = <P extends string, O extends string>(provider: P, owner: O) => `${provider}_${owner}` as const;
export const ownerStyleKey = (owner: string) => (owner === PRIMARY_ID ? "member1" : owner === SECONDARY_ID ? "member2" : owner);
export function assertIdentity() {
  if (
    ![PRIMARY_ID, SECONDARY_ID].every(
      (id) => /^[a-z][a-z0-9_]{0,20}$/.test(id) && !["joint", "all", "none", "self", "cash"].includes(id),
    ) ||
    String(PRIMARY_ID) === String(SECONDARY_ID)
  )
    throw new Error("Invalid or overlapping household IDs");
}
