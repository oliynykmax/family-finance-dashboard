import { rawEur } from "../domain/format.ts";
import { reporting } from "../../core/reporting.ts";
import { PRIMARY_ID, OWNER_IDS, MEMBER_IDS, household, accountFor } from "../domain/Identity.ts";
import { createMemo, For, Show } from "solid-js";
import type { Owner } from "#domain/contracts.ts";
import { amount, amountOf, type Amount, dateFormat } from "#domain/format.ts";
import { Dual } from "#components/Amount.tsx";
import { type Balance, netWorthTotal } from "#domain/NetWorth.ts";
import { chart, DrawNetWorth } from "#components/charts/mounts.ts";
import { BrandIcon, Skeleton } from "#components/Static.tsx";
import { NetWorthTabIcon } from "#components/Shell.tsx";
import { Head, Tip } from "#components/stats/Sections.tsx";
import { MEMBERS } from "#components/stats/data.ts";
import { ACCOUNTS } from "../../core/model.ts";
import { PageFrame, type PageProps, whileShown } from "./frame.tsx";

// Whose each bank feed is, in the order they're listed. The bank name and logo come from the statement accounts.
const FEEDS: Readonly<Record<string, Owner>> = {
  op: PRIMARY_ID,
  t212: PRIMARY_ID,
  bybit: PRIMARY_ID,
  ...Object.fromEntries(MEMBER_IDS.flatMap((id) => ["nordea", "revolut", "monobank", "op", "t212", "bybit"].map((p) => [accountFor(p, id), id]))),
  ...(household.joint ? { revolut_joint: "joint" } : {}),
};
const ORDER = Object.keys(FEEDS);
function describe(row: Balance) {
  if (row.feed === "cash") return { name: `Cash ${row.currency}`, what: row.asOf ? "Opening balance" : "Amount to confirm", logo: "" };
  const account = row.feed;
  const [, name = row.feed, , logo = ""] = ACCOUNTS[account] ?? [];
  const what = row.part === "investments" ? "Investment" : row.part === "savings" ? "Savings" : "Card";
  return { name, what, logo };
}

function AccountIcon(props: { readonly feed: string; readonly domain: string; readonly masked: boolean }) {
  return (
    <span class="account-mark" aria-hidden="true">
      {props.masked || props.feed !== "cash" ? <NetWorthTabIcon /> : <BrandIcon />}
      <Show when={!props.masked && (props.feed === "bybit" || props.feed.startsWith("bybit_"))}>
        <svg class="account-artwork" viewBox="0 0 24 24">
          <path d="M0 0h24v24H0z" fill="#20232b" />
          <path
            d="M5 5h7.1c3 0 4.5 1.3 4.5 3.5 0 1.4-.7 2.4-1.9 2.9 1.7.4 2.6 1.6 2.6 3.2 0 2.5-1.8 4-5.1 4H5V5zm3.3 2.7v2.7h3.4c1.1 0 1.7-.5 1.7-1.4s-.6-1.3-1.7-1.3H8.3zm0 5.2v3h3.7c1.3 0 2-.5 2-1.5s-.7-1.5-2-1.5H8.3z"
            fill="#fff"
          />
          <path d="M19 5h2v13.6h-2z" fill="#f7a600" />
        </svg>
      </Show>
      <Show when={!props.masked && props.feed !== "bybit" && !props.feed.startsWith("bybit_") && props.domain}>
        <img
          class="account-artwork"
          src={`/logos/${encodeURIComponent(props.domain)}.png`}
          alt=""
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      </Show>
    </span>
  );
}

const DAY = 24 * 60 * 60 * 1000;
const day = dateFormat({ day: "numeric", month: "short", timeZone: reporting.timeZone });

// Only a balance older than a day says when it's from.
const asOf = (at: string, now: number) => {
  const date = new Date(at);
  return now - date.getTime() > DAY ? ` · ${day(date)}` : "";
};

const money = new Map<string, Intl.NumberFormat>();
function inCurrency(value: number, currency: string): Amount {
  if (currency === "EUR") return amountOf(rawEur(value, 2), value);
  let format = money.get(currency);
  if (!format) {
    try {
      format = new Intl.NumberFormat("en-GB", { style: "currency", currency, currencyDisplay: "narrowSymbol" });
    } catch {
      format = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    money.set(currency, format);
  }
  return amountOf((value < 0 ? "−" : "") + format.format(Math.abs(value)), value);
}

type Group = {
  readonly owner: Owner | null;
  readonly rows: ReadonlyArray<Balance>;
};

// Member A, Member B, the joint account, then any feed the dashboard doesn't know yet. Each in the order FEEDS lists them,
// euros first within one feed.
function groupsOf(accounts: ReadonlyArray<Balance>): ReadonlyArray<Group> {
  const rank = (row: Balance) => (ORDER.includes(row.feed) ? ORDER.indexOf(row.feed) : ORDER.length);
  const sorted = [...accounts].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.feed.localeCompare(b.feed) ||
      Number(b.currency === "EUR") - Number(a.currency === "EUR") ||
      a.currency.localeCompare(b.currency) ||
      (a.part ?? "").localeCompare(b.part ?? ""),
  );
  const owners: ReadonlyArray<Owner | null> = [...OWNER_IDS, null];
  return owners
    .map((owner) => ({ owner, rows: sorted.filter((row) => (FEEDS[row.feed] ?? null) === owner) }))
    .filter((group) => group.rows.length > 0);
}

function statusOf(unavailable: number, balances: number) {
  if (unavailable === 0) return null;
  const accounts = unavailable === 1 ? "1 account" : `${unavailable} accounts`;
  return balances === 0 ? "No account has reported a balance yet." : `${accounts} not up to date.`;
}

// Net worth: the balances the bank connections report for the whole family, and their total over time.
export function NetWorthPage(props: PageProps) {
  const { app, shown } = props;
  const balances = app.balances();
  const value = whileShown(shown, () => {
    const result = balances.value();
    return result && { balances: result, theme: app.theme(), masked: app.masked() };
  });
  const failed = whileShown(shown, balances.failed);
  const total = createMemo(() => {
    const data = value()?.balances;
    return data?.accounts.some((row) => row.feed !== "cash") ? netWorthTotal(data.accounts) + data.transit : null;
  });
  return (
    <PageFrame
      page={props}
      value={value}
      failed={failed}
      headingAside={
        <Show when={value()}>
          <div class="networth-total" id="networth-total" aria-live="polite">
            <span class="sr-only">Total balance: </span>
            {total() === null ? "—" : <Dual a={amount(total()!, 2)} />}
          </div>
        </Show>
      }
      loading={<>{failed() ? <p class="note">Could not load the balances. Reload to try again.</p> : <Skeleton />}</>}
    >
      {(value) => {
        const view = createMemo(() => {
          const now = Date.now();
          const { accounts, history, transit, unavailable, snapshotAt } = value().balances;
          const groups = groupsOf(accounts).flatMap(({ owner, rows }) => {
            const visible = rows.filter((row) => row.feed === "cash" || row.eur < 0 || row.eur > 0.01);
            return visible.length ? [{ owner, rows: visible, total: netWorthTotal(rows) }] : [];
          });
          return {
            now,
            history,
            transit,
            snapshotAt,
            groups,
            status: statusOf(unavailable, accounts.filter((row) => row.feed !== "cash").length),
          };
        });
        return (
          <>
            <Show when={!view().snapshotAt || view().transit > 0 || view().status}>
              <section class="networth-notices">
                <Show when={!view().snapshotAt}>
                  <p class="note">Waiting for a complete snapshot; balances may be from different times.</p>
                </Show>
                {view().transit > 0 ? (
                  <p class="note">
                    Includes an estimated <Dual a={amount(view().transit, 2)} /> in transfers between your accounts.
                  </p>
                ) : null}
                <Show when={view().status}>
                  <p class="note" id="networth-status" role="status">
                    {view().status}
                  </p>
                </Show>
              </section>
            </Show>
            <Show when={view().history.length > 1}>
              <section aria-label="Net worth history">
                <div id="networth-chart" ref={chart(DrawNetWorth, shown, () => ({ history: view().history, theme: value().theme }))} />
                {view().history.some((day) => day.transit > 0) ? (
                  <p class="note">Some days include estimated transfers in transit.</p>
                ) : null}
              </section>
            </Show>
            <Show when={view().groups.length > 0}>
              <section>
                <Head title="Accounts" lead={null} />
                <div class="plist networth-accounts">
                  <For each={view().groups} keyed={(group) => group.owner ?? ""}>
                    {(group) => (
                      <div>
                        <div class="phead">
                          <b>{group().owner ? MEMBERS[group().owner!] : "Other"}</b>
                          <span>
                            <Dual a={amount(group().total, 2)} />
                          </span>
                        </div>
                        <div class="merchants">
                          <For each={group().rows}>
                            {(row) => {
                              const { name, what, logo } = describe(row);
                              return (
                                <div class="m">
                                  <AccountIcon feed={row.feed} domain={logo} masked={value().masked} />
                                  <div>
                                    <div class="nm">{name}</div>
                                    <div class="st">{`${what}${row.feed === "cash" ? "" : asOf(row.asOf, view().now)}`}</div>
                                  </div>
                                  <div class={row.amount < 0 ? "tt neg" : "tt"}>
                                    <Dual a={inCurrency(row.amount, row.currency)} />
                                    {row.currency === "EUR" && reporting.currency === "EUR" ? null : (
                                      <div class="st">
                                        <Dual a={amount(row.eur, 2)} />
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            }}
                          </For>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </section>
            </Show>
            <Tip />
          </>
        );
      }}
    </PageFrame>
  );
}
