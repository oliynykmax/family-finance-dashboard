import { PRIMARY_ID } from "../domain/Identity.ts";
import { memberLabels } from "#domain/MemberLabels.ts";
import { createMemo, Show } from "solid-js";
import { amount } from "#domain/format.ts";
import { AnalyticsMonths } from "#components/Shell.tsx";
import { Dual } from "#components/Amount.tsx";
import { spendingChartFor } from "#domain/Forecast.ts";
import { monthSpending } from "#domain/Spending.ts";
import { chart, DrawForecast } from "#components/charts/mounts.ts";
import { CategoryDonut } from "#components/Donut.tsx";
import { chartArgs, Tip } from "#components/stats/Sections.tsx";
import { monthShort } from "#components/stats/data.ts";
import { monthsOf, printRoute } from "../routes.ts";
import { PageFrame, type PageProps, scopeOf, whileShown } from "./frame.tsx";
import { HistorySection } from "./HistorySection.tsx";

export function CurrentPage(props: PageProps & { readonly month: () => string }) {
  const { app, shown } = props;
  const current = app.today.slice(0, 7);
  const sel = whileShown(shown, () => {
    const data = app.data.value();
    return data && { data, member: app.member(), theme: app.theme(), period: props.month() };
  });
  const failed = whileShown(shown, app.data.failed);
  const scope = scopeOf(props);
  return (
    <PageFrame page={props} value={sel} failed={failed}>
      {(sel) => {
        const months = createMemo(() => [...monthsOf(sel().data.model).filter((m) => m < current), current]);
        const categories = createMemo(() => monthSpending(sel().data.model.txns, sel().member, sel().period, app.today));
        const series = createMemo(() => spendingChartFor(sel().data, sel().member, sel().period));
        const hasForecast = () => series().cone.length > 1;
        const choose = (month: string | undefined) => {
          if (month) app.router.quiet(month === current ? "/" : printRoute({ _tag: "Current", month }));
        };
        return (
          <>
            <section>
              <AnalyticsMonths months={months()} month={sel().period} choose={choose} />
              <Show
                when={sel().member !== "none"}
                fallback={<p class="note">{`Select ${memberLabels.member1} or ${memberLabels.member2} to see spending.`}</p>}
              >
                <>
                  <div class="analytics-summary">
                    <span>
                      Total spent in {monthShort(sel().period, "long")}{" "}
                      <strong>
                        <Dual a={amount(categories().reduce((sum, row) => sum + row.amount, 0))} />
                      </strong>
                    </span>
                    <Show when={sel().member !== "all"}>
                      <span>{sel().member === PRIMARY_ID ? memberLabels.member1 : memberLabels.member2}</span>
                    </Show>
                  </div>
                  <div class="card">
                    <div class="analytics-chart-head">
                      <h2>Cumulative spending</h2>
                      <div class="analytics-key">
                        <span class="recorded">Recorded</span>
                        <Show when={hasForecast()}>
                          <span class="projected" title="Shading shows the middle 80% of simulations">
                            Forecast (80% range)
                          </span>
                        </Show>
                        <Show when={series().previousActual.length > 0}>
                          <span class="previous">{monthShort(series().previousMonth, "long")}</span>
                        </Show>
                      </div>
                    </div>
                    <div id="current-forecast-chart" ref={chart(DrawForecast, shown, () => chartArgs(sel()), scope.go)} />
                  </div>
                </>
              </Show>
            </section>
            <Show when={sel().member !== "none"}>
              <section>
                <div class="head">
                  <h2>Spending by category</h2>
                </div>
                <Show when={categories().length} fallback={<p class="note">No spending recorded for this month.</p>}>
                  <div class="card">
                    <CategoryDonut rows={categories()} period={sel().period} theme={sel().theme} go={scope.go} />
                  </div>
                </Show>
              </section>
              <HistorySection
                txns={sel().data.model.txns}
                member={sel().member}
                theme={sel().theme}
                today={app.today}
                months={months()}
                through={sel().period}
                topCategory={categories()[0]?.category}
              />
            </Show>
            <Tip />
          </>
        );
      }}
    </PageFrame>
  );
}
