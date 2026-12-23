import { afterEach, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { MonthPlan } from "#domain/Planning.ts";
import type { Query } from "#queries/DashboardData.ts";

// bun test resolves solid-js to its server build, whose memos never update; the editor runs in the browser.
const browserSolid = fileURLToPath(new URL("../../node_modules/solid-js/dist/solid.js", import.meta.url));
const solid = (await import(browserSolid)) as typeof import("solid-js");
void mock.module("solid-js", () => solid);
const { flush } = solid;
const { nextStatus, planEditor } = await import("./PlanEditor.ts");

const loaded = (plan: MonthPlan): Query<MonthPlan> => ({ value: () => plan, failed: () => false, reload: async () => {} });
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Answers each PUT when the test says so, with the month the request named.
function heldSaves() {
  const held: Array<{ month: string; answer: () => void }> = [];
  globalThis.fetch = ((_: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { month: string; changes: Array<{ category: string; cents: number }> };
    return new Promise<Response>((resolve) =>
      held.push({ month: body.month, answer: () => resolve(Response.json({ month: body.month, plans: body.changes, items: [] })) }),
    );
  }) as typeof fetch;
  return held;
}

test("each month keeps its own drafts, and a save that answers late lands in the month it was for", async () => {
  const held = heldSaves();
  const december = planEditor("2026-12", loaded({ month: "2026-12", plans: [{ category: "Groceries", cents: 40000 }], items: [] }), true);
  const january = planEditor("2027-01", loaded({ month: "2027-01", plans: [], items: [] }), true);
  december.type("Groceries", "450");
  january.type("Groceries", "300");
  flush();
  const saving = december.save();
  flush();
  // The switch to January happens while December's save is out; January's draft and lock are its own.
  expect(december.locked()).toBe(true);
  expect(january.locked()).toBe(false);
  january.type("Travel & hotels", "100");
  held[0].answer();
  await saving;
  flush();
  expect(held.map((save) => save.month)).toEqual(["2026-12"]);
  expect(december.saved().get("Groceries")).toBe(45000);
  expect(december.edits().count).toBe(0);
  expect(january.saved().size).toBe(0);
  expect([...january.drafts()]).toEqual([
    ["Groceries", "300"],
    ["Travel & hotels", "100"],
  ]);
  expect(january.edits().count).toBe(2);
});

test("a month before the current one is read-only and never saves", async () => {
  const held = heldSaves();
  const november = planEditor("2026-11", loaded({ month: "2026-11", plans: [], items: [] }), false);
  november.type("Groceries", "100");
  flush();
  expect(november.locked()).toBe(true);
  await november.save();
  expect(held).toEqual([]);
});

test("a save status moves only on the events that apply to it", () => {
  const stale = { stale: "2027-01" };
  // [from, event, to]
  const steps = [
    ["idle", "saving", "saving"],
    ["failed", "saving", "saving"],
    ["saving", "saved", "saved"],
    ["saving", "failed", "failed"],
    ["saving", stale, stale],
    ["saved", "savedShown", "idle"],
    ["saved", "typed", "idle"],
    ["failed", "typed", "idle"],
    ["failed", "discarded", "idle"],
    // A running save keeps its status through typing and discards, and a late timer leaves a newer status alone.
    ["saving", "typed", "saving"],
    ["saving", "discarded", "saving"],
    ["saving", "savedShown", "saving"],
    ["idle", "savedShown", "idle"],
    ["failed", "savedShown", "failed"],
    // Only a running save finishes.
    ["idle", "saved", "idle"],
    ["idle", "failed", "idle"],
    ["saved", stale, "saved"],
    // An ended month stays ended.
    [stale, "typed", stale],
    [stale, "discarded", stale],
    [stale, "saving", stale],
  ] as const;
  for (const [from, event, to] of steps) expect([from, event, nextStatus(from, event)]).toEqual([from, event, to]);
});

test("a failed save shows until the next keystroke, and Saved goes after a moment", async () => {
  globalThis.fetch = (() => Promise.resolve(new Response("", { status: 500 }))) as unknown as typeof fetch;
  const editor = planEditor("2026-12", loaded({ month: "2026-12", plans: [], items: [] }), true);
  editor.type("Groceries", "100");
  flush();
  await editor.save();
  flush();
  expect(editor.status()).toBe("failed");
  editor.type("Groceries", "120");
  flush();
  expect(editor.status()).toBe("idle");
  const held = heldSaves();
  const saving = editor.save();
  flush();
  held[0].answer();
  await saving;
  flush();
  expect(editor.status()).toBe("saved");
  await new Promise((resolve) => setTimeout(resolve, 1600));
  flush();
  expect(editor.status()).toBe("idle");
});
