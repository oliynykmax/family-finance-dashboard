// What App hands every page, and the frame each page draws in: the heading, then the page's content once the data is
// in, or the placeholders while it loads.
import { type Accessor, createMemo, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Banks } from "#domain/Banks.ts";
import type { DashboardData } from "#domain/contracts.ts";
import type { Member } from "#domain/Member.ts";
import type { NetWorth } from "#domain/NetWorth.ts";
import type { MonthPlan } from "#domain/Planning.ts";
import type { Theme } from "#domain/Theme.ts";
import { type Heading, type HeadingActions, PageHeading } from "#components/Shell.tsx";
import { Skeleton } from "#components/Static.tsx";
import type { PageScope } from "#components/stats/Sections.tsx";
import type { Query } from "#queries/DashboardData.ts";
import type { Router } from "../router.ts";
import { parseRoute } from "../routes.ts";

export interface AppState {
  readonly router: Router;
  readonly today: string;
  readonly member: Accessor<Member>;
  // The theme the page shows in: the saved one, or the system's.
  readonly theme: Accessor<Theme>;
  readonly masked: Accessor<boolean>;
  readonly banks: Accessor<Banks>;
  readonly data: Query<DashboardData>;
  // The balances load the first time Net worth shows.
  readonly balances: () => Query<NetWorth>;
  // A month's plan loads the first time Planning asks for it, once.
  readonly plans: (month: string) => Query<MonthPlan>;
  readonly heading: Accessor<Heading>;
  readonly headingActions: HeadingActions;
  readonly openPayment: (id: string) => void;
  /** Deletes a payment from the dashboard (offering Undo), or restores one. Resolves once saved; the data reloads after. */
  readonly setDeleted: (id: string, deleted: boolean) => Promise<void>;
  readonly pickMember: (member: Member) => void;
}

export interface PageProps {
  readonly app: AppState;
  readonly shown: Accessor<boolean>;
}

/**
 * `read` while the page shows, and what it last read while it doesn't. A kept page keeps what it last showed and
 * catches up once it shows again, so a hidden page does no work.
 */
export const whileShown = <T,>(shown: Accessor<boolean>, read: () => T): Accessor<T> =>
  createMemo((prev: T | undefined) => (shown() || prev === undefined ? read() : prev));

/** Opens the page a chart's mark links to, as a link to it would. */
export const scopeOf = (props: PageProps): PageScope => ({
  shown: props.shown,
  go: (href) => props.app.router.push(parseRoute(href) ? href : "/year"),
});

export function PageFrame<A>(props: {
  readonly page: PageProps;
  // The page's content, gated by `shown`: undefined until the data is in.
  readonly value: Accessor<A | undefined>;
  readonly failed: Accessor<boolean>;
  readonly loading?: JSX.Element;
  readonly headingAside?: JSX.Element;
  readonly children: (value: Accessor<A>) => JSX.Element;
}) {
  const heading = whileShown(props.page.shown, props.page.app.heading);
  const ready = createMemo(() => props.value() !== undefined);
  return (
    <main>
      <PageHeading heading={heading()} on={props.page.app.headingActions} aside={props.headingAside} />
      <Show when={ready()} fallback={props.loading ?? <>{props.failed() ? null : <Skeleton />}</>}>
        {props.children(props.value as Accessor<A>)}
      </Show>
    </main>
  );
}
