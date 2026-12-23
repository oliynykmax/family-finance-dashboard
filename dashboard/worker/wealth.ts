import { reporting } from "../core/reporting.ts";
import type { D1 } from "@alchemy.run/cloudflare";
import { Effect, Schema } from "effect";
import { AccountAmount, type Balance, type NetWorth, netWorthTotal } from "../app/domain/NetWorth.ts";
import { reconcileTransit, type Estimate, type Observed } from "./transit.ts";

const Balances = Schema.Array(AccountAmount);
export type Balances = typeof Balances.Type;
const decodeBalances = Schema.decodeUnknownSync(Schema.fromJsonString(Balances));
type Feed = { feed: string; checked_at: string; as_of: string | null; balances: string };

type OpeningCash = {
  currency: "EUR" | "USD";
  amount_cents: number;
  eur_cents: number;
  effective_day: string;
};

const openingCashQuery = "SELECT currency, amount_cents, eur_cents, effective_day FROM opening_cash";

export function withOpeningCash(history: NetWorth["history"], entries: ReadonlyArray<OpeningCash>, today: string) {
  const accounts: ReadonlyArray<Balance> = (["EUR", "USD"] as const).map((currency) => {
    const row = entries.find((e) => e.currency === currency && e.effective_day <= today);
    return {
      feed: "cash",
      currency,
      amount: (row?.amount_cents ?? 0) / 100,
      eur: (row?.eur_cents ?? 0) / 100,
      asOf: row?.effective_day ?? "",
    };
  });
  return {
    accounts,
    history: history.map((point) => ({
      ...point,
      eur: point.eur + entries.reduce((sum, row) => sum + (row.effective_day <= point.day ? row.eur_cents : 0), 0) / 100,
    })),
  };
}

// A feed's parts count as one account here, so splitting a feed into parts keeps its history.
const scopeOf = (accounts: ReadonlyArray<Balance>) => {
  const pairs = new Map(accounts.map(({ feed, currency }) => [`${feed}|${currency}`, [feed, currency]]));
  return JSON.stringify([...pairs.values()].sort());
};

const accountsOf = (rows: ReadonlyArray<Feed>): ReadonlyArray<Balance> =>
  rows.flatMap(({ feed, as_of, balances }) =>
    as_of === null ? [] : decodeBalances(balances).map((balance) => ({ ...balance, feed, asOf: as_of })),
  );

// Account sets can change; keep the latest complete snapshot for each day.
export const historyQuery =
  "SELECT day, eur, transit FROM (SELECT day, eur, transit, ROW_NUMBER() OVER (PARTITION BY day ORDER BY as_of DESC, scope DESC) AS position " +
  "FROM wealth_history) WHERE position = 1 ORDER BY day";

export function wealthStore(db: D1.QueryDatabaseClient) {
  const read = (feeds: ReadonlyArray<string>) =>
    db
      .prepare("SELECT feed, checked_at, as_of, balances FROM wealth_balances WHERE feed IN (SELECT value FROM json_each(?)) ORDER BY feed")
      .bind(JSON.stringify(feeds))
      .all<Feed>()
      .pipe(Effect.map(({ results }) => results));

  return {
    observe: (feed: string, at: string, balances: Balances) =>
      db
        .prepare(
          "INSERT INTO wealth_balances (feed, checked_at, as_of, balances) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT (feed) DO UPDATE SET checked_at = max(wealth_balances.checked_at, excluded.checked_at), " +
            "as_of = excluded.as_of, balances = excluded.balances " +
            "WHERE wealth_balances.as_of IS NULL OR excluded.as_of >= wealth_balances.as_of",
        )
        .bind(feed, at, at, JSON.stringify(balances))
        .run(),
    miss: (feed: string, at: string) =>
      db
        .prepare(
          "INSERT INTO wealth_balances (feed, checked_at) VALUES (?, ?) " +
            "ON CONFLICT (feed) DO UPDATE SET checked_at = max(wealth_balances.checked_at, excluded.checked_at)",
        )
        .bind(feed, at)
        .run(),
    saveDay: (
      feeds: ReadonlyArray<string>,
      at: string,
      bankAccounts: ReadonlyArray<{ account: string; iban: string }>,
      fresh: ReadonlyArray<string>,
      observedAt: string,
      observed: ReadonlyArray<Observed>,
    ) =>
      Effect.gen(function* () {
        const rows = yield* read(feeds);
        if (
          !rows.length ||
          rows.length !== feeds.length ||
          rows.some(
            (row) =>
              row.as_of === null ||
              row.checked_at !== row.as_of ||
              (row.as_of !== at && (!row.feed.startsWith("monobank_") || Date.parse(at) - Date.parse(row.as_of) > 70_000)),
          )
        )
          return;
        if (bankAccounts.some((account) => !fresh.includes(account.account))) return;
        const accounts = accountsOf(rows);
        const day = new Date(at).toLocaleDateString("sv-SE", { timeZone: reporting.timeZone });
        const scope = scopeOf(accounts);
        const previous = yield* db
          .prepare(
            "SELECT as_of, accounts, estimates, seen FROM wealth_history WHERE scope = ? AND accounts IS NOT NULL AND as_of < ? ORDER BY as_of DESC LIMIT 1",
          )
          .bind(scope, at)
          .all<{ as_of: string; accounts: string; estimates: string; seen: string }>();
        const prior = previous.results[0];
        type Seen = Record<string, { first: string; pending: boolean }>;
        const seen: Seen = prior ? (JSON.parse(prior.seen) as Seen) : {};
        const observation = observed.map((row) => {
          const old = seen[row.id];
          const first = old?.first ?? observedAt;
          const changed = !!prior && (!old || (old.pending && !row.pending));
          seen[row.id] = { first, pending: !!row.pending };
          return { ...row, scanned_at: first, changed };
        });
        for (const [id, info] of Object.entries(seen))
          if (Date.parse(observedAt) - Date.parse(info.first) >= 120 * 3600_000) delete seen[id];
        let estimates: Estimate[] = [];
        if (prior) {
          estimates = reconcileTransit(
            bankAccounts,
            observation,
            JSON.parse(prior.accounts) as Balance[],
            accounts,
            prior.as_of,
            observedAt,
            JSON.parse(prior.estimates) as Estimate[],
            new Set(fresh),
          );
        }
        const transit = estimates.reduce((sum, transfer) => sum + (transfer.resolved ? 0 : transfer.eur), 0);
        const eur = netWorthTotal(accounts) + transit;
        yield* db
          .prepare(
            "INSERT INTO wealth_history (day, scope, as_of, eur, transit, accounts, estimates, seen) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE coalesce((SELECT max(as_of) FROM wealth_history WHERE scope = ? AND accounts IS NOT NULL), '') = ? " +
              "ON CONFLICT (scope, day) DO UPDATE SET as_of = excluded.as_of, eur = excluded.eur, transit = excluded.transit, accounts = excluded.accounts, estimates = excluded.estimates, seen = excluded.seen " +
              "WHERE excluded.as_of >= wealth_history.as_of",
          )
          .bind(
            day,
            scope,
            at,
            eur,
            transit,
            JSON.stringify(accounts),
            JSON.stringify(estimates),
            JSON.stringify(seen),
            scope,
            prior?.as_of ?? "",
          )
          .run();
      }),
    read: (feeds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const rows = yield* read(feeds);
        const accounts = accountsOf(rows);
        const cutoff = new Date(Date.now() - 86_400_000).toISOString();
        const available = rows.filter((row) => row.as_of === row.checked_at && row.as_of >= cutoff).length;
        const history = yield* db.prepare(historyQuery).all<NetWorth["history"][number]>();
        const { results: openingCash } = yield* db.prepare(openingCashQuery).all<OpeningCash>();
        const cash = withOpeningCash(history.results, openingCash, new Date().toLocaleDateString("sv-SE", { timeZone: reporting.timeZone }));
        const latest = yield* db
          .prepare(
            "SELECT as_of, transit, accounts, estimates FROM wealth_history WHERE accounts IS NOT NULL AND scope = ? ORDER BY as_of DESC LIMIT 1",
          )
          .bind(rows.length === feeds.length && rows.every((r) => r.as_of !== null) ? scopeOf(accounts) : "")
          .all<{ as_of: string; transit: number; accounts: string; estimates: string }>();
        const snapshot = latest.results[0];
        const savedAccounts = snapshot ? (JSON.parse(snapshot.accounts) as ReadonlyArray<Balance>) : [];
        const coherent =
          snapshot !== undefined && rows.every((row) => savedAccounts.some((a) => a.feed === row.feed && a.asOf === row.as_of));
        return {
          accounts: [...(coherent ? savedAccounts : accounts), ...cash.accounts],
          history: cash.history,
          transit:
            coherent && snapshot
              ? (JSON.parse(snapshot.estimates) as Estimate[])
                  .filter((e) => !e.resolved && Date.now() - Date.parse(e.started) < 72 * 3600_000)
                  .reduce((sum, e) => sum + e.eur, 0)
              : 0,
          unavailable: feeds.length - available,
          snapshotAt: coherent ? (snapshot?.as_of ?? null) : null,
        } satisfies NetWorth;
      }),
  };
}
