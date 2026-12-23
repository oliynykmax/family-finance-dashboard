import { OWNER_IDS } from "./domain/Identity.ts";
import { render } from "@solidjs/web";
import { Option, Schema } from "effect";
import { helsinkiToday, PRIVATE_MODE_KEY } from "#domain/format.ts";
import { Member } from "#domain/Member.ts";
import type { NetWorth } from "#domain/NetWorth.ts";
import { Theme } from "#domain/Theme.ts";
import { dashboardData, type Query } from "#queries/DashboardData.ts";
import { netWorth } from "#queries/NetWorth.ts";
import type { MonthPlan } from "#domain/Planning.ts";
import { monthPlan } from "#queries/Plans.ts";
import { App } from "./App.tsx";
import { browserRouter } from "./router.ts";

declare const PRODUCTION: boolean; // set by scripts/page.ts

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const SavedState = Schema.fromJsonString(Schema.Struct({ member: Schema.optional(Member) }));
const member =
  OWNER_IDS.length === 1
    ? "all"
    : Option.match(Schema.decodeUnknownOption(SavedState)(read("ff-state") ?? "{}"), {
        onNone: () => "all" as const,
        onSome: (state) => state.member ?? "all",
      });
const theme = Option.getOrNull(Schema.decodeUnknownOption(Theme)(read("ff-theme")));
// Read once, so the loading title and the categorised data agree on which month is current.
const today = helsinkiToday();

// A failed load shows on the page; the console needs no copy of it.
const start = (query: { readonly reload: () => Promise<void> }) => void query.reload().catch(() => {});
const data = dashboardData(today);
start(data);
let balances: Query<NetWorth> | undefined;
// Each month's plan, loaded the first time Planning shows that month.
const plans = new Map<string, Query<MonthPlan>>();

// The router's announcer goes into the body first, then the app.
const router = browserRouter();
// src/app.html marks the loading page it shows. The app sets the mark itself, and would put the page's copy back once
// the data is in if it found one when it started.
delete document.documentElement.dataset.loading;
render(
  () => (
    <App
      router={router}
      today={today}
      member={member}
      theme={theme}
      masked={read(PRIVATE_MODE_KEY) === "true"}
      systemDark={matchMedia("(prefers-color-scheme: dark)").matches}
      data={data}
      balances={() => {
        if (!balances) start((balances = netWorth()));
        return balances;
      }}
      reloadBalances={() => {
        if (balances) start(balances);
      }}
      plans={(month) => {
        let plan = plans.get(month);
        if (!plan) {
          plans.set(month, (plan = monthPlan(month)));
          start(plan);
        }
        return plan;
      }}
    />
  ),
  document.body,
);

if (PRODUCTION && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
