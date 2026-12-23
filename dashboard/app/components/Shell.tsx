import { reportingNotice } from "../../core/reporting.ts";
import { MEMBER_IDS, OWNER_IDS, labelFor } from "../domain/Identity.ts";
import { monthLabel } from "#domain/format.ts";
import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";
import { type Member, memberLabel, nextMember } from "#domain/Member.ts";
import { BrandIcon, CurrentTabIcon, PaymentsTabIcon, RefreshIcon, ThemeIcon } from "./Static.tsx";

const hidden = (shown: boolean) => (shown ? undefined : true);

// The header's bank refresh button, hidden until the data is in, spinning while the banks are read.
export interface RefreshButton {
  readonly shown: boolean;
  readonly busy: boolean;
  readonly failed: boolean;
  readonly label: string;
}

export const Topbar = (props: {
  readonly refresh: RefreshButton;
  readonly masked: boolean;
  readonly clickedRefresh: () => void;
  readonly clickedTheme: () => void;
  readonly clickedPrivacy: () => void;
}) => (
  <div class="topbar">
    <div class="in">
      <a class="brand" href="/">
        <BrandIcon />
        <span>Finance Dashboard</span>
      </a>
      <span class="spacer" />
      <button
        class={props.refresh.failed ? "iconbtn failed" : "iconbtn"}
        id="refresh"
        type="button"
        aria-label={props.refresh.shown ? `Refresh bank data. ${props.refresh.label}` : "Refresh bank data"}
        title={props.refresh.shown ? props.refresh.label : undefined}
        aria-busy={props.refresh.busy ? "true" : undefined}
        hidden={hidden(props.refresh.shown)}
        disabled={props.refresh.busy}
        onClick={() => props.clickedRefresh()}
      >
        <RefreshIcon />
      </button>
      <button
        class="iconbtn"
        id="privacy"
        type="button"
        role="switch"
        aria-checked={props.masked ? "true" : "false"}
        aria-label="Private mode"
        title="Private mode"
        onClick={() => props.clickedPrivacy()}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" />
          <circle cx="12" cy="12" r="2.5" />
          <path class="privacy-slash" d="M3 3l18 18" />
        </svg>
      </button>
      <button class="iconbtn" id="theme" aria-label="Toggle theme" onClick={() => props.clickedTheme()}>
        <ThemeIcon />
      </button>
      <a class="textbtn" id="logout" href="/auth/logout">
        Log out
      </a>
    </div>
    <Show when={reportingNotice()}><p class="reporting-notice" style={{ "text-align": "center", "font-size": "0.75rem", margin: "0 0 0.4rem" }}>{reportingNotice()}</p></Show>
  </div>
);

export interface Link {
  readonly href: string;
  readonly text: string;
}

// The heading above every page. A part that is null or false stays in the page, hidden, as app.html has it.
export interface Heading {
  readonly tab: "current" | "planning" | "payments" | "year" | "networth" | null;
  readonly crumbs: ReadonlyArray<Link | string> | null;
  readonly title: string;
  readonly coverage: string | null;
  readonly filters: boolean;
  readonly member: Member;
  // Planning's month, beside the title, with links to the months before and after it.
  readonly months?: {
    readonly label: string;
    readonly previous: Link;
    readonly next: Link;
  };
}

export interface HeadingActions {
  readonly pickedMember: (member: Member) => void;
}

// Lucide's landmark, drawn like the other tab icons.
export const NetWorthTabIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M3 22h18M6 18v-7M10 18v-7M14 18v-7M18 18v-7" />
    <path d="M11.12 2.2a2 2 0 0 1 1.76 0l7.87 3.85c.47.23.3.95-.22.95H3.47c-.53 0-.7-.72-.22-.95z" />
  </svg>
);

// Lucide's target, drawn like the other tab icons.
const PlanningTabIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="10" />
    <circle cx="12" cy="12" r="6" />
    <circle cx="12" cy="12" r="2" />
  </svg>
);

// Yearly report opens from Analytics' History, so it has no tab of its own and Analytics stays the current one.
const TABS = [
  { id: "tab-current", tab: "current", href: "/", icon: CurrentTabIcon, text: "Analytics" },
  { id: "tab-payments", tab: "payments", href: "/payments", icon: PaymentsTabIcon, text: "Payments" },
  { id: "tab-networth", tab: "networth", href: "/net-worth", icon: NetWorthTabIcon, text: "Net worth" },
  { id: "tab-planning", tab: "planning", href: "/planning", icon: PlanningTabIcon, text: "Planning" },
] as const;

const Chevron = (props: { readonly d: string }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={props.d} />
  </svg>
);

// The category picker reflects the current selection. The yearly report uses the same
// control as a shortcut to a month, so it resets to the prompt after navigating.
export function MonthPicker(props: {
  readonly months: ReadonlyArray<string>;
  readonly month?: string;
  readonly choose: (month: string) => void;
}) {
  const jump = () => props.month === undefined;
  return (
    <span class="month-picker">
      <select
        class="analytics-month-label"
        id="f-period"
        aria-label={jump() ? "Open month" : "Period"}
        onChange={(event) => {
          const month = event.currentTarget.value;
          if (jump()) event.currentTarget.value = "";
          if (month) props.choose(month);
        }}
      >
        <option value={jump() ? "" : "all"} selected={jump() || props.month === "all"}>
          {jump() ? "Open month" : "Every month"}
        </option>
        <For each={props.months} keyed={(m) => m}>
          {(m) => (
            <option value={m()} selected={m() === props.month}>
              {monthLabel(m())}
            </option>
          )}
        </For>
      </select>
      <Chevron d="m6 9 6 6 6-6" />
    </span>
  );
}

export function AnalyticsMonths(props: {
  readonly months: ReadonlyArray<string>;
  readonly month: string;
  readonly choose: (month: string) => void;
  readonly allowAll?: boolean;
}) {
  const index = () => props.months.indexOf(props.month);
  const step = (direction: number) => {
    const month = props.months[index() + direction];
    if (month) props.choose(month);
  };
  return (
    <nav class="analytics-months" aria-label="Analytics month">
      <button type="button" aria-label="Previous month" disabled={index() <= 0} onClick={() => step(-1)}>
        <Chevron d="m15 18-6-6 6-6" />
      </button>
      <Show
        when={props.allowAll}
        fallback={
          <div class="analytics-month-label" aria-live="polite" aria-atomic="true">
            {monthLabel(props.month)}
          </div>
        }
      >
        <MonthPicker months={props.months} month={props.month} choose={props.choose} />
      </Show>
      <button type="button" aria-label="Next month" disabled={index() >= props.months.length - 1} onClick={() => step(1)}>
        <Chevron d="m9 18 6-6-6-6" />
      </button>
    </nav>
  );
}

export const PageHeading = (props: { readonly heading: Heading; readonly on: HeadingActions; readonly aside?: JSX.Element }) => (
  <div
    class={
      props.heading.tab === "networth"
        ? "networth-heading"
        : props.heading.tab === "current" || props.heading.tab === "year"
          ? "analytics-heading"
          : props.heading.months
            ? "planning-heading"
            : undefined
    }
  >
    <nav class="view-tabs" aria-label="Dashboard views">
      {TABS.map(({ id, tab, href, icon: Icon, text }) => (
        <a id={id} href={href} aria-current={(props.heading.tab === "year" ? "current" : props.heading.tab) === tab ? "page" : "false"}>
          <Icon />
          {text}
        </a>
      ))}
    </nav>
    <nav class="crumbs" id="crumbs" aria-label="Breadcrumb" hidden={hidden(props.heading.crumbs !== null)}>
      <For each={props.heading.crumbs ?? []} keyed={false}>
        {(crumb) => {
          const link = createMemo(() => {
            const value = crumb();
            return typeof value === "string" ? undefined : value;
          });
          return (
            <Show when={link()} fallback={<span>{crumb()}</span>}>
              {(link) => <a href={link().href}>{link().text}</a>}
            </Show>
          );
        }}
      </For>
    </nav>
    <h1 id="title">{props.heading.title}</h1>
    {props.aside}
    <Show when={props.heading.months}>
      {(months) => (
        <nav class="plan-months" aria-label="Plan month">
          <a class="plan-month-step" id="plan-month-previous" href={months().previous.href} title={months().previous.text}>
            <Chevron d="m15 18-6-6 6-6" />
            <span class="sr-only">Previous month, {months().previous.text}</span>
          </a>
          <span class="plan-month-label" id="plan-month" aria-current="page">
            {months().label}
          </span>
          <a class="plan-month-step" id="plan-month-next" href={months().next.href} title={months().next.text}>
            <Chevron d="m9 18 6-6-6-6" />
            <span class="sr-only">Next month, {months().next.text}</span>
          </a>
        </nav>
      )}
    </Show>
    <p class="lead" id="coverage" hidden={hidden(props.heading.coverage !== null)}>
      {props.heading.coverage ?? ""}
    </p>
    <div class="filters" id="filters" hidden={hidden(props.heading.filters && OWNER_IDS.length > 1)}>
      <Show
        when={MEMBER_IDS.length > 2 || MEMBER_IDS.length === 1}
        fallback={
          <button
            type="button"
            class="member-cycle"
            aria-label={`People: ${memberLabel(props.heading.member)}. Change selection`}
            onClick={() => props.on.pickedMember(nextMember(props.heading.member))}
          >
            <span>{memberLabel(props.heading.member)}</span>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m7 10 5-5 5 5M7 14l5 5 5-5" />
            </svg>
          </button>
        }
      >
        <select
          class="member-cycle"
          aria-label="People"
          value={props.heading.member}
          onChange={(e) => props.on.pickedMember(e.currentTarget.value)}
        >
          <option value="all">Everyone</option>
          <For each={OWNER_IDS}>{(id) => <option value={id}>{labelFor(id)}</option>}</For>
        </select>
      </Show>
    </div>
  </div>
);
