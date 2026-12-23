import { MEMBER_IDS } from "#domain/Identity.ts";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { AnalyticsMonths } from "#components/Shell.tsx";
import { Dual } from "#components/Amount.tsx";
import {
  AccountsSection,
  CategoriesSection,
  categoryRows,
  FlowSection,
  IncomeSection,
  MapSection,
  MonthCards,
  MonthPaymentsSection,
  MonthlySection,
  type PageScope,
  PairSection,
  SubscriptionsSection,
  Tiles,
  Tip,
} from "#components/stats/Sections.tsx";
import { months, scoped, spend, type Selection } from "#components/stats/data.ts";
import { refreshFailed } from "#domain/Banks.ts";
import { categoryColor } from "#domain/categories.ts";
import { amount } from "#domain/format.ts";
import { categoryHref, monthHref } from "../routes.ts";
import { PageFrame, type PageProps, scopeOf, whileShown } from "./frame.tsx";

// A chart needs its visible width to draw. Mount each report on first open, then keep
// its state (including map zoom) while it is closed and pause chart work.
function Breakdown(props: { readonly title: string; readonly scope: PageScope; readonly children: (scope: PageScope) => JSX.Element }) {
  const [mounted, setMounted] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  const scope = { shown: () => open() && props.scope.shown(), go: props.scope.go };
  return (
    <details
      class="report-disclosure"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (event.currentTarget.open) setMounted(true);
      }}
    >
      <summary>{props.title}</summary>
      <Show when={mounted()}>{props.children(scope)}</Show>
    </details>
  );
}

const TOP_CATEGORIES = 5;

function ReportCategories(props: { readonly sel: Selection }) {
  const rows = createMemo(() => categoryRows(props.sel));
  const total = createMemo(() => spend(scoped(props.sel)));
  const list = (items: ReturnType<typeof categoryRows>) => (
    <ul class="month-legend" role="list">
      <For each={items} keyed={(row) => row.c}>
        {(row) => (
          <li>
            <a href={categoryHref(row().c, props.sel.period)}>
              <i style={{ background: categoryColor(row().c, props.sel.theme) }} />
              <span class="nm">{row().c}</span>
              <span class="num">
                <Dual a={amount(row().t)} />
              </span>
              <span class="num pc">
                {total() >= row().t ? (row().t < total() / 100 ? "<1%" : Math.round((row().t / total()) * 100) + "%") : ""}
              </span>
            </a>
          </li>
        )}
      </For>
    </ul>
  );
  return (
    <section class="card report-categories">
      <h2>Spending by category</h2>
      <Show when={rows().length} fallback={<p class="note">No spending in this selection.</p>}>
        {list(rows().slice(0, TOP_CATEGORIES))}
        <Show when={rows().length > TOP_CATEGORIES}>
          <details class="report-disclosure">
            <summary>Other categories</summary>
            {list(rows().slice(TOP_CATEGORIES))}
          </details>
        </Show>
      </Show>
    </section>
  );
}

export function ReportPage(props: PageProps & { readonly month?: () => string }) {
  const { app, shown } = props;
  const sel = whileShown(shown, () => {
    const data = app.data.value();
    return (
      data && {
        data,
        member: app.member(),
        theme: app.theme(),
        period: props.month?.() ?? "all",
      }
    );
  });
  const failed = whileShown(shown, app.data.failed);
  const banks = whileShown(shown, app.banks);
  const scope = scopeOf(props);
  return (
    <PageFrame page={props} value={sel} failed={failed}>
      {(sel) => (
        <>
          <Show when={props.month}>
            <AnalyticsMonths
              months={months(sel())}
              month={sel().period}
              allowAll
              choose={(month) => scope.go(month === "all" ? "/year" : monthHref(month))}
            />
          </Show>
          <Show when={sel().member !== "none"} fallback={<p class="note">{"Select a person to see spending."}</p>}>
            <Tiles sel={sel()} />
            <div class="report-overview">
              <Show when={!props.month}>
                <MonthlySection sel={sel()} scope={scope} />
              </Show>
              <ReportCategories sel={sel()} />
              <Show when={props.month}>
                <MonthPaymentsSection sel={sel()} clicked={app.openPayment} />
              </Show>
            </div>
            <section class="report-breakdowns">
              <h2>Breakdowns</h2>
              <div class="card report-list">
                <Show when={!props.month}>
                  <Breakdown title="Monthly details" scope={scope}>
                    {() => <MonthCards sel={sel()} />}
                  </Breakdown>
                </Show>
                <Breakdown title="Category trends and places" scope={scope}>
                  {(detail) => <CategoriesSection sel={sel()} scope={detail} />}
                </Breakdown>
                <Breakdown title="Where the money went" scope={scope}>
                  {(detail) => <FlowSection sel={sel()} scope={detail} />}
                </Breakdown>
                <Show when={MEMBER_IDS.length > 1}>
                  <Breakdown title="Spending and transfers by person" scope={scope}>
                    {(detail) => <PairSection sel={sel()} scope={detail} />}
                  </Breakdown>
                </Show>
                <Breakdown title="Income" scope={scope}>
                  {(detail) => <IncomeSection sel={sel()} scope={detail} monthlyCard={!props.month} />}
                </Breakdown>
                <Breakdown title="Spending map" scope={scope}>
                  {(detail) => <MapSection sel={sel()} scope={detail} />}
                </Breakdown>
                <Show when={!props.month}>
                  <SubscriptionsSection sel={sel()} />
                  <AccountsSection data={sel().data} refreshFailed={refreshFailed(banks())} />
                </Show>
              </div>
            </section>
          </Show>
          <Tip />
        </>
      )}
    </PageFrame>
  );
}
