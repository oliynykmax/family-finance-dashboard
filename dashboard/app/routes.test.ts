import { expect, test } from "bun:test";
import type { Model } from "#domain/contracts.ts";
import { loadingViewOf, pageOf, parseRoute, planningHref, printRoute } from "./routes.ts";

test("/planning opens the current Helsinki month's plan, also with a trailing slash", () => {
  const model = { txns: [], spending: [] } as unknown as Model;
  for (const href of ["/planning", "/planning/"]) expect(parseRoute(href)).toEqual({ _tag: "Planning" });
  expect(printRoute({ _tag: "Planning" })).toBe("/planning");
  expect(pageOf({ _tag: "Planning" }, model, "2026-12-03")).toEqual({ view: "planning", month: "2026-12" });
  expect(loadingViewOf({ _tag: "Planning" })).toBe("planning");
  expect(parseRoute("/planning/2026-12")).toEqual({ _tag: "Other" });
});

test("/planning?month= opens any month's plan, past or future, with or without data", () => {
  const model = { txns: [], spending: [] } as unknown as Model;
  for (const month of ["2026-11", "2025-01", "2027-01", "2031-06"]) {
    const route = parseRoute(`/planning?month=${month}`)!;
    expect(route).toEqual({ _tag: "Planning", month });
    expect(printRoute(route)).toBe(`/planning?month=${month}`);
    expect(pageOf(route, model, "2026-12-03")).toEqual({ view: "planning", month });
  }
  // The current month's address is the plain one, so the tab and the switcher land on the same history entry.
  expect(planningHref("2026-12", "2026-12-03")).toBe("/planning");
  expect(planningHref("2027-01", "2026-12-03")).toBe("/planning?month=2027-01");
});

test("a month Planning cannot read falls back to the current one", () => {
  const model = { txns: [], spending: [] } as unknown as Model;
  for (const month of ["2026-13", "2026-1", "december", "2026-00", "", "2026-12-01"]) {
    const route = parseRoute(`/planning?month=${encodeURIComponent(month)}`)!;
    expect(pageOf(route, model, "2026-12-03")).toEqual({ view: "planning", month: "2026-12" });
  }
});

test("old FIRE links fall back to Analytics", () => {
  const model = { txns: [], spending: [] } as unknown as Model;
  for (const href of ["/fire", "/fire/"]) {
    const route = parseRoute(href)!;
    expect(route).toEqual({ _tag: "Other" });
    expect(loadingViewOf(route)).toBe("current");
    expect(pageOf(route, model, "2026-12-03")).toEqual({ view: "current", month: "2026-12" });
  }
});
