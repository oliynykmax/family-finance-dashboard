import { createEffect, createMemo, createRenderEffect, createSignal, getOwner, onSettled, runWithOwner, Show, untrack } from "solid-js";
import { isServer, type JSX } from "@solidjs/web";
import { Schema } from "effect";
import { type Banks, nextBanks, refreshFailed } from "#domain/Banks.ts";
import { type DashboardData as Data, RefreshResult } from "#domain/contracts.ts";
import { monthLabel, monthName, PRIVATE_MODE_KEY } from "#domain/format.ts";
import { type Member } from "#domain/Member.ts";
import type { NetWorth } from "#domain/NetWorth.ts";
import { type MonthPlan, shiftMonth } from "#domain/Planning.ts";
import type { Theme } from "#domain/Theme.ts";
import { countThemeTap, paymentIconPack, PAYMENT_ICON_PACK_KEY } from "./PaymentIconPreference.ts";
import type { Heading, RefreshButton } from "#components/Shell.tsx";
import { Topbar } from "#components/Shell.tsx";
import { hideTip } from "#components/charts/draw.ts";
import { reportCoverage, scoped } from "#components/stats/data.ts";
import { feedsChecked } from "#components/stats/Sections.tsx";
import { getJson, type Query } from "#queries/DashboardData.ts";
import { saveDeleted } from "#queries/Deleted.ts";
import { CurrentPage } from "./pages/CurrentPage.tsx";
import { type AppState, PageFrame } from "./pages/frame.tsx";
import { PaymentEditor } from "./pages/payments/PaymentEditor.tsx";
import { PaymentsPage } from "./pages/payments/PaymentsPage.tsx";
import { ReportPage } from "./pages/ReportPage.tsx";
import { NetWorthPage } from "./pages/NetWorthPage.tsx";
import { PlanningPage } from "./pages/PlanningPage.tsx";
import { CategoryPage } from "./pages/category/CategoryPage.tsx";
import type { Router } from "./router.ts";
import {
  type AppRoute,
  loadingViewOf,
  monthHref,
  type Page,
  pageOf,
  planningHref,
  planningMonth,
  printRoute,
  type View,
} from "./routes.ts";

const save = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Preferences are optional. */
  }
};

const fifteenMinutes = 15 * 60 * 1000;

const FAILED = "Could not load the dashboard. Reload to try again.";

// app.html named the yearly page "home", and the loading look keys off these names.
const LOADING_NAMES: Readonly<Record<View, string>> = {
  current: "current",
  payments: "payments",
  year: "home",
  networth: "networth",
  planning: "planning",
  month: "month",
  category: "category",
};

/** The `data-loading` mark <html> has while the data for `route` loads. */
export const loadingName = (route: AppRoute) => LOADING_NAMES[loadingViewOf(route)];

function loadingHeading(route: AppRoute, today: string, failed: boolean): Heading {
  const view = loadingViewOf(route);
  if (view === "networth") return { ...netWorthHeading, coverage: failed ? FAILED : null };
  if (route._tag === "Planning") {
    const heading = planningHeading(planningMonth(route, today), today);
    return failed ? { ...heading, coverage: FAILED } : heading;
  }
  const title =
    view === "current"
      ? "Analytics"
      : view === "payments"
        ? "Payments"
        : view === "year"
          ? "Yearly report"
          : view === "category"
            ? " "
            : "Monthly report";
  return {
    tab: view === "month" || view === "category" ? "current" : view,
    crumbs: null,
    title,
    coverage: failed ? FAILED : view === "payments" ? null : "Loading…",
    filters: view !== "payments",
    member: "all",
  };
}

// Net worth is the whole family's, so it has no member boxes, and its heading needs no data.
const netWorthHeading: Heading = {
  tab: "networth",
  crumbs: null,
  title: "Net worth",
  coverage: null,
  filters: false,
  member: "all",
};

// The plan is the household's, so it has no member boxes. Any month has one, so the heading needs no data, and the
// months step one by one into the past, which is read-only, and the future, which has no spending yet.
const planningHeading = (month: string, today: string): Heading => {
  const step = (by: number) => {
    const to = shiftMonth(month, by);
    return { href: planningHref(to, today), text: to.slice(0, 4) === month.slice(0, 4) ? monthName(to) : monthLabel(to) };
  };
  return {
    tab: "planning",
    crumbs: null,
    title: "Planning",
    coverage: month < today.slice(0, 7) ? `${monthName(month)} has ended, so its plan is read-only.` : null,
    filters: false,
    member: "all",
    months: { label: monthLabel(month), previous: step(-1), next: step(1) },
  };
};

function pageHeading(page: Page, data: Data, today: string, member: Member): Heading {
  const base = { crumbs: null, filters: true, member: "all" } as const;
  const analytics = (month: string) => ({
    href: month === "all" || month === today.slice(0, 7) ? "/" : printRoute({ _tag: "Current", month }),
    text: "Analytics",
  });
  switch (page.view) {
    case "current":
      return {
        ...base,
        tab: "current",
        title: "Analytics",
        coverage: null,
      };
    case "payments":
      return {
        ...base,
        tab: "payments",
        title: "Payments",
        coverage: null,
        filters: false,
      };
    case "year":
      return {
        ...base,
        tab: "year",
        crumbs: [{ href: "/", text: "Analytics" }, "/", "History"],
        title: "Yearly report",
        coverage: reportCoverage(scoped({ data, member, period: "all" })),
      };
    case "month":
      return {
        ...base,
        tab: "current",
        crumbs: [analytics(page.month), "/", { href: "/year", text: "Yearly report" }],
        title: "Monthly report",
        coverage: null,
      };
    case "networth":
      return netWorthHeading;
    case "planning":
      return planningHeading(page.month, today);
    case "category":
      return {
        ...base,
        tab: "current",
        crumbs: [
          analytics(page.month),
          "/",
          page.month === "all"
            ? { href: "/year", text: "Yearly report" }
            : { href: monthHref(page.month), text: monthName(page.month) + " report" },
        ],
        title: page.category,
        coverage: null,
      };
  }
}

export interface AppProps {
  readonly router: Router;
  readonly today: string;
  readonly member: Member;
  // null follows the system's colour scheme, as app.html does until the toggle is first pressed.
  readonly theme: Theme | null;
  readonly systemDark: boolean;
  readonly masked: boolean;
  readonly data: Query<Data>;
  // The balances, loaded the first time Net worth shows; reloading them does nothing before that.
  readonly balances: () => Query<NetWorth>;
  readonly reloadBalances: () => void;
  // A month's plan, loaded the first time Planning asks for it.
  readonly plans: (month: string) => Query<MonthPlan>;
}

// The keys of the pages App keeps: a page stays mounted while another shows, so coming back to one costs no new
// render. The stats pages are kept only once the data is in; until then "loading" shows the heading and placeholders.
type Kept = "current" | "networth" | "planning" | "payments" | "year" | "month" | "category" | "loading";

export function App(props: AppProps) {
  const { router, today, data } = props;
  const [member, setMember] = createSignal<Member>(props.member);
  let recentThemeTaps: readonly number[] = [];
  const [savedTheme, setSavedTheme] = createSignal<Theme | null>(props.theme);
  const [systemDark, setSystemDark] = createSignal(props.systemDark);
  const [masked, setMasked] = createSignal(props.masked);
  const [banks, setBanks] = createSignal<Banks>("unchecked");
  // The payment open in the editor, from Payments or a month or category page.
  const [editing, setEditing] = createSignal<string | null>(null);
  // The payment just deleted, while its Undo shows.
  const [undo, setUndo] = createSignal<string | null>(null);
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  const offerUndo = (id: string | null) => {
    clearTimeout(undoTimer);
    setUndo(id);
    if (id) undoTimer = setTimeout(() => setUndo(null), 8000);
  };
  // Resolves once the Worker has the change, so the editor can close at once; every page catches up on the reload.
  const setDeleted = async (id: string, deleted: boolean) => {
    await saveDeleted(id, deleted);
    offerUndo(deleted ? id : null);
    void data.reload().catch(() => {});
  };
  const theme = () => effectiveTheme(savedTheme(), systemDark());

  const pickMember = (next: Member) => {
    setMember(next);
    save("ff-state", JSON.stringify({ member: next }));
  };

  const page = createMemo(() => {
    const value = data.value();
    return value ? pageOf(router.route(), value.model, today) : null;
  });

  // Asks the Worker to read the banks when the oldest feed's check is over fifteen minutes old, or always with `force`
  // (the header's button), and reloads the data and the balances when new payments came in or the read was forced.
  // The button keeps spinning until the new data is in.
  const refreshBanks = async (checkedAt: string | null, force: boolean) => {
    try {
      const refreshed =
        !force && checkedAt && Date.now() - Date.parse(checkedAt) < fifteenMinutes
          ? false
          : Schema.decodeUnknownSync(RefreshResult)(await getJson(force ? "/api/refresh?force=1" : "/api/refresh", "POST")).refreshed;
      if (refreshed || force) {
        props.reloadBalances();
        await data.reload();
      }
      setBanks((now) => nextBanks(now, "succeeded"));
    } catch {
      setBanks((now) => nextBanks(now, "failed"));
    }
  };
  const startRefresh = (value: Data | undefined, event: "auto" | "click") => {
    const now = untrack(banks);
    const next = nextBanks(now, event);
    if (!value || next === now) return;
    setBanks(next);
    void refreshBanks(value.checkedAt, event === "click");
  };
  createEffect(data.value, (value) => startRefresh(value, "auto"));
  const clickedRefresh = () => startRefresh(data.value(), "click");

  createEffect(router.route, () => {
    setEditing(null);
  });
  onSettled(() => {
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    const changed = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    scheme.addEventListener("change", changed);
    return () => scheme.removeEventListener("change", changed);
  });

  // <html>'s marks and the document title.
  createRenderEffect(
    () => {
      const value = data.value();
      const loading = !value && !data.failed();
      const current = page();
      const title = current ? titleOf(current) : null;
      return {
        masked: masked(),
        theme: savedTheme(),
        loading: loading ? loadingName(router.route()) : null,
        title: title ? `${title} · Family finance` : "Family finance",
      };
    },
    (head) => {
      if (isServer) return;
      const html = document.documentElement;
      const mark = (name: string, value: string | null) => (value === null ? html.removeAttribute(name) : html.setAttribute(name, value));
      mark("data-private-mode", head.masked ? "true" : null);
      mark("data-theme", head.theme);
      mark("data-loading", head.loading);
      document.title = head.title;
    },
  );

  const heading = createMemo((): Heading => {
    const value = data.value(),
      current = page();
    return {
      ...(current && value ? pageHeading(current, value, today, member()) : loadingHeading(router.route(), today, data.failed())),
      member: member(),
    };
  });

  const app: AppState = {
    router,
    today,
    member,
    theme,
    masked,
    banks,
    data,
    balances: props.balances,
    plans: props.plans,
    heading,
    headingActions: {
      pickedMember: pickMember,
    },
    openPayment: setEditing,
    setDeleted,
    pickMember,
  };

  const kept = createMemo((): Kept => {
    const current = page();
    const view = current?.view ?? loadingViewOf(router.route());
    if (view === "current" || view === "networth" || view === "planning" || view === "payments") return view;
    return current ? current.view : "loading";
  });
  // The month Planning shows, kept while another page shows. The address decides it, so it is known before the data.
  const planningShown = createMemo((prev: string | undefined) => {
    const route = router.route();
    return route._tag === "Planning" ? planningMonth(route, today) : (prev ?? today.slice(0, 7));
  });
  const owner = getOwner();
  const pages = new Map<Kept, JSX.Element>();
  const make = (key: Kept): JSX.Element => {
    const shown = () => kept() === key;
    const at = { app, shown };
    switch (key) {
      case "current":
        return (
          <CurrentPage
            {...at}
            month={() => {
              const current = page();
              return current?.view === "current" ? current.month : today.slice(0, 7);
            }}
          />
        );
      // Shown before the dashboard data is in, since the balances are a query of their own.
      case "networth":
        return <NetWorthPage {...at} />;
      // Kept while another page shows, so its filters and search are there on the way back, as in app.html.
      case "planning":
        return <PlanningPage {...at} month={planningShown} />;
      case "payments":
        return <PaymentsPage {...at} />;
      case "year":
        return <ReportPage {...at} />;
      case "month":
        return <ReportPage {...at} month={() => (page()?.view === "month" ? (page() as { month: string }).month : "")} />;
      case "category":
        return <CategoryPage {...at} page={() => page() as Extract<Page, { view: "category" }>} />;
      case "loading":
        return <PageFrame page={at} value={() => undefined} failed={data.failed} children={() => null} />;
    }
  };
  const shownPage = createMemo(() => {
    const key = kept();
    let node = pages.get(key);
    if (node === undefined) pages.set(key, (node = runWithOwner(owner, () => untrack(() => make(key)))));
    return node;
  });

  return (
    <div>
      <Topbar
        refresh={refreshButton(data.value(), banks())}
        masked={masked()}
        clickedRefresh={clickedRefresh}
        clickedTheme={() => {
          const next = theme() === "dark" ? "light" : "dark";
          setSavedTheme(next);
          save("ff-theme", next);
          const taps = countThemeTap(recentThemeTaps, performance.now());
          recentThemeTaps = taps.recent;
          if (taps.switchPack) {
            const html = document.documentElement;
            const selected = paymentIconPack(html.getAttribute("data-payment-icons"));
            const nextPack = selected === "material" ? "classic" : "material";
            html.setAttribute("data-payment-icons", nextPack);
            save(PAYMENT_ICON_PACK_KEY, nextPack);
          }
        }}
        clickedPrivacy={() => {
          const next = !masked();
          setMasked(next);
          hideTip();
          save(PRIVATE_MODE_KEY, String(next));
        }}
      />
      {shownPage()}
      <Show when={editing()} keyed>
        {(id: string) => <PaymentEditor id={id} data={data} masked={masked()} setDeleted={setDeleted} close={() => setEditing(null)} />}
      </Show>
      <Show when={undo()} keyed>
        {(id: string) => (
          <div class="toast" role="status">
            <span>Payment deleted</span>
            <button
              type="button"
              onClick={() => {
                offerUndo(null);
                void setDeleted(id, false).catch(() => offerUndo(id));
              }}
            >
              Undo
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}

function refreshButton(data: Data | undefined, banks: Banks): RefreshButton {
  const busy = banks === "checking" || banks === "retrying";
  if (!data) return { shown: false, busy, failed: false, label: "" };
  if (refreshFailed(banks)) return { shown: true, busy, failed: true, label: "Bank refresh failed. Tap to try again." };
  const { checked, failed } = feedsChecked(data);
  return { shown: true, busy, failed: failed.length > 0, label: failed.length ? `${checked} ${failed.join(", ")} failed.` : checked };
}

const effectiveTheme = (theme: Theme | null, systemDark: boolean): Theme => theme ?? (systemDark ? "dark" : "light");

function titleOf(page: Page): string | null {
  switch (page.view) {
    case "current":
      return "Analytics";
    case "payments":
      return "Payments";
    case "year":
      return "Yearly report";
    case "networth":
      return "Net worth";
    case "planning":
      return `Planning · ${monthLabel(page.month)}`;
    case "month":
      return monthLabel(page.month);
    case "category":
      return page.category;
  }
}
