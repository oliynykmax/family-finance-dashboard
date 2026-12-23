import { PRIMARY_ID, household, rosterOwners, type ResolvedHousehold } from "../app/domain/Identity.ts";
// Reads the banks. Each fetcher returns raw rows in the statement shape (core/feeds.ts) for one feed; the Worker
// stores them and the browser categorizes them.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Balances } from "./wealth.ts";
import { type EbTransaction, type FeedRow, type MonoItem, fromEnableBanking, fromMonobank, fromT212 } from "../core/feeds.ts";

export type Row = FeedRow;
export type { MonoItem };

export class BankError extends Schema.TaggedError<BankError>()("BankError", {
  feed: Schema.String,
  message: Schema.String,
  kind: Schema.optionalKey(Schema.Literals(["request", "decode"])),
}) {}

export interface FeedRows {
  readonly feed: string;
  readonly rows: ReadonlyArray<Row>;
  /** Pending rows of these accounts are replaced: a booked row can come back under a new id. */
  readonly accounts: ReadonlyArray<string>;
  readonly state?: Record<string, unknown>;
}

const getJson = <A>(feed: string, url: string, init: RequestInit) =>
  Effect.tryPromise({
    try: async (signal) => {
      const res = await fetch(url, { ...init, signal });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
      return res.json<A>();
    },
    catch: (e) =>
      new BankError({ feed, kind: "request", message: `${new URL(url).pathname}: ${e instanceof Error ? e.message : String(e)}` }),
  });

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// ---- Enable Banking (OP, Nordea, Revolut) ----

interface EbAccount {
  readonly uid: string;
  readonly iban: string | null;
  readonly currency: string;
}
interface EbSession {
  readonly id: string;
  readonly valid_until: string;
  readonly accounts: ReadonlyArray<EbAccount>;
}
export type EbSessions = Record<string, EbSession>; // "OP/member1" -> session

const b64url = (bytes: ArrayBuffer | Uint8Array | string) => {
  const s = typeof bytes === "string" ? bytes : String.fromCharCode(...new Uint8Array(bytes));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

let signingKey: Promise<CryptoKey> | undefined;
const ebToken = (pem: string, appId: string) =>
  Effect.promise(async () => {
    signingKey ??= crypto.subtle.importKey(
      "pkcs8",
      Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0)),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const now = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: appId }));
    const body = b64url(JSON.stringify({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat: now, exp: now + 3600 }));
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(sig)}`;
  });

/** Our account name for each Enable Banking account; an IBAN that two people's sessions share is the joint account. */
export function ebAccounts(sessions: EbSessions, roster: ResolvedHousehold = household) {
  const owners = rosterOwners(roster);
  const revolutOwners = new Map<string, Set<string>>();
  for (const [key, session] of Object.entries(sessions)) {
    const [bank, owner] = key.split("/") as [string, string];
    if (!owners.includes(owner)) throw new Error("Bank session references an unknown household owner");
    if (bank !== "Revolut") continue;
    for (const account of session.accounts) {
      if (account.currency !== "EUR" || !account.iban) continue;
      const owners = revolutOwners.get(account.iban) ?? new Set<string>();
      owners.add(owner);
      revolutOwners.set(account.iban, owners);
    }
  }
  const out = new Map<
    string,
    {
      account: string;
      owner: string;
      uid: string;
      iban: string;
      pockets: ReadonlyArray<string>;
      session: string;
      validUntil: string;
    }
  >();
  for (const [key, s] of Object.entries(sessions)) {
    const [bank, who] = key.split("/") as [string, string];
    // Revolut savings pockets have no IBAN and no transactions of their own; their balances count with the owner's
    // personal account. USD sub-accounts stay empty.
    const pockets = bank === "Revolut" ? s.accounts.filter((a) => a.currency === "EUR" && !a.iban).map((a) => a.uid) : [];
    for (const a of s.accounts) {
      if (a.currency !== "EUR" || !a.iban) continue;
      const joint = bank === "Revolut" && (revolutOwners.get(a.iban)?.size ?? 0) > 1;
      if (joint && !roster.joint) throw new Error("Shared bank account requires joint ownership to be enabled");
      const account =
        bank === "OP"
          ? who === PRIMARY_ID
            ? "op"
            : `op_${who}`
          : bank === "Nordea"
            ? `nordea_${who}`
            : joint
              ? "revolut_joint"
              : `revolut_${who}`;
      if (!out.has(account))
        out.set(account, {
          account,
          owner: joint ? "joint" : who,
          uid: a.uid,
          iban: a.iban,
          pockets: joint ? [] : pockets,
          session: key,
          validUntil: s.valid_until,
        });
    }
  }
  return [...out.values()];
}

export interface Psu {
  readonly ip: string;
  readonly userAgent: string;
}

const ebHeaders = (creds: { key: string; appId: string }, acct: ReturnType<typeof ebAccounts>[number], psu: Psu | undefined) =>
  Effect.gen(function* () {
    if (acct.validUntil < new Date().toISOString())
      return yield* new BankError({
        feed: acct.account,
        message: `bank consent ended ${acct.validUntil.slice(0, 10)}; run bun run bank connect`,
      });
    const token = yield* ebToken(creds.key, creds.appId);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (psu) Object.assign(headers, { "Psu-Ip-Address": psu.ip, "Psu-User-Agent": psu.userAgent });
    return headers;
  });

const EbBalances = Schema.Struct({
  balances: Schema.Array(
    Schema.Struct({
      balance_type: Schema.String,
      balance_amount: Schema.Struct({ currency: Schema.String, amount: Schema.FiniteFromString }),
    }),
  ),
});

const eurBalance = (feed: string, uid: string, headers: Record<string, string>) =>
  Effect.gen(function* () {
    const data = yield* getJson<unknown>(feed, `https://api.enablebanking.com/accounts/${uid}/balances`, { headers });
    const { balances } = yield* Schema.decodeUnknownEffect(EbBalances)(data).pipe(
      Effect.mapError(() => new BankError({ feed, message: "invalid balance response" })),
    );
    const eur = balances.filter((balance) => balance.balance_amount.currency === "EUR");
    for (const type of ["ITBD", "CLBD", "ITAV", "XPCD", "CLAV"]) {
      const balance = eur.find((balance) => balance.balance_type === type);
      if (balance) return balance.balance_amount.amount;
    }
    return yield* new BankError({ feed, message: "no EUR balance" });
  });

/** The account's EUR balance, and with Revolut savings pockets a second "savings" row that adds them up. */
export const ebBalance = (creds: { key: string; appId: string }, acct: ReturnType<typeof ebAccounts>[number], psu: Psu | undefined) =>
  Effect.gen(function* () {
    const headers = yield* ebHeaders(creds, acct, psu);
    const [main, pockets] = yield* Effect.all(
      [
        eurBalance(acct.account, acct.uid, headers),
        Effect.forEach(
          acct.pockets,
          (uid) =>
            eurBalance(acct.account, uid, headers).pipe(
              // A closed pocket stays in the consent but the bank no longer answers for it.
              Effect.catchIf(
                (e) => e.message.includes("ASPSP_ACCOUNT_NOT_ACCESSIBLE"),
                () => Effect.succeed(0),
              ),
            ),
          { concurrency: "unbounded" },
        ),
      ],
      { concurrency: "unbounded" },
    );
    const balances: Array<Balances[number]> = [{ currency: "EUR", amount: main, eur: main }];
    if (pockets.length) {
      const savings = Math.round(pockets.reduce((sum, amount) => sum + amount, 0) * 100) / 100;
      balances.push({ currency: "EUR", amount: savings, eur: savings, part: "savings" });
    }
    return balances satisfies Balances;
  });

/** Booked and pending rows since `from`. With `psu` (a person has the app open) the bank's 4-a-day limit does not apply. */
export const enableBanking = (
  creds: { key: string; appId: string },
  acct: ReturnType<typeof ebAccounts>[number],
  from: string,
  psu: Psu | undefined,
) =>
  Effect.gen(function* () {
    const headers = yield* ebHeaders(creds, acct, psu);
    const rows: Row[] = [];
    // Nordea sends pending payments without a reference; number the identical ones so each keeps its own row.
    const unreferenced = new Map<string, number>();
    let ck: string | null = null;
    do {
      const q: string = `date_from=${from}${ck ? `&continuation_key=${encodeURIComponent(ck)}` : ""}`;
      const page = yield* getJson<{
        transactions: EbTransaction[];
        continuation_key: string | null;
      }>(acct.account, `https://api.enablebanking.com/accounts/${acct.uid}/transactions?${q}`, { headers });
      for (const t of page.transactions) {
        const row = fromEnableBanking(acct.account, acct.owner, t);
        if (t.entry_reference) {
          rows.push(row);
          continue;
        }
        const key = `${row.date}:${row.amount}:${row.counterparty}`;
        const n = (unreferenced.get(key) ?? 0) + 1;
        unreferenced.set(key, n);
        rows.push({ ...row, id: `eb:${acct.account}:unreferenced:${key}:${n}` });
      }
      ck = page.continuation_key;
    } while (ck);
    return { feed: acct.account, rows, accounts: [acct.account] } satisfies FeedRows;
  });

// ---- Monobank ----

const MonoInfo = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      type: Schema.String,
      currencyCode: Schema.Number,
      balance: Schema.optionalKey(Schema.Int),
      creditLimit: Schema.optionalKey(Schema.Int),
    }),
  ),
});
type MonoInfo = typeof MonoInfo.Type;

export const monoInfo = (who: string, token: string) => {
  const feed = `monobank_${who}`;
  return getJson<unknown>(feed, "https://api.monobank.ua/personal/client-info", { headers: { "X-Token": token } }).pipe(
    Effect.flatMap((data) => Schema.decodeUnknownEffect(MonoInfo)(data)),
    Effect.mapError((error) => (error instanceof BankError ? error : new BankError({ feed, message: "invalid account response" }))),
  );
};

const MonoRates = Schema.Array(
  Schema.Struct({
    currencyCodeA: Schema.Number,
    currencyCodeB: Schema.Number,
    rateBuy: Schema.optionalKey(Schema.Finite),
    rateSell: Schema.optionalKey(Schema.Finite),
    rateCross: Schema.optionalKey(Schema.Finite),
  }),
);

export const monoRates = getJson<unknown>("monobank", "https://api.monobank.ua/bank/currency", {}).pipe(
  Effect.flatMap((data) => Schema.decodeUnknownEffect(MonoRates)(data)),
  Effect.map((rates) => {
    const uahPer = (code: number) => {
      const r = rates.find((x) => x.currencyCodeA === code && x.currencyCodeB === 980);
      const rate = r?.rateCross ?? (r?.rateBuy && r?.rateSell ? (r.rateBuy + r.rateSell) / 2 : undefined);
      return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : null;
    };
    return { uahPerEur: uahPer(978), uahPerUsd: uahPer(840) };
  }),
  Effect.orElseSucceed(() => ({ uahPerEur: null, uahPerUsd: null })),
);

export const monoBalances = (who: string, { accounts }: MonoInfo, { uahPerEur, uahPerUsd }: Effect.Success<typeof monoRates>) =>
  Effect.gen(function* () {
    const currencies = new Map<number, { currency: Balances[number]["currency"]; toEur: number | null }>([
      [978, { currency: "EUR", toEur: 1 }],
      [980, { currency: "UAH", toEur: uahPerEur && 1 / uahPerEur }],
      [840, { currency: "USD", toEur: uahPerEur && uahPerUsd && uahPerUsd / uahPerEur }],
    ]);
    const balances: Array<Balances[number]> = [];
    for (const account of accounts) {
      if (account.type !== "black") continue;
      const conversion = currencies.get(account.currencyCode);
      if (!conversion) continue;
      if (account.balance === undefined || account.creditLimit === undefined)
        return yield* new BankError({ feed: `monobank_${who}`, message: "missing balance or credit limit" });
      const amount = (account.balance - account.creditLimit) / 100;
      if (amount !== 0 && conversion.toEur === null)
        return yield* new BankError({ feed: `monobank_${who}`, message: "missing exchange rate" });
      balances.push({ currency: conversion.currency, amount, eur: amount * (conversion.toEur ?? 0) });
    }
    if (!balances.length) return yield* new BankError({ feed: `monobank_${who}`, message: "no supported Black accounts" });
    return balances;
  });

export const monobank = (who: string, token: string, from: number, rate: number, info: MonoInfo) =>
  Effect.gen(function* () {
    const feed = `monobank_${who}`;
    const card = info.accounts.find((a) => a.type === "black" && a.currencyCode === 980);
    if (!card) return yield* new BankError({ feed, message: "no black UAH card" });
    const to = Math.floor(Date.now() / 1000);
    const items = yield* getJson<MonoItem[]>(
      feed,
      `https://api.monobank.ua/personal/statement/${card.id}/${Math.max(from, to - 31 * 86400 + 60)}/${to}`,
      {
        headers: { "X-Token": token },
      },
    );
    const rows = items.map((it) => fromMonobank(feed, who, it, rate));
    return { feed, rows, accounts: [feed], state: { accountId: card.id, rate, rateSource: "monobank" } } satisfies FeedRows;
  });

export const monoRow = (who: string, item: MonoItem, rate: number) => fromMonobank(`monobank_${who}`, who, item, rate);

export const setMonoWebhook = (who: string, token: string, url: string) =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("https://api.monobank.ua/personal/webhook", {
        method: "POST",
        headers: { "X-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify({ webHookUrl: url }),
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    },
    catch: (e) => new BankError({ feed: `monobank_${who}`, message: `webhook: ${e instanceof Error ? e.message : String(e)}` }),
  });

// ---- Trading 212 ----

const T212Page = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      amount: Schema.Finite,
      currency: Schema.String,
      reference: Schema.String.check(Schema.isMinLength(1)),
      dateTime: Schema.String.check(Schema.makeFilter((value) => Number.isFinite(Date.parse(value)) || "Expected a transaction date")),
    }),
  ),
  nextPagePath: Schema.NullOr(Schema.String.check(Schema.isPattern(/^(?:\/|$)/))),
});
const decodeT212Page = Schema.decodeUnknownEffect(T212Page);

const t212Headers = (creds: { id: string; secret: string }) => ({
  Authorization: `Basic ${btoa(`${creds.id}:${creds.secret}`)}`,
});

const T212Summary = Schema.Struct({
  currency: Schema.Literal("EUR"),
  totalValue: Schema.Finite,
  investments: Schema.Struct({ currentValue: Schema.Finite }),
});
// The account's investments at their current value, and its cash as the rest of the total: the summary's own cash
// fields leave out money the card holds.
export const t212Balance = (creds: { id: string; secret: string }, feed = "t212") =>
  getJson<unknown>(feed, "https://live.trading212.com/api/v0/equity/account/summary", { headers: t212Headers(creds) }).pipe(
    Effect.flatMap((data) => Schema.decodeUnknownEffect(T212Summary)(data)),
    Effect.map(({ totalValue, currency, investments }) => {
      const cash = Math.round((totalValue - investments.currentValue) * 100) / 100;
      return [
        { currency, amount: cash, eur: cash, part: "cash" },
        { currency, amount: investments.currentValue, eur: investments.currentValue, part: "investments" },
      ] satisfies Balances;
    }),
    Effect.mapError((error) =>
      error instanceof BankError ? error : new BankError({ feed, message: "invalid EUR account summary" }),
    ),
  );

export const t212 = (creds: { id: string; secret: string }, from: string, feed = "t212", owner = PRIMARY_ID) =>
  Effect.gen(function* () {
    const headers = t212Headers(creds);
    const rows: Row[] = [];
    let next: string | null = "/api/v0/equity/history/transactions?limit=50";
    // Newest first; stop at the first page that reaches back past `from`.
    while (next) {
      const data: unknown = yield* getJson<unknown>(feed, `https://live.trading212.com${next}`, { headers });
      const page = yield* decodeT212Page(data).pipe(
        Effect.mapError(() => new BankError({ feed, kind: "decode", message: "invalid transaction history response" })),
      );
      for (const it of page.items) if (it.dateTime.slice(0, 10) >= from) rows.push(fromT212(it, feed, owner));
      next = page.items.some((it) => it.dateTime.slice(0, 10) < from) ? null : page.nextPagePath;
    }
    return { feed, rows, accounts: [feed] } satisfies FeedRows;
  });

export const daysAgo = (n: number) => isoDay(Date.now() - n * 864e5);
