import { reportedValue } from "../../../core/reporting.ts";
import { OWNER_IDS, ownerColor, ownerInk, isOwner, labelFor } from "../../domain/Identity.ts";
import type { JSX } from "@solidjs/web";
import { type Accessor, createEffect, createMemo, createSignal, flush, For, Show } from "solid-js";
import { GROUPS, groupOf } from "#domain/categories.ts";
import type { DashboardData as Data, Transaction } from "#domain/contracts.ts";
import { amount, amountOf, formatAmounts, monthLabel } from "#domain/format.ts";
import { Dual, DualText, joinText } from "#components/Amount.tsx";
import type { Member } from "#domain/Member.ts";
import { PageHeading } from "#components/Shell.tsx";
import { SearchIcon } from "#components/Static.tsx";
import { monthsOf } from "../../routes.ts";
import { type PageProps, whileShown } from "../frame.tsx";
import { Icon, PaymentCircle, type IconName } from "./Icons.tsx";
import {
  accountLabel,
  bankLogoSrc,
  dayLabel,
  daysBefore,
  MEMBERS,
  money,
  paymentOrder,
  transferEndpoints,
  type TransferPair,
  transferPairs,
} from "./payments.ts";

const CHIP_WIDTHS = [112, 96, 110, 146, 136];
const DAYS = [
  [62, 48, 70],
  [55, 66],
  [72, 50, 60, 44],
];

const PlaceholderChips = () => CHIP_WIDTHS.map((width) => <span class="skel skel-chip" style={{ width: width + "px" }} />);

const PlaceholderDays = () =>
  DAYS.map((rows) => (
    <div class="txday">
      <div class="txday-h">
        <span class="skel skel-day" />
      </div>
      {rows.map((width) => (
        <div class="tx">
          <span class="skel skel-avatar" />
          <span>
            <span class="skel skel-line" style={{ width: width + "%" }} />
            <span class="skel skel-line" style={{ width: width - 18 + "%" }} />
          </span>
          <span class="skel skel-amount" />
        </div>
      ))}
    </div>
  ));

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

type Options = ReadonlyArray<readonly [group: string | null, options: ReadonlyArray<readonly [value: string, text: string]>]>;

const TYPES: Readonly<Record<string, (t: Transaction) => boolean>> = {
  spending: (t) => t.flow === "expense" && t.amount < 0,
  refund: (t) => t.flow === "expense" && t.amount > 0,
  income: (t) => t.flow === "income",
  transfer: (t) => t.flow === "transfer",
};

const pairs = (values: ReadonlyArray<string>) => values.map((value) => [value, value] as const);

function chipOptions(data: Data) {
  const rows = data.model.txns.filter((t) => t.flow !== "offset");
  const has = new Set(rows.map((t) => t.category));
  const spent = new Set(rows.filter((t) => t.flow === "expense").map((t) => t.category));
  const categories: Options = [
    ...GROUPS.map((g) => [g.name, pairs(g.cats.filter((c) => has.has(c)))] as const),
    ["Your categories", pairs([...spent].filter((c) => !groupOf(c)).sort())] as const,
    ["Income and transfers", pairs([...has].filter((c) => !spent.has(c)).sort())] as const,
  ].filter(([, options]) => options.length);
  const owners = new Map<string, Array<readonly [string, string]>>();
  for (const [id, account] of Object.entries(data.model.accounts)) {
    const list = owners.get(account.owner) ?? [];
    list.push([id, account.label]);
    owners.set(account.owner, list);
  }
  const accounts: Options = [...owners].map(([owner, list]) => [MEMBERS[owner] || owner, list]);
  const time: Options = [
    [
      null,
      [
        ["7d", "Last 7 days"],
        ["30d", "Last 30 days"],
      ],
    ],
    [
      "Months",
      monthsOf(data.model)
        .toReversed()
        .map((month) => [month, monthLabel(month)] as const),
    ],
  ];
  const deleted = data.model.deleted.length;
  const types: Options = deleted ? [[null, [...TYPE[0][1], ["deleted", `Deleted (${deleted})`]]]] : TYPE;
  return { categories, accounts, time, types };
}

const WHO: Options = [[null, OWNER_IDS.map((id) => [id, labelFor(id)] as const)]];
const TYPE: Options = [
  [
    null,
    [
      ["spending", "Spending"],
      ["refund", "Refunds"],
      ["income", "Income"],
      ["transfer", "Transfers"],
    ],
  ],
];

// A chip shows the option's text and opens a native select laid over it. A value the options no longer have reads as "all".
const known = (options: Options, value: string) => (options.some(([, list]) => list.some(([v]) => v === value)) ? value : "all");

const FilterChip = (props: {
  readonly name: string;
  readonly all: string;
  readonly icon: IconName;
  readonly options: Options;
  readonly value: string;
  readonly changed: (value: string) => void;
}) => {
  const text = () => props.options.flatMap(([, list]) => list).find(([v]) => v === props.value)?.[1] ?? props.all;
  const option = ([v, text]: readonly [string, string]) => (
    <option value={v} selected={v === props.value}>
      {text}
    </option>
  );
  return (
    <label class={props.value !== "all" ? "fchip on" : "fchip"}>
      <span class="fchip-icon">
        <Icon name={props.icon} />
      </span>
      <span class="fchip-text">{text()}</span>
      <Icon name="down" />
      <select
        aria-label={props.name}
        onChange={(event) => {
          const select = event.currentTarget;
          props.changed(select.value);
          flush();
          select.value = props.value;
        }}
      >
        {option(["all", props.all])}
        <For each={props.options}>
          {([group, list]) => (group === null ? list.map(option) : <optgroup label={group}>{list.map(option)}</optgroup>)}
        </For>
      </select>
    </label>
  );
};

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

// Rows drawn per scroll step, rounded up to whole days.
const PAGE = 40;

interface Filters {
  readonly search: string;
  readonly member: Member;
  readonly time: string;
  readonly type: string;
  readonly category: string;
  readonly account: string;
}

interface Chosen {
  readonly search: string;
  readonly time: string;
  readonly type: string;
  readonly category: string;
  readonly account: string;
}

function filtersOf(chosen: Chosen, member: Member, options: ReturnType<typeof chipOptions>): Filters {
  return {
    search: chosen.search.trim().toLowerCase(),
    // Nobody ticked reads as everyone here, as app.html reset it to.
    member: member === "none" ? "all" : member,
    time: known(options.time, chosen.time),
    type: known(options.types, chosen.type),
    category: known(options.categories, chosen.category),
    account: known(options.accounts, chosen.account),
  };
}

const keyOf = (f: Filters) => JSON.stringify([f.search, f.member, f.time, f.type, f.category, f.account]);

// Every payment the filters let through, newest day first, grouped by day. A transfer between two of the family's
// accounts is one row, its sender's, matched by either side's account and found by either side's account or person.
// Within a day known payment times come first, newest on top; otherwise first scanner sighting breaks the tie.
function paymentDays(data: Data, f: Filters, today: string) {
  const from = f.time.endsWith("d") ? daysBefore(today, parseInt(f.time) - 1) : "";
  const deleted = f.type === "deleted";
  const pairs = transferPairs(data.model.txns);
  const seen = new Set<TransferPair>();
  const xs = (deleted ? data.model.deleted : data.model.txns)
    .filter((t) => f.member === "all" || t.owner === f.member)
    // The sender's side stands for the pair, also when Who leaves only the receiver's.
    .flatMap((t) => {
      const pair = pairs.get(t.id);
      if (!pair) return [t];
      if (seen.has(pair)) return [];
      seen.add(pair);
      return [pair.out];
    })
    .filter((t) => {
      const into = pairs.get(t.id)?.in;
      return (
        t.flow !== "offset" &&
        (f.time === "all" || (from ? t.date >= from : t.date.startsWith(f.time))) &&
        (f.type === "all" || deleted || TYPES[f.type](t)) &&
        (f.category === "all" || t.category === f.category) &&
        (f.account === "all" || t.account === f.account || into?.account === f.account) &&
        (!f.search ||
          [
            t.brand,
            t.counterparty,
            t.category,
            accountLabel(data, t),
            MEMBERS[t.owner],
            Math.abs(t.amount).toFixed(2),
            Math.abs(reportedValue(t.amount)).toFixed(2),
            ...(into ? [accountLabel(data, into), MEMBERS[into.owner]] : []),
          ].some((v) => String(v).toLowerCase().includes(f.search)))
      );
    })
    .sort(paymentOrder);
  const days: Array<readonly [string, Array<Transaction>]> = [];
  for (const t of xs) {
    const last = days.at(-1);
    if (last && last[0] === t.date) last[1].push(t);
    else days.push([t.date, [t]]);
  }
  return days;
}

// How many days `steps` scroll steps draw: each step adds whole days until it has drawn PAGE rows.
function shownDays(days: ReadonlyArray<readonly [string, ReadonlyArray<Transaction>]>, steps: number) {
  let shown = 0;
  for (let step = 0; step < steps && shown < days.length; step++) {
    for (let rows = PAGE; shown < days.length && rows > 0;) rows -= days[shown++][1].length;
  }
  return shown;
}

const Badge = (props: { readonly owner: Transaction["owner"] }) => (
  <span class="badge" style={`--c: ${ownerColor(props.owner)}; --c-ink: ${ownerInk(props.owner)};`}>
    {(MEMBERS[props.owner] || "?")[0]}
  </span>
);

const PaymentRow = (props: {
  readonly data: Data;
  readonly t: Transaction;
  readonly masked: boolean;
  readonly clicked: (id: string) => void;
  // Set for a deleted payment, which restores instead of opening the editor.
  readonly restore: ((id: string) => Promise<void>) | undefined;
}) => {
  const t = props.t;
  const logo = bankLogoSrc(props.data, t.account);
  const transfer = t.flow === "transfer";
  const amountClass = transfer ? "mute" : t.amount > 0 ? "pos" : "";
  const editable = t.flow === "expense" || t.flow === "income";
  const kind = transfer ? (t.amount < 0 ? "Transfer out" : "Transfer in") : t.category;
  const displayedAmount = transfer ? amount(Math.abs(t.amount), 2) : amountOf(money(t), t.amount);
  const label = () =>
    `${t.brand}, ${transfer ? formatAmounts(props.masked).eur(Math.abs(t.amount), 2) : formatAmounts(props.masked).mask(t.amount, money(t))}, ${kind}, ${MEMBERS[t.owner]}, ${accountLabel(props.data, t)}${editable ? ". Edit transaction" : ""}`;
  const children = () => (
    <>
      <span class="avatar">
        <PaymentCircle t={t} />
        <Badge owner={t.owner} />
      </span>
      <div>
        <div class="nm">
          <Show when={!props.masked && (props.data.logos[`merchant-logo:${t.merchant}`] || props.data.logos[t.domain])}>
            {(logo) => <img class="payment-merchant-mark" src={logo()} alt="" />}
          </Show>
          <span>{t.brand}</span>
        </div>
        <div class="st">
          {joinText([
            `${kind} | `,
            logo && <img src={logo} alt="" />,
            (props.data.model.accounts[t.account]?.bank || t.account) + (t.pending ? " · pending" : "") + (t.excludedFromAnalytics ? " · Excluded from analytics" : ""),
          ])}
        </div>
      </div>
      <div class={"tt " + amountClass}>
        <Dual a={displayedAmount} />
      </div>
    </>
  );
  const restore = props.restore;
  if (restore) return <DeletedRow t={t} label={label().replace(/\. Edit transaction$/, "")} restore={restore} children={children()} />;
  return editable ? (
    <button class="tx" type="button" aria-label={label()} onClick={() => props.clicked(t.id)}>
      {children()}
    </button>
  ) : (
    <div class="tx" aria-label={label()}>
      {children()}
    </div>
  );
};

// A deleted payment, greyed, with a button that puts it back in every total.
const DeletedRow = (props: {
  readonly t: Transaction;
  readonly label: string;
  readonly restore: (id: string) => Promise<void>;
  readonly children: JSX.Element;
}) => {
  // "busy" while the restore is out; "failed" after one did not save, until the next try.
  const [restoring, setRestoring] = createSignal<"idle" | "busy" | "failed">("idle");
  return (
    <div class="tx deleted" aria-label={props.label}>
      {props.children}
      <button
        class="restore"
        type="button"
        aria-label={`Restore ${props.t.brand}`}
        disabled={restoring() === "busy"}
        onClick={() => {
          setRestoring("busy");
          props.restore(props.t.id).catch(() => setRestoring("failed"));
        }}
      >
        {restoring() === "failed" ? "Try again" : "Restore"}
      </button>
    </div>
  );
};

const TransferRow = (props: { readonly data: Data; readonly pair: TransferPair; readonly masked: boolean }) => {
  const { out, in: into } = props.pair;
  const { from, to } = transferEndpoints(props.data.model.accounts, props.pair);
  const pending = out.pending || into.pending ? " · pending" : "";
  return (
    <div class="tx" aria-label={`Transfer from ${from.full} to ${to.full}, ${formatAmounts(props.masked).eur(-out.amount, 2)}${pending}`}>
      <span class="avatar">
        <PaymentCircle t={out} />
        <Badge owner={out.owner} />
      </span>
      <div>
        <div class="nm" title={`To ${to.full}`}>
          To {to.short}
        </div>
        <div class="st" title={`From ${from.full}${pending}`}>
          From {from.short}
          {pending}
        </div>
      </div>
      <div class="tt mute">
        <Dual a={amount(-out.amount, 2)} />
      </div>
    </div>
  );
};

const PaymentDay = (props: {
  readonly data: Data;
  readonly day: string;
  readonly rows: ReadonlyArray<Transaction>;
  readonly today: string;
  readonly masked: boolean;
  readonly clicked: (id: string) => void;
  readonly restore: ((id: string) => Promise<void>) | undefined;
}) => {
  const spent = createMemo(() =>
    props.restore ? 0 : -props.rows.filter((t) => t.flow === "expense" && !t.excludedFromAnalytics).reduce((sum, t) => sum + t.amount, 0),
  );
  return (
    <div class="txday">
      <div class="txday-h">
        <div>{dayLabel(props.day, props.today)}</div>
        {spent() > 0.005 ? <DualText parts={[amount(spent(), 2), " spent"]} /> : <span />}
      </div>
      <For each={props.rows}>
        {(t) => {
          const pair = transferPairs(props.data.model.txns).get(t.id);
          return pair ? (
            <TransferRow data={props.data} pair={pair} masked={props.masked} />
          ) : (
            <PaymentRow data={props.data} t={t} masked={props.masked} clicked={props.clicked} restore={props.restore} />
          );
        }}
      </For>
    </div>
  );
};

/**
 * Calls `reached` when the end of the list comes within a couple of screens. Observing again after each change
 * re-checks at once, so a tall screen keeps filling until the end is out of reach.
 */
function watchListEnd(shown: Accessor<boolean>, change: Accessor<string>, reached: () => void) {
  let node!: HTMLElement;
  let observer: IntersectionObserver | undefined;
  createEffect(
    () => (shown() ? change() : undefined),
    (key) => {
      if (key === undefined) {
        observer?.disconnect();
        observer = undefined;
        return;
      }
      observer ??= new IntersectionObserver(
        ([entry]) => {
          if (entry?.isIntersecting && !node.hidden) reached();
        },
        { rootMargin: "0px 0px 1500px 0px" },
      );
      observer.unobserve(node);
      observer.observe(node);
    },
  );
  return (element: HTMLElement) => {
    node = element;
  };
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function PaymentsPage(props: PageProps) {
  const { app, shown } = props;
  const today = app.today;
  const heading = whileShown(shown, app.heading);
  const data = whileShown(shown, app.data.value);
  const failed = whileShown(shown, app.data.failed);
  const member = whileShown(shown, app.member);
  const masked = whileShown(shown, app.masked);
  const [chosen, setChosen] = createSignal<Chosen>({ search: "", time: "all", type: "all", category: "all", account: "all" });
  // How many scroll steps are drawn, for the filters in `key`. Other filters start again from one.
  const [drawn, setDrawn] = createSignal({ key: "", steps: 1 });
  const choose = (patch: Partial<Chosen>) => setChosen((c) => ({ ...c, ...patch }));

  const options = createMemo(() => {
    const d = data();
    return d && chipOptions(d);
  });
  const filters = createMemo(() => {
    const o = options();
    return o && filtersOf(chosen(), member(), o);
  });
  const days = createMemo(() => {
    const d = data(),
      f = filters();
    return d && f ? paymentDays(d, f, today) : [];
  });
  const shownCount = createMemo(() => {
    const f = filters();
    if (!f) return 0;
    const key = keyOf(f);
    return shownDays(days(), drawn().key === key ? drawn().steps : 1);
  });
  const loading = () => !data() && !failed();

  const reached = () => {
    const f = filters();
    if (!f) return;
    const key = keyOf(f);
    setDrawn((d) => ({ key, steps: (d.key === key ? d.steps : 1) + 1 }));
  };
  const watch = watchListEnd(shown, () => `${shownCount()}|${days().length}`, reached);

  return (
    <main class="payments-main">
      <PageHeading heading={heading()} on={app.headingActions} />
      <section data-views="payments">
        <div class="pbar">
          <label class="search-box">
            <SearchIcon />
            <input
              id="p-search"
              type="search"
              placeholder="Search"
              aria-label="Search shops, categories, people or amounts"
              autocomplete="off"
              value={chosen().search}
              onInput={(event) => choose({ search: event.currentTarget.value })}
            />
          </label>
        </div>
        <div class="pfilters" id="p-filters" role="group" aria-label="Filters">
          {loading() ? PlaceholderChips() : null}
          <Show when={filters()}>
            {(f) => (
              <>
                <Show when={OWNER_IDS.length > 1}>
                  <FilterChip
                    name="Who"
                    icon="family"
                    all="Everyone"
                    options={WHO}
                    value={f().member}
                    changed={(value) => app.pickMember(isOwner(value) ? value : "all")}
                  />
                </Show>
                <FilterChip
                  name="Time"
                  icon="calendar"
                  all="All time"
                  options={options()!.time}
                  value={f().time}
                  changed={(time) => choose({ time })}
                />
                <FilterChip
                  name="Type"
                  icon="swap"
                  all="All types"
                  options={options()!.types}
                  value={f().type}
                  changed={(type) => choose({ type })}
                />
                <FilterChip
                  name="Category"
                  icon="tag"
                  all="All categories"
                  options={options()!.categories}
                  value={f().category}
                  changed={(category) => choose({ category })}
                />
                <FilterChip
                  name="Account"
                  icon="wallet"
                  all="All accounts"
                  options={options()!.accounts}
                  value={f().account}
                  changed={(account) => choose({ account })}
                />
              </>
            )}
          </Show>
        </div>
        <div class="txlist" id="p-list">
          {loading() ? PlaceholderDays() : null}
          {data() && !days().length ? <p class="note">No payments match.</p> : null}
          <For each={days().slice(0, shownCount())} keyed={([day]) => day}>
            {(day) => (
              <PaymentDay
                data={data()!}
                day={day()[0]}
                rows={day()[1]}
                today={today}
                masked={masked()}
                clicked={app.openPayment}
                restore={filters()?.type === "deleted" ? (id) => app.setDeleted(id, false) : undefined}
              />
            )}
          </For>
        </div>
        <div class="p-more" id="p-more" hidden={shownCount() < days().length ? undefined : true} ref={watch} />
      </section>
    </main>
  );
}
