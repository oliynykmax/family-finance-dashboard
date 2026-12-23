import { memberLabels } from "#domain/MemberLabels.ts";
import { createMemo, createSignal, For, Show } from "solid-js";
import { categoryColor } from "#domain/categories.ts";
import { amount } from "#domain/format.ts";
import { Dual, DualText } from "#components/Amount.tsx";
import { AnalyticsMonths } from "#components/Shell.tsx";
import { chart, DrawCategoryTrend } from "#components/charts/mounts.ts";
import {
  accountLabel,
  dayName,
  groupOf,
  groupVar,
  MEMBERS,
  WHO,
  merchantsOf,
  months,
  monthShort,
  scoped,
  spend,
  sum,
} from "#components/stats/data.ts";
import { chartArgs, Legend, MerchantCells, PaymentList, Tip, WHO_LEGEND } from "#components/stats/Sections.tsx";
import { categoryHref } from "../../routes.ts";
import { PageFrame, type PageProps, scopeOf, whileShown } from "../frame.tsx";
import { categorySummary } from "./summary.ts";

export interface CategoryView {
  readonly category: string;
  readonly month: string;
  readonly place: string;
}

const TOP_PLACES = 4;

export function CategoryPage(props: PageProps & { readonly page: () => CategoryView }) {
  const { app, shown } = props;
  const value = whileShown(shown, () => {
    const data = app.data.value();
    const { category, month, place } = props.page();
    return data && { sel: { data, member: app.member(), theme: app.theme(), period: month }, category, place };
  });
  const failed = whileShown(shown, app.data.failed);
  const scope = scopeOf(props);

  return (
    <PageFrame page={props} value={value} failed={failed}>
      {(value) => {
        const view = createMemo(() => {
          const { sel, category, place: requested } = value();
          const ex = scoped(sel).filter((t) => t.flow === "expense");
          const xs = ex.filter((t) => t.category === category);
          const merchants = merchantsOf(xs);
          const place = merchants.some((m) => m.b === requested) ? requested : "";
          const payments = place ? xs.filter((t) => t.brand === place) : xs;
          const group = groupOf(category);
          const siblings = [...group.cats, ...sel.data.model.spending.filter((c) => !group.cats.includes(c))]
            .filter((c) => c !== category)
            .map((c) => [c, -sum(ex.filter((t) => t.category === c))] as const)
            .filter(([, v]) => v > 0.5);
          const payers = new Set(
            scoped(sel, true)
              .filter((t) => t.flow === "expense" && t.category === category && t.amount < 0)
              .map((t) => t.owner),
          );
          const legend = WHO.filter((owner) => payers.has(owner)).map((owner) => WHO_LEGEND[owner]);
          // Refund-only places have no bar. Size each bar against the places in the list.
          const listedTotal = merchants.reduce((n, m) => n + m.t, 0);
          const selected = place ? categorySummary(payments) : undefined;
          return {
            merchants,
            place,
            payments,
            selected,
            showPlaces: merchants.length > 0 && xs.length > 1,
            siblings,
            legend,
            listedTotal,
            base: groupVar(group),
            ...categorySummary(xs, spend(ex)),
          };
        });
        const args = () => chartArgs(value().sel, value().category, value().place);
        const [expanded, setExpanded] = createSignal(false);
        const places = createMemo(() => {
          const { merchants, place } = view();
          if (expanded()) return merchants;
          const top = merchants.slice(0, TOP_PLACES);
          const selected = merchants.find((m) => m.b === place);
          return selected && !top.includes(selected) ? [...top.slice(0, TOP_PLACES - 1), selected] : top;
        });
        const picked = (brand: string) => {
          app.router.quiet(categoryHref(value().category, value().sel.period, brand === view().place ? "" : brand));
          const head = document.getElementById("c-pay-head");
          head?.focus({ preventScroll: true });
          head?.scrollIntoView({ block: "start" });
        };
        return (
          <>
            <section data-views="category">
              <AnalyticsMonths
                months={months(value().sel)}
                month={value().sel.period}
                allowAll
                choose={(month) => app.router.quiet(categoryHref(value().category, month, value().place))}
              />
              <Show
                when={value().sel.member !== "none"}
                fallback={<p class="note">{`Select Both, ${memberLabels.member1} or ${memberLabels.member2} to see spending.`}</p>}
              >
                <div class="analytics-summary" aria-live="polite">
                  <strong>
                    <Dual a={amount(view().total, 2)} />
                  </strong>
                  <span>{view().detail}</span>
                </div>
                <div class="category-overview">
                  <Show when={view().legend.length}>
                    <div class="card">
                      <div class="analytics-chart-head">
                        <h2>By month</h2>
                        <Legend items={view().legend} />
                      </div>
                      <div id="c-trend" ref={chart(DrawCategoryTrend, shown, args, scope.go)} />
                    </div>
                  </Show>
                  <Show when={view().showPlaces}>
                    <div class="card category-places">
                      <h2>{view().merchants.length === 1 ? "Place" : "Places"}</h2>
                      <div class="merchants" id="c-merchants">
                        <For each={places()} keyed={(m) => m.b}>
                          {(m) => (
                            <button
                              type="button"
                              class="m"
                              aria-pressed={m().b === view().place ? "true" : "false"}
                              onClick={() => picked(m().b)}
                            >
                              <MerchantCells
                                data={value().sel.data}
                                m={m()}
                                total={view().listedTotal}
                                color={categoryColor(value().category, value().sel.theme)}
                                base={view().base}
                                showShare
                              />
                            </button>
                          )}
                        </For>
                      </div>
                      <Show when={view().merchants.length > TOP_PLACES}>
                        <button
                          class="history-more"
                          type="button"
                          aria-expanded={expanded() ? "true" : "false"}
                          aria-controls="c-merchants"
                          onClick={() => setExpanded(!expanded())}
                        >
                          {expanded() ? "Fewer places" : `All ${view().merchants.length} places`}
                        </button>
                      </Show>
                    </div>
                  </Show>
                </div>
              </Show>
            </section>
            <Show when={value().sel.member !== "none"}>
              <section data-views="category">
                <div class="analytics-chart-head" id="c-pay-head" tabindex="-1">
                  <div>
                    <h2>{view().place ? `Payments at ${view().place}` : "Payments"}</h2>
                    <Show when={view().selected}>
                      {(selected) => (
                        <div class="lead">
                          <DualText parts={[selected().detail + " · ", amount(selected().total, 2)]} />
                        </div>
                      )}
                    </Show>
                  </div>
                  <Show when={view().place}>
                    <button class="clear-place" type="button" onClick={() => picked("")}>
                      All places
                    </button>
                  </Show>
                </div>
                <div class="card plist" id="c-payments">
                  <PaymentList
                    data={value().sel.data}
                    xs={view().payments}
                    hideHead={value().sel.period !== "all"}
                    keyOf={(t) => t.date.slice(0, 7)}
                    headOf={(m) => monthShort(m, "long")}
                    subOf={(t) =>
                      `${t.paid ? `paid ${dayName(t.paid)}, counted in ${monthShort(t.date, "long")}` : dayName(t.date)} · ${MEMBERS[t.owner]} · ${accountLabel(value().sel.data, t)}`
                    }
                    clicked={app.openPayment}
                  />
                </div>
              </section>
              <Show when={view().siblings.length > 0 && value().category} keyed>
                <details class="card report-disclosure" data-views="category">
                  <summary>Other categories</summary>
                  <ul class="month-legend" id="c-siblings" role="list">
                    <For each={view().siblings}>
                      {([c, v]) => (
                        <li>
                          <a href={categoryHref(c, value().sel.period)}>
                            <i style={{ background: categoryColor(c, value().sel.theme) }} />
                            <span class="nm">{c}</span>
                            <span class="num">
                              <Dual a={amount(v)} />
                            </span>
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                </details>
              </Show>
            </Show>
            <Tip />
          </>
        );
      }}
    </PageFrame>
  );
}
