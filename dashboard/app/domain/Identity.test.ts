import { expect, test } from "bun:test";
import { resolveHousehold } from "./Identity.ts";

const member = (id: string) => ({ id, label: id.toUpperCase() });
test("household profiles support solo, explicit shared accounts, and many members", () => {
  expect(resolveHousehold({ members: [member("alex")] })).toEqual({
    members: [member("alex")],
    joint: false,
  });
  expect(resolveHousehold({ members: [member("alex")], joint: true }).joint).toBe(true);
  const many = Array.from({ length: 64 }, (_, i) => member(`p${i}`));
  expect(resolveHousehold({ members: many }).members).toEqual(many);
  expect(resolveHousehold({ members: many, joint: false }).joint).toBe(false);
  expect(resolveHousehold({ members: [] }, [member("legacy_first"), member("legacy_second")]).members.map((m) => m.id)).toEqual([
    "legacy_first",
    "legacy_second",
  ]);
});
test("duplicate, reserved, and invalid IDs cannot enter ownership schemas", () => {
  for (const id of ["", "joint", "all", "none", "cash", "self", "constructor", "<script>", "person with spaces"]) {
    expect(() => resolveHousehold({ members: [member(id)] })).toThrow();
  }
  expect(() => resolveHousehold({ members: [member("alex"), member("alex")] })).toThrow();
  expect(() => resolveHousehold({ members: [{ id: "alex", label: "  " }] })).toThrow();
});
