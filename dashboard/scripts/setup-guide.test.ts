import { expect, test } from "bun:test";
import config from "../instance.example.json";
import { collectInstance, collectMembers } from "./setup-guide.ts";

test("guide validates each answer and preserves settings that it does not manage", async () => {
  const answers = [
    "bad",
    "a".repeat(32),
    "12345678-1234-1234-1234-123456789abc",
    "b".repeat(32),
    "b".repeat(32),
    "c".repeat(32),
    "finance.example.org",
    "my-dashboard",
    "owner@example.org",
    "2027-02-30",
    "2027-03-01",
  ];
  const next = await collectInstance(config, () => Promise.resolve(answers.shift() ?? ""));
  expect(next.hostname).toBe("finance.example.org");
  expect(next.androidNamespaceId).toBe("c".repeat(32));
  expect(next.startDate).toBe("2027-03-01");
  expect(next.secretNames).toEqual(config.secretNames);
  expect(next.feeds).toEqual(config.feeds);
});
test("guide writes a solo roster and safely escapes labels", async () => {
  const answers = ["1", "alex", 'Alex "A"'];
  const result = await collectMembers(() => Promise.resolve(answers.shift() ?? ""));
  expect(Bun.TOML.parse(result)).toEqual({ joint: false, members: [{ id: "alex", label: 'Alex "A"' }] });
});
