// Analytics' History: the months up to the selected one, as income and spending totals or one category's spending.
import { createMemo, createSignal, For, Show } from "solid-js";
import { categoryColor } from "#domain/categories.ts";
import type { Transaction } from "#domain/contracts.ts";
import { amount, amountOf, eur, monthLabel, monthName } from "#domain/format.ts";
import { categoryHistory, historyMonths, monthTotals } from "#domain/History.ts";
import type { Member } from "#domain/Member.ts";
import type { Theme } from "#domain/Theme.ts";
import { Dual } from "#components/Amount.tsx";
import { categoryHref, monthHref } from "../routes.ts";

const RECENT = 3;

type HistoryView = "totals" | "categories";

const signed = (value: number) => amountOf((value >= 0.5 ? "+" : "") + eur(value), value);

export function HistorySection(props: {
  readonly txns: ReadonlyArray<Transaction>;
  readonly member: Member;
  readonly theme: Theme;
  readonly today: string;
  readonly months: ReadonlyArray<string>;
  readonly through: string;
  // The selected month's biggest category, which the Categories view opens on.
  readonly topCategory: string | undefined;
}) {
  const [view, setView] = createSignal<HistoryView>("totals");
  const [expanded, setExpanded] = createSignal(false);
  const [picked, setPicked] = createSignal<string | undefined>(undefined);

  const all = createMemo(() => historyMonths(props.months, props.through));
  const shown = createMemo(() => (expanded() ? all() : all().slice(0, RECENT)));
  const label = (month: string) => (month.slice(0, 4) === props.through.slice(0, 4) ? monthName(month) : monthLabel(month));
  const current = props.today.slice(0, 7);

  const totals = createMemo(() => monthTotals(props.txns, props.member, shown(), props.today));
  const categories = createMemo(() => categoryHistory(props.txns, props.member, all(), props.today));
  const category = createMemo(() => {
    const list = categories().categories;
    const choice = picked() ?? props.topCategory;
    return choice !== undefined && list.includes(choice) ? choice : list[0];
  });
  const spends = createMemo(() => {
    const name = category();
    return name === undefined ? [] : categories().of(name).slice(0, shown().length);
  });
  const peak = createMemo(() => Math.max(1, ...spends().map((row) => row.amount)));

  const withData = createMemo(() => new Set(props.txns.map((t) => t.date.slice(0, 7))));
  const MonthCell = (cell: { readonly month: string; readonly href: string }) => (
    <th scope="row">
      <Show when={withData().has(cell.month)} fallback={label(cell.month)}>
        <a href={cell.href}>{label(cell.month)}</a>
      </Show>
      <Show when={cell.month === current}>
        <span class="history-note"> so far</span>
      </Show>
      <Show when={cell.month === props.through}>
        <span class="sr-only">, selected month</span>
      </Show>
    </th>
  );

  return (
    <section class="history" aria-labelledby="history-title">
      <div class="head history-head">
        <h2 id="history-title">History</h2>
        <a class="history-year" id="history-year" href="/year">
          Yearly report
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M7 17 17 7M8 7h9v9" />
          </svg>
        </a>
      </div>
      <div class="history-views" role="group" aria-label="History view">
        <button type="button" aria-pressed={view() === "totals" ? "true" : "false"} onClick={() => setView("totals")}>
          Monthly totals
        </button>
        <button type="button" aria-pressed={view() === "categories" ? "true" : "false"} onClick={() => setView("categories")}>
          Categories
        </button>
      </div>
      <div class="card history-card">
        <Show
          when={view() === "totals"}
          fallback={
            <Show when={category()} fallback={<p class="note">No spending recorded in these months.</p>}>
              {(name) => (
                <>
                  <div class="history-picker">
                    <label for="history-category">Category</label>
                    <select id="history-category" onChange={(event) => setPicked(event.currentTarget.value)}>
                      <For each={categories().categories} keyed={(c) => c}>
                        {(c) => (
                          <option value={c()} selected={c() === name()}>
                            {c()}
                          </option>
                        )}
                      </For>
                    </select>
                  </div>
                  <table class="history-table" id="history-table">
                    <caption class="sr-only">{name()} spending by month</caption>
                    <thead>
                      <tr>
                        <th scope="col">Month</th>
                        <th scope="col">Spent</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={spends()} keyed={(row) => row.month}>
                        {(row) => (
                          <tr class={row().month === props.through ? "here" : undefined}>
                            <MonthCell month={row().month} href={categoryHref(name(), row().month)} />
                            <td>
                              <div class="history-spend">
                                <span class="history-bar" aria-hidden="true">
                                  <i
                                    style={{
                                      width: `${Math.max(0, (row().amount / peak()) * 100)}%`,
                                      background: categoryColor(name(), props.theme),
                                    }}
                                  />
                                </span>
                                <Dual a={amount(row().amount)} />
                              </div>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                  <a class="history-all" href={categoryHref(name())}>
                    Every month of {name()} →
                  </a>
                </>
              )}
            </Show>
          }
        >
          <table class="history-table" id="history-table">
            <caption class="sr-only">Earned, spent and net by month</caption>
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col">Earned</th>
                <th scope="col">Spent</th>
                <th scope="col">Net</th>
              </tr>
            </thead>
            <tbody>
              <For each={totals()} keyed={(row) => row.month}>
                {(row) => {
                  // Whole euros, so Net is what the row's Earned minus Spent reads.
                  const net = () => Math.round(row().earned) - Math.round(row().spent);
                  return (
                    <tr class={row().month === props.through ? "here" : undefined}>
                      <MonthCell month={row().month} href={monthHref(row().month)} />
                      <td>
                        <Dual a={amount(row().earned)} />
                      </td>
                      <td>
                        <Dual a={amount(row().spent)} />
                      </td>
                      <td class={net() >= 0.5 ? "pos" : net() <= -0.5 ? "neg" : undefined}>
                        <Dual a={signed(net())} />
                      </td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </Show>
        <Show when={all().length > RECENT}>
          <button
            type="button"
            class="history-more"
            aria-expanded={expanded() ? "true" : "false"}
            aria-controls="history-table"
            onClick={() => setExpanded(!expanded())}
          >
            {expanded() ? "Fewer months" : `Earlier months (${all().length - RECENT})`}
          </button>
        </Show>
      </div>
    </section>
  );
}
