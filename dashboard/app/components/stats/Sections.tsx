import { PRIMARY_ID, SECONDARY_ID, ownerStyleKey } from "../../domain/Identity.ts";
import { memberLabels } from "#domain/MemberLabels.ts";
// The sections Yearly stats and the month page share, with the ids, classes and markup app.html had.
import { type Accessor, createMemo, createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { MonthPicker } from "../Shell.tsx";
import { Dual, DualText } from "../Amount.tsx";
import { categoryColor } from "#domain/categories.ts";
import type { DashboardData, Transaction } from "#domain/contracts.ts";
import { amount, dateFormat, type Amount } from "#domain/format.ts";
import {
  chart,
  type ChartArgs,
  DrawButterfly,
  DrawFlow,
  DrawIncome,
  DrawIncomeMonthly,
  DrawMap,
  DrawMonthly,
  DrawPair,
  DrawSpark,
  DrawWhoMonthly,
} from "../charts/mounts.ts";
import { monthRows, pairFlows } from "../charts/charts.ts";
import { groupParts, placesOf } from "../charts/map.ts";
import { categoryHref, monthHref } from "../../routes.ts";
import {
  dayName,
  groupOf,
  groupsBy,
  groupVar,
  income,
  type Merchant,
  merchantsOf,
  MEMBERS,
  months,
  monthShort,
  reportActivity,
  scoped,
  type Selection,
  spend,
  STAT_GROUPS,
  sum,
} from "./data.ts";

/** What every section of a page needs besides its selection: whether the page shows, and how to open a chart's link. */
export interface PageScope {
  readonly shown: Accessor<boolean>;
  readonly go: (href: string) => void;
}

export const chartArgs = (sel: Selection, category = "", place = ""): ChartArgs => ({ ...sel, category, place });

/** A lead is a plain sentence or one with amounts in it. */
export type Lead = string | ReadonlyArray<string | Amount>;
const LeadText = (props: { readonly lead: Lead }) => {
  const lead = createMemo(() => props.lead);
  return <>{typeof lead() === "string" ? (lead() as string) : <DualText parts={lead() as ReadonlyArray<string | Amount>} />}</>;
};

export const Head = (props: { readonly title: string; readonly lead: Lead | null; readonly leadId?: string }) => {
  const shown = createMemo(() => props.lead !== null);
  return (
    <div class="head">
      <h2>{props.title}</h2>
      <Show when={shown()}>
        <p class="lead" id={props.leadId}>
          <LeadText lead={props.lead!} />
        </p>
      </Show>
    </div>
  );
};

export const Legend = (props: { readonly items: ReadonlyArray<readonly [string, string, string?]>; readonly id?: string }) => (
  <div class="legend" id={props.id}>
    <For each={props.items} keyed={false}>
      {(item) => (
        <span>
          <i class="sw" style={`background:${item()[0]}${item()[2] ?? ""}`} />
          {item()[1]}
        </span>
      )}
    </For>
  </div>
);

export const WHO_LEGEND = {
  [PRIMARY_ID]: ["var(--member1)", memberLabels.member1],
  [SECONDARY_ID]: ["var(--member2)", memberLabels.member2],
  joint: ["var(--joint)", "Joint account"],
} as const;

/* ---------- logos ---------- */
// Every fill token in src/app.html has a matching --x-ink text colour that clears 4.5:1 on it: white on the fills
// dark enough for white, near-black on the rest. A monogram's letters follow its fill.
const inkVar = (fill: string) => (fill.startsWith("var(--") ? fill.replace(/\)$/, "-ink)") : "#000000");
const initials = (name: string) =>
  name
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase() || "•";
const Monogram = (props: { readonly name: string; readonly color: string; readonly hidden?: boolean }) => (
  <div class="mono-logo" style={{ background: props.color, color: inkVar(props.color) }} aria-hidden={props.hidden ? "true" : undefined}>
    {initials(props.name)}
  </div>
);

export const Logo = (props: {
  readonly data: DashboardData;
  readonly brand: string;
  readonly domain: string;
  readonly base: string;
  readonly hidden?: boolean;
}) => {
  const src = createMemo(() => props.data.logos[props.domain]);
  return (
    <Show when={src()} fallback={<Monogram name={props.brand} color={props.base} hidden={props.hidden ?? false} />}>
      <img class="logo" src={src()} alt="" aria-hidden={props.hidden ? "true" : undefined} />
    </Show>
  );
};

export const MerchantCells = (props: {
  readonly data: DashboardData;
  readonly m: Merchant;
  readonly showShare?: boolean;
  readonly total: number;
  readonly color: string;
  readonly base: string;
}) => (
  <>
    <Logo data={props.data} brand={props.m.b} domain={props.m.domain} base={props.base} />
    <div>
      <div class="nm">{props.m.b}</div>
      <div class="st">
        <Show when={props.showShare} fallback={<DualText parts={[`${props.m.n}× · avg `, amount(props.m.t / (props.m.n || 1), 2)]} />}>
          {Math.round((props.m.t / props.total) * 100)}% · {props.m.n === 1 ? "1 payment" : `${props.m.n} payments`}
          <Show when={props.m.n > 1}>
            <DualText parts={[" · avg ", amount(props.m.t / props.m.n, 2)]} />
          </Show>
        </Show>
      </div>
    </div>
    <div class="tt">
      <Dual a={amount(props.m.t)} />
    </div>
    <div class="share">
      <i style={{ width: Math.min(100, (props.m.t / props.total) * 100) + "%", background: props.color }} />
    </div>
  </>
);

const newestFirst = (a: Transaction, b: Transaction) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.amount - b.amount);

/* Expense rows grouped under headers, newest group first; each row shows the spend (refunds as negative, in green). */
export const PaymentList = (props: {
  readonly data: DashboardData;
  readonly xs: ReadonlyArray<Transaction>;
  readonly keyOf: (t: Transaction) => string;
  readonly headOf: (key: string) => string;
  readonly hideHead?: boolean;
  readonly subOf: (t: Transaction) => string;
  readonly clicked: (id: string) => void;
}) => {
  const groups = createMemo(() => groupsBy(props.xs, props.keyOf).sort((a, b) => (a[0] < b[0] ? 1 : -1)));
  return (
    <Show when={groups().length} fallback={<p class="note">No payments in this selection.</p>}>
      <For each={groups()} keyed={([key]) => key}>
        {(group) => {
          const rows = createMemo(() => group()[1].slice().sort(newestFirst));
          return (
            <div>
              <Show when={!props.hideHead}>
                <div class="phead">
                  <b>{props.headOf(group()[0])}</b>
                  <span>
                    <Dual a={amount(-sum(group()[1]), 2)} />
                  </span>
                </div>
              </Show>
              <div class="merchants">
                <For each={rows()}>
                  {(t) => {
                    const cells = () => (
                      <>
                        <Logo data={props.data} brand={t.brand} domain={t.domain} base={groupVar(groupOf(t.category))} />
                        <div>
                          <div class="nm">{t.brand}</div>
                          <div class="st">{props.subOf(t)}</div>
                        </div>
                        <div class={t.amount > 0 ? "tt pos" : "tt"}>
                          <Dual a={amount(-t.amount, 2)} />
                        </div>
                      </>
                    );
                    const title = t.note && t.confidence === "low" ? t.note : undefined;
                    // Spending rows open the payment's details in the editor.
                    return t.flow === "expense" ? (
                      <button class="m" type="button" title={title} onClick={() => props.clicked(t.id)}>
                        {cells()}
                      </button>
                    ) : (
                      <div class="m" title={title}>
                        {cells()}
                      </div>
                    );
                  }}
                </For>
              </div>
            </div>
          );
        }}
      </For>
    </Show>
  );
};

/* ---------- tiles ---------- */
const Tile = (props: {
  readonly cls: string;
  readonly k: string;
  readonly v: Amount | string;
  readonly vcls?: string;
  readonly hint: JSX.Element;
}) => (
  <div class={"card tile" + (props.cls ? " " + props.cls : "")}>
    <div class="k">{props.k}</div>
    <div class={"v" + (props.vcls ? " " + props.vcls : "")}>
      <DualText parts={[props.v]} />
    </div>
    <div class="h">{props.hint}</div>
  </div>
);

export const Tiles = (props: { readonly sel: Selection }) => {
  const t = createMemo(() => {
    const sel = props.sel;
    const xs = scoped(sel);
    const inc = income(xs),
      sp = spend(xs),
      net = inc - sp;
    const spentMonths = (ys: ReadonlyArray<Transaction>) =>
      new Set(ys.filter((t) => t.flow === "expense").map((t) => t.date.slice(0, 7))).size || 1;
    let spending: ReadonlyArray<string | Amount>;
    if (sel.period === "all") spending = [amount(sp / spentMonths(xs)), " a month on average"];
    else {
      const yr = scoped(sel, true),
        avg = spend(yr) / spentMonths(yr),
        d = sp - avg;
      spending = [d > 0 ? "+" : d < 0 ? "−" : "", amount(Math.abs(d)), " vs monthly avg"];
    }
    return { inc, sp, net, spending, ...reportActivity(xs) };
  });
  return (
    <section class="tiles" id="tiles" data-views="home month">
      <Tile
        cls="hero"
        k="Saved"
        v={amount(t().net)}
        hint={<span>{t().net >= 0 ? `${Math.round((t().net / (t().inc || 1)) * 100)}% of income kept` : "spent more than came in"}</span>}
        vcls={t().net >= 0 ? "pos" : "neg"}
      />
      <Tile
        cls=""
        k="Income"
        v={amount(t().inc)}
        hint={t().gifts ? "Includes wedding gifts" : `${t().deposits} ${t().deposits === 1 ? "deposit" : "deposits"}`}
      />
      <Tile cls="" k="Spending" v={amount(t().sp)} hint={<DualText parts={t().spending} />} />
      <Show
        when={t().hasWedding}
        fallback={<Tile cls="" k="Payments" v={String(t().payments)} hint={`${t().places} ${t().places === 1 ? "place" : "places"}`} />}
      >
        <Tile
          cls=""
          k="Wedding"
          v={amount(t().gifts - t().cost)}
          hint={<DualText parts={[amount(t().gifts), " gifts − ", amount(t().cost), " costs"]} />}
          vcls={t().gifts - t().cost >= 0 ? "pos" : "neg"}
        />
      </Show>
    </section>
  );
};

/* ---------- money flow ---------- */
export const FlowSection = (props: { readonly sel: Selection; readonly scope: PageScope }) => (
  <section data-views="home month">
    <div class="card">
      <div id="flow" ref={chart(DrawFlow, props.scope.shown, () => chartArgs(props.sel), props.scope.go)} />
    </div>
  </section>
);

/* ---------- Member A and Member B ---------- */
const PairSentence = (props: { readonly sel: Selection }) => {
  const s = createMemo(() => {
    const { edges, intoJoint, via } = pairFlows(props.sel);
    const mo = edges.get(`${PRIMARY_ID}>${SECONDARY_ID}`)?.v || 0,
      om = edges.get(`${SECONDARY_ID}>${PRIMARY_ID}`)?.v || 0;
    return { mo, om, intoJoint, via };
  });
  // app.html appended ". " and the next sentence as separate text nodes, which shape slightly differently from one
  // merged node, so a span keeps them apart.
  return (
    <p class="sentence" id="pair-sentence">
      {!s().mo && !s().om ? (
        `No money moved between ${memberLabels.member1} and ${memberLabels.member2} in this selection.`
      ) : (
        <>
          {`${memberLabels.member1} sent ${memberLabels.member2} `}
          <b>
            <Dual a={amount(s().mo)} />
          </b>
          {` and ${memberLabels.member2} sent ${memberLabels.member1} `}
          <b>
            <Dual a={amount(s().om)} />
          </b>
          {". "}
          <span>{s().mo >= s().om ? `Net to ${memberLabels.member2}: ` : `Net to ${memberLabels.member1}: `}</span>
          <b>
            <Dual a={amount(Math.abs(s().mo - s().om))} />
          </b>
          {"."}
          {Math.abs(s().via) > 0.5 ? (
            <span>
              <DualText
                parts={[
                  ` This includes `,
                  amount(Math.abs(s().via)),
                  ` from ${s().via > 0 ? memberLabels.member1 : memberLabels.member2} putting more into the joint account (`,
                  amount(s().intoJoint[PRIMARY_ID]),
                  " vs ",
                  amount(s().intoJoint[SECONDARY_ID]),
                  ", shared half and half).",
                ]}
              />
            </span>
          ) : null}
        </>
      )}
    </p>
  );
};

export const PairSection = (props: { readonly sel: Selection; readonly scope: PageScope }) => {
  const args = () => chartArgs(props.sel);
  const all = () => props.sel.period === "all";
  return (
    <section data-views="home month">
      <div class="two">
        <div class="card">
          {all() ? <h3>Transfers</h3> : <PairSentence sel={props.sel} />}
          <div id="pair" ref={chart(DrawPair, props.scope.shown, args, props.scope.go)} />
        </div>
        <div class="card">
          <Legend
            items={[
              ["var(--member1)", `${memberLabels.member1} paid`],
              ["var(--member2)", `${memberLabels.member2} paid`],
              ["var(--joint)", "Joint account"],
            ]}
          />
          <div id="butterfly" ref={chart(DrawButterfly, props.scope.shown, args, props.scope.go)} />
        </div>
      </div>
      <div class="card" style="margin-top:12px">
        <h3>Monthly spending by person</h3>
        <Legend items={[...Object.values(WHO_LEGEND), ["var(--fg)", "Wedding part", ";opacity:.25"]]} />
        <div id="who-monthly" ref={chart(DrawWhoMonthly, props.scope.shown, args, props.scope.go)} />
      </div>
    </section>
  );
};

/* ---------- months ---------- */
export const MonthlySection = (props: { readonly sel: Selection; readonly scope: PageScope }) => {
  const legend = createMemo(() => {
    const rows = monthRows(props.sel);
    return STAT_GROUPS.filter((group) => rows.some((row) => row.groups.some((part) => part.g === group && part.v > 0.5))).map(
      (group) => [groupVar(group), group.name] as const,
    );
  });
  return (
    <section class="card year-monthly">
      <div class="analytics-chart-head">
        <h2>Spending by month</h2>
        <MonthPicker months={months(props.sel)} choose={(month) => props.scope.go(monthHref(month))} />
      </div>
      <Show when={legend().length} fallback={<p class="note">No spending in this selection.</p>}>
        <div id="monthly" ref={chart(DrawMonthly, props.scope.shown, () => chartArgs(props.sel), props.scope.go)} />
        <Legend items={legend()} id="group-legend" />
      </Show>
    </section>
  );
};

export const MonthCards = (props: { readonly sel: Selection }) => {
  const stats = createMemo(() => {
    const sel = props.sel;
    const rows = monthRows(sel);
    const positive = rows.filter((r) => r.total > 0);
    const avg = positive.length ? positive.reduce((a, r) => a + r.total, 0) / positive.length : 0;
    const incByMonth = new Map<string, number>();
    for (const t of scoped(sel, true))
      if (t.flow === "income") incByMonth.set(t.date.slice(0, 7), (incByMonth.get(t.date.slice(0, 7)) ?? 0) + t.amount);
    return { rows: rows.filter((r) => r.total > 0.5), avg, incByMonth };
  });
  const color = (c: string) => categoryColor(c, props.sel.theme);
  return (
    <div class="months" id="months">
      <For each={stats().rows} keyed={(r) => r.m} fallback={<p class="note">No monthly spending in this selection.</p>}>
        {(r) => {
          const diff = () => r().total - stats().avg;
          return (
            <a class="card month" href={monthHref(r().m)}>
              <div class="top">
                <span class="name">{monthShort(r().m, "long")}</span>
                <span class="total">
                  <Dual a={amount(r().total)} />
                </span>
              </div>
              <div class="sub">
                <span class={diff() > 0 ? "neg" : "pos"}>
                  <DualText parts={[diff() > 0 ? "+" : "−", amount(Math.abs(diff())), " vs average"]} />
                </span>
                <span class="num">
                  <DualText parts={["income ", amount(stats().incByMonth.get(r().m) || 0)]} />
                </span>
              </div>
              <div class="segbar">
                <For each={r().groups.filter((p) => p.v > 0.5)}>
                  {(p) => <i style={{ flex: String(p.v), background: groupVar(p.g) }} title={p.g.name} />}
                </For>
              </div>
              <div class="rows">
                <For each={r().cats.slice(0, 5)}>
                  {([cat, v]) => (
                    <div class="r">
                      <i class="sw" style={{ background: color(cat) }} />
                      <span class="label">{cat}</span>
                      <span class="val">
                        <Dual a={amount(v)} />
                      </span>
                      <div class="minibar">
                        <i style={{ width: Math.min(100, (v / r().total) * 100) + "%", background: color(cat) }} />
                      </div>
                    </div>
                  )}
                </For>
                {r().cats.length > 5 ? (
                  <div class="more">
                    <DualText
                      parts={[
                        `+ ${r().cats.length - 5} more categories, `,
                        amount(
                          r()
                            .cats.slice(5)
                            .reduce((a, d) => a + d[1], 0),
                        ),
                      ]}
                    />
                  </div>
                ) : null}
              </div>
            </a>
          );
        }}
      </For>
    </div>
  );
};

/* ---------- categories with merchants ---------- */
const ONE_OFF = new Set(["Wedding"]); // a monthly average means nothing for these

interface CategoryRow {
  readonly c: string;
  readonly v: ReadonlyArray<Transaction>;
  readonly t: number;
}

const CategoryCard = (props: {
  readonly d: CategoryRow;
  readonly sel: Selection;
  readonly total: number;
  readonly exYear: ReadonlyArray<Transaction>;
  readonly scope: PageScope;
}) => {
  const card = createMemo(() => {
    const { d, sel } = props;
    const MONTHS = months(sel);
    const color = categoryColor(d.c, sel.theme),
      base = groupVar(groupOf(d.c));
    // Headline is the monthly figure: the average across the year, or the chosen month against that average.
    const per = new Map<string, number>();
    for (const t of props.exYear) if (t.category === d.c) per.set(t.date.slice(0, 7), (per.get(t.date.slice(0, 7)) ?? 0) - t.amount);
    const avg = MONTHS.reduce((a, m) => a + (per.get(m) || 0), 0) / MONTHS.length,
      n = d.v.filter((t) => t.amount < 0).length;
    const share = Math.round((d.t / props.total) * 100);
    const payments = n === 1 ? "1 payment" : `${n} payments`;
    let big: Amount, small: string | null, meta: ReadonlyArray<string | Amount>;
    if (ONE_OFF.has(d.c)) {
      big = amount(d.t);
      small = null;
      meta = [`${share}% of spending · ${payments}`];
    } else if (sel.period === "all") {
      big = amount(avg);
      small = " a month";
      meta = [amount(d.t), ` in total · ${share}% of spending · ${payments}`];
    } else {
      const diff = d.t - avg;
      big = amount(d.t);
      small = " this month";
      meta =
        Math.abs(diff) < 1
          ? ["about the ", amount(avg), ` average · ${payments}`]
          : [diff > 0 ? "+" : "−", amount(Math.abs(diff)), " vs the ", amount(avg), ` average · ${payments}`];
    }
    const merchants = merchantsOf(d.v);
    return { MONTHS, color, base, big, small, meta, merchants };
  });
  const href = () => categoryHref(props.d.c, props.sel.period);
  return (
    <div class="card cat">
      <div class="title">
        <i class="sw" style={{ background: card().color }} />
        <a href={href()}>{props.d.c}</a>
      </div>
      <div class="amount">
        <Dual a={card().big} />
        {card().small === null ? null : <small>{card().small}</small>}
      </div>
      <div class="meta">
        <DualText parts={card().meta} />
      </div>
      <div class="spark" ref={chart(DrawSpark, props.scope.shown, () => chartArgs(props.sel, props.d.c), props.scope.go)} />
      <div class="spark-m">
        <For each={card().MONTHS}>{(m) => <span class={props.sel.period === m ? "on" : undefined}>{monthShort(m).slice(0, 1)}</span>}</For>
      </div>
      <div class="merchants">
        <For each={card().merchants.slice(0, 6)} keyed={(m) => m.b}>
          {(m) => (
            <div class="m">
              <MerchantCells data={props.sel.data} m={m()} total={props.d.t} color={card().color} base={card().base} />
            </div>
          )}
        </For>
      </div>
      <a class="more" href={href()}>
        {card().merchants.length > 6 ? (
          <DualText
            parts={[
              `+ ${card().merchants.length - 6} more places, `,
              amount(
                card()
                  .merchants.slice(6)
                  .reduce((a, m) => a + m.t, 0),
              ),
              " →",
            ]}
          />
        ) : props.d.v.length === 1 ? (
          "View payment →"
        ) : (
          `All ${props.d.v.length} payments →`
        )}
      </a>
    </div>
  );
};

export function categoryRows(sel: Selection) {
  const ex = scoped(sel).filter((t) => t.flow === "expense");
  return groupsBy(ex, (t) => t.category)
    .map(([c, v]) => ({ c, v, t: -sum(v) }))
    .filter((d) => d.t > 0.5)
    .sort((a, b) => b.t - a.t);
}

export const CategoriesSection = (props: { readonly sel: Selection; readonly scope: PageScope; readonly limit?: number | undefined }) => {
  const stats = createMemo(() => {
    const sel = props.sel;
    const exYear = scoped(sel, true).filter((t) => t.flow === "expense");
    return { exYear, total: spend(scoped(sel)) || 1, cats: categoryRows(sel) };
  });
  return (
    <section data-views="home month">
      <div class="cats" id="cats">
        <For each={stats().cats} keyed={(d) => d.c} fallback={<p class="note">No spending in this selection.</p>}>
          {(d) => <CategoryCard d={d()} sel={props.sel} total={stats().total} exYear={stats().exYear} scope={props.scope} />}
        </For>
      </div>
    </section>
  );
};

/* ---------- map ---------- */
export const MapSection = (props: { readonly sel: Selection; readonly scope: PageScope }) => {
  const m = createMemo(() => {
    const args = chartArgs(props.sel);
    const { located, places } = placesOf(args);
    const legend = groupParts(
      located.reduce((by, t) => by.set(t.category, (by.get(t.category) ?? 0) - t.amount), new Map<string, number>()),
    );
    return { located, places, legend: legend.map(([g]) => [groupVar(g), g.name] as const) };
  });
  return (
    <section data-views="home month">
      <p id="map-lead" class="lead">
        <DualText
          parts={[
            amount(-sum(m().located)),
            " of ",
            amount(spend(scoped(props.sel))),
            ` mapped · ${m().places.length} ${m().places.length === 1 ? "place" : "places"}`,
          ]}
        />
      </p>
      <div class="card">
        <Legend items={m().legend} id="map-legend" />
        <div
          class="map"
          id="map"
          role="region"
          aria-label="Map of spending by place"
          ref={chart(DrawMap, props.scope.shown, () => chartArgs(props.sel), props.scope.go)}
        />
        <p class="map-note">Circle size shows spending. Dashed locations are approximate.</p>
      </div>
    </section>
  );
};

const shortMonth = dateFormat({ month: "short" });
const fmt = (d: string) => shortMonth(new Date(d + "T00:00:00"));

/* ---------- subscriptions (found by the pipeline: steady monthly charges) ---------- */
export const SubscriptionsSection = (props: { readonly sel: Selection }) => {
  const subs = createMemo(() =>
    props.sel.data.model.subscriptions.filter((x) => props.sel.member === "all" || x.owner === props.sel.member),
  );
  const lead = createMemo((): Lead => {
    const active = subs().filter((x) => x.active),
      month = active.reduce((a, x) => a + x.amount, 0);
    return active.length
      ? [`${active.length} active, `, amount(month, 2), "/mo · ~", amount(month * 12), "/yr"]
      : "No active subscriptions found.";
  });
  return (
    <details class="report-disclosure">
      <summary>
        <span>
          Subscriptions
          <span class="lead" id="subs-lead">
            <LeadText lead={lead()} />
          </span>
        </span>
      </summary>
      <div class="allm" id="subs">
        <For each={subs()} fallback={<p class="note">No subscriptions in this selection.</p>}>
          {(x) => {
            const what: ReadonlyArray<string | Amount> = x.plan
              ? [`${x.plan.name}, our ${x.plan.seats} of ${x.plan.of} seats of `, amount(x.plan.billed, 2)]
              : x.seats > 1
                ? [`${x.seats} × `, amount(x.amount / x.seats, 2)]
                : [x.category];
            return (
              <div class="m" style={x.active ? undefined : "opacity: 0.5;"} title={`${x.charges} charges in total`}>
                <Logo data={props.sel.data} brand={x.brand} domain={x.domain} base={groupVar(groupOf(x.category))} />
                <div>
                  <div class="nm">{x.brand}</div>
                  <div class="st">
                    <DualText
                      parts={[...what, ` · ${MEMBERS[x.owner]} · ${x.active ? "since " + fmt(x.first) : "ended " + fmt(x.last)}`]}
                    />
                  </div>
                </div>
                <div class="tt">
                  <DualText parts={[amount(x.amount, 2), "/mo"]} />
                </div>
              </div>
            );
          }}
        </For>
      </div>
    </details>
  );
};

/* ---------- month page ---------- */
const RECENT_PAYMENTS = 4;
export const MonthPaymentsSection = (props: { readonly sel: Selection; readonly clicked: (id: string) => void }) => {
  const payments = createMemo(() =>
    scoped(props.sel)
      .filter((t) => t.flow === "expense")
      .sort(newestFirst),
  );
  const [expandedMonth, setExpandedMonth] = createSignal("");
  const expanded = () => expandedMonth() === props.sel.period;
  return (
    <section class="card month-payments">
      <h2>{expanded() ? "All payments" : "Recent payments"}</h2>
      <div class="plist" id="m-payments">
        <PaymentList
          data={props.sel.data}
          xs={expanded() ? payments() : payments().slice(0, RECENT_PAYMENTS)}
          keyOf={(t) => (expanded() ? t.date : "recent")}
          hideHead={!expanded()}
          headOf={dayName}
          subOf={(t) =>
            `${expanded() ? "" : dayName(t.date) + " · "}${t.category} · ${MEMBERS[t.owner]}${t.paid ? ` · paid ${dayName(t.paid)}` : ""}`
          }
          clicked={props.clicked}
        />
      </div>
      <Show when={payments().length > RECENT_PAYMENTS}>
        <button
          type="button"
          class="history-more"
          aria-controls="m-payments"
          aria-expanded={expanded() ? "true" : "false"}
          onClick={() => setExpandedMonth(expanded() ? "" : props.sel.period)}
        >
          {expanded() ? "Show fewer payments" : `Show all ${payments().length} payments`}
        </button>
      </Show>
    </section>
  );
};

/* ---------- income ---------- */
export const IncomeSection = (props: { readonly sel: Selection; readonly scope: PageScope; readonly monthlyCard: boolean }) => {
  const args = () => chartArgs(props.sel);
  return (
    <section data-views="home month">
      {props.monthlyCard ? (
        <div class="card" data-views="home" style="margin-bottom:12px">
          <Legend
            items={[
              ["var(--member1)", memberLabels.member1],
              ["var(--member2)", memberLabels.member2],
              ["var(--joint)", "Joint"],
              ["var(--g8)", "Wedding gifts", ";opacity:.35"],
            ]}
          />
          <div id="income-monthly" ref={chart(DrawIncomeMonthly, props.scope.shown, args, props.scope.go)} />
        </div>
      ) : null}
      <div class="card">
        <div id="income" ref={chart(DrawIncome, props.scope.shown, args, props.scope.go)} />
      </div>
    </section>
  );
};

/* ---------- accounts ---------- */
const checkedTime = dateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Helsinki" });
/** When the banks were last read, and the names of the feeds whose last read failed. */
export const feedsChecked = (data: DashboardData) => ({
  checked: data.checkedAt ? `Banks checked ${checkedTime(new Date(data.checkedAt))}.` : "Waiting for the first bank update.",
  failed: data.feeds.filter((feed) => feed.error).map(({ feed }) => data.model.accounts[feed]?.label ?? feed),
});
const feedStatus = (data: DashboardData, refreshFailed: boolean) => {
  if (refreshFailed) return "Bank refresh failed. The latest saved data is shown.";
  const { checked, failed } = feedsChecked(data);
  return failed.length ? `${checked} Check ${failed.join(", ")}.` : checked;
};

export const AccountsSection = (props: { readonly data: DashboardData; readonly refreshFailed: boolean }) => (
  <details class="report-disclosure">
    <summary>
      <span>
        Accounts
        <span class="lead" id="feed-status">
          {feedStatus(props.data, props.refreshFailed)}
        </span>
      </span>
    </summary>
    <div class="accts" id="accounts">
      <For each={groupsBy(Object.values(props.data.model.accounts), (account) => account.owner)} keyed={([owner]) => owner}>
        {(group) => (
          <div class="acct-group">
            <h3>{MEMBERS[group()[0]]}</h3>
            <ul role="list">
              <For each={group()[1]}>
                {({ bank, domain }) => (
                  <li>
                    <Logo data={props.data} brand={bank} domain={domain} base={`var(--${ownerStyleKey(group()[0])})`} hidden />
                    {bank}
                  </li>
                )}
              </For>
            </ul>
          </div>
        )}
      </For>
    </div>
  </details>
);

// The tooltip the charts fill while the pointer is over them.
export const Tip = () => <div class="tip" id="tip" role="status" />;
