import { slug } from "#domain/categories.ts";
import type { Model } from "#domain/contracts.ts";
import { isMonth } from "../core/plans.ts";

// Every other path opens Analytics, as the server answers every path with the app.
// Paths under /auth are the server's own (log out), so links to them stay full page loads.
export type AppRoute =
  | { readonly _tag: "Current"; readonly month?: string }
  | { readonly _tag: "Payments" }
  | { readonly _tag: "Year" }
  | { readonly _tag: "NetWorth" }
  | { readonly _tag: "Planning"; readonly month?: string }
  | { readonly _tag: "Month"; readonly params: { readonly month: string } }
  | {
      readonly _tag: "Category";
      readonly params: { readonly slug: string };
      readonly search: { readonly month?: string; readonly place?: string };
    }
  | { readonly _tag: "Other" };

const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** The route an href inside the app opens, or undefined for a path the server answers itself. */
export function parseRoute(href: string): AppRoute | undefined {
  const url = new URL(href, "http://app.invalid");
  const parts = url.pathname.split("/").slice(1).map(decode);
  if (parts.at(-1) === "" && parts.length > 1) parts.pop();
  const [first = "", second, ...rest] = parts;
  if (parts.length === 1 && first === "") {
    const month = url.searchParams.get("month");
    return month ? { _tag: "Current", month } : { _tag: "Current" };
  }
  if (parts.length === 1 && first === "payments") return { _tag: "Payments" };
  if (parts.length === 1 && first === "year") return { _tag: "Year" };
  if (parts.length === 1 && first === "net-worth") return { _tag: "NetWorth" };
  if (parts.length === 1 && first === "planning") {
    const month = url.searchParams.get("month");
    return month ? { _tag: "Planning", month } : { _tag: "Planning" };
  }
  if (first === "month" && second !== undefined && !rest.length && /^\d{4}-\d\d$/.test(second))
    return { _tag: "Month", params: { month: second } };
  if (first === "category" && second !== undefined && !rest.length && /^[a-z0-9-]+$/.test(second)) {
    const month = url.searchParams.get("month"),
      place = url.searchParams.get("place");
    return {
      _tag: "Category",
      params: { slug: second },
      search: { ...(month === null ? {} : { month }), ...(place === null ? {} : { place }) },
    };
  }
  return first === "" || first === "auth" ? undefined : { _tag: "Other" };
}

export function printRoute(route: AppRoute): string {
  switch (route._tag) {
    case "Current":
      return route.month ? `/?month=${encodeURIComponent(route.month)}` : "/";
    case "Other":
      return "/";
    case "Payments":
      return "/payments";
    case "Year":
      return "/year";
    case "NetWorth":
      return "/net-worth";
    case "Planning":
      return route.month ? `/planning?month=${encodeURIComponent(route.month)}` : "/planning";
    case "Month":
      return `/month/${encodeURIComponent(route.params.month)}`;
    case "Category": {
      const { month, place } = route.search;
      const search = [
        ...(month === undefined ? [] : [`month=${encodeURIComponent(month)}`]),
        ...(place === undefined ? [] : [`place=${encodeURIComponent(place)}`]),
      ];
      return `/category/${encodeURIComponent(route.params.slug)}${search.length ? "?" + search.join("&") : ""}`;
    }
  }
}

/** The month Planning shows: the one in the address when it is a month, else the current one. Any month has a plan. */
export const planningMonth = (route: Extract<AppRoute, { _tag: "Planning" }>, today: string) =>
  route.month && isMonth(route.month) ? route.month : today.slice(0, 7);
export const planningHref = (month: string, today: string) =>
  printRoute(month === today.slice(0, 7) ? { _tag: "Planning" } : { _tag: "Planning", month });

export const monthHref = (month: string) => printRoute({ _tag: "Month", params: { month } });
export const categoryHref = (category: string, month = "all", place = "") =>
  printRoute({
    _tag: "Category",
    params: { slug: slug(category) },
    search: { ...(month === "all" ? {} : { month }), ...(place ? { place } : {}) },
  });

// What a route shows once the data is in. A month or category the data doesn't have falls back to Analytics.
export type Page =
  | { readonly view: "current"; readonly month: string }
  | { readonly view: "payments" }
  | { readonly view: "year" }
  | { readonly view: "networth" }
  | { readonly view: "planning"; readonly month: string }
  | { readonly view: "month"; readonly month: string }
  | { readonly view: "category"; readonly category: string; readonly month: string; readonly place: string };
export type View = Page["view"];

// Every page asks for these on every render, so each model's months are worked out once.
const months = new WeakMap<Model, ReadonlyArray<string>>();
export function monthsOf(model: Model): ReadonlyArray<string> {
  let list = months.get(model);
  if (!list) months.set(model, (list = [...new Set(model.txns.map((t) => t.date.slice(0, 7)))].sort()));
  return list;
}

export function pageOf(route: AppRoute, model: Model, today: string): Page {
  const months = monthsOf(model);
  if (route._tag === "Year") return { view: "year" };
  if (route._tag === "Payments") return { view: "payments" };
  if (route._tag === "NetWorth") return { view: "networth" };
  if (route._tag === "Planning") return { view: "planning", month: planningMonth(route, today) };
  if (route._tag === "Month" && months.includes(route.params.month)) return { view: "month", month: route.params.month };
  if (route._tag === "Category") {
    const category = model.spending.find((c) => slug(c) === route.params.slug);
    const month = route.search.month;
    if (category)
      return { view: "category", category, month: month && months.includes(month) ? month : "all", place: route.search.place ?? "" };
  }
  const current = today.slice(0, 7);
  const selected = route._tag === "Current" && route.month && route.month < current && months.includes(route.month) ? route.month : current;
  return { view: "current", month: selected };
}

// While the data loads, the path alone decides which page's placeholders show.
export const loadingViewOf = (route: AppRoute): View =>
  (
    ({
      Current: "current",
      Other: "current",
      Payments: "payments",
      Year: "year",
      NetWorth: "networth",
      Planning: "planning",
      Month: "month",
      Category: "category",
    }) as const
  )[route._tag];
