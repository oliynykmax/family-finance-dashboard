import { PRIMARY_ID } from "../app/domain/Identity.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fromBybitCard } from "../core/feeds.ts";
import { BankError, type FeedRows } from "./banks.ts";
import type { Balances } from "./wealth.ts";

const host = "https://api.bybit.eu";
const encoder = new TextEncoder();
const Asset = Schema.Struct({ coin: Schema.String, walletBalance: Schema.FiniteFromString });
const Funding = Schema.Struct({ retCode: Schema.Literal(0), result: Schema.Struct({ balance: Schema.Array(Asset) }) });
const Trading = Schema.Struct({
  retCode: Schema.Literal(0),
  result: Schema.Struct({ list: Schema.Array(Schema.Struct({ coin: Schema.Array(Asset) })) }),
});
const Quotes = Schema.Struct({
  retCode: Schema.Literal(0),
  result: Schema.Struct({ list: Schema.Array(Schema.Struct({ symbol: Schema.String, lastPrice: Schema.String })) }),
});

type Credentials = { id: string; secret: string };

const signedQuery = async (credentials: Credentials, signal: AbortSignal) => {
  const signingKey = await crypto.subtle.importKey("raw", encoder.encode(credentials.secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return async (path: string, parameters: string) => {
    const timestamp = String(Date.now());
    const window = "5000";
    const message = encoder.encode(timestamp + credentials.id + window + parameters);
    const signature = new Uint8Array(await crypto.subtle.sign("HMAC", signingKey, message)).toHex();
    const response = await fetch(host + path + "?" + parameters, {
      signal,
      headers: {
        "X-BAPI-API-KEY": credentials.id,
        "X-BAPI-SIGN": signature,
        "X-BAPI-TIMESTAMP": timestamp,
        "X-BAPI-RECV-WINDOW": window,
      },
    });
    if (!response.ok) throw new Error(`Bybit API HTTP ${response.status}`);
    return response.json<unknown>();
  };
};

export const bybitBalance = (credentials: Credentials, feed = "bybit") =>
  Effect.tryPromise({
    try: async (signal) => {
      const query = await signedQuery(credentials, signal);

      const [funding, trading] = await Promise.all([
        query("/v5/asset/transfer/query-account-coins-balance", "accountType=FUND").then(Schema.decodeUnknownSync(Funding)),
        query("/v5/account/wallet-balance", "accountType=UNIFIED").then(Schema.decodeUnknownSync(Trading)),
      ]);
      const assets = [...funding.result.balance, ...trading.result.list.flatMap(({ coin }) => coin)];
      const eur = assets.filter(({ coin }) => coin === "EUR").reduce((total, asset) => total + asset.walletBalance, 0);
      const cryptoAssets = assets.filter(({ coin, walletBalance }) => coin !== "EUR" && walletBalance !== 0);
      const balances: Balances[number][] = [{ currency: "EUR", amount: eur, eur, part: "cash" }];

      if (cryptoAssets.length) {
        const response = await fetch(host + "/v5/market/tickers?category=spot", { signal });
        if (!response.ok) throw new Error(`Bybit spot prices HTTP ${response.status}`);
        const quotes = Schema.decodeUnknownSync(Quotes)(await response.json<unknown>());
        const prices = new Map(quotes.result.list.map(({ symbol, lastPrice }) => [symbol, Number(lastPrice)]));
        let investments = 0;
        for (const { coin, walletBalance } of cryptoAssets) {
          const direct = prices.get(coin + "EUR");
          const inverse = prices.get("EUR" + coin);
          const viaUsdc = (prices.get(coin + "USDC") ?? 0) * (prices.get("USDCEUR") ?? 0);
          const price = direct || (inverse && 1 / inverse) || viaUsdc;
          if (!Number.isFinite(price) || price <= 0) throw new Error("Missing Bybit EUR spot price");
          investments += walletBalance * price;
        }
        balances.push({ currency: "EUR", amount: investments, eur: investments, part: "investments" });
      }
      return balances;
    },
    catch: () => new BankError({ feed, message: "Bybit balance or spot prices unavailable" }),
  });

const FundingHistory = Schema.Struct({
  retCode: Schema.Literal(0),
  result: Schema.Struct({
    nextPageCursor: Schema.String,
    list: Schema.Array(
      Schema.Struct({
        currcCursor: Schema.String,
        createTime: Schema.FiniteFromString,
        currency: Schema.String,
        txnAmt: Schema.FiniteFromString,
        ioDirection: Schema.Literals(["I", "O"]),
        showBusiType: Schema.String,
        descriptionEn: Schema.String,
      }),
    ),
  }),
});

const decodeHistory = Schema.decodeUnknownSync(FundingHistory);
const week = 7 * 86400;

export const bybitCardHistory = (credentials: Credentials, since: string, feed = "bybit", owner = PRIMARY_ID) =>
  Effect.tryPromise({
    try: async (signal): Promise<FeedRows> => {
      const query = await signedQuery(credentials, signal);
      const now = Math.floor(Date.now() / 1000);
      const rows = new Map<string, ReturnType<typeof fromBybitCard>>();
      for (let from = Date.parse(since) / 1000; from <= now; from += week) {
        const to = Math.min(now, from + week - 1);
        const parameters = new URLSearchParams({ createTimeFrom: String(from), createTimeTo: String(to), limit: "100" });
        const seen = new Set<string>();
        let cursor = "";
        do {
          if (seen.has(cursor)) throw new Error("Repeated Bybit funding cursor");
          seen.add(cursor);
          if (cursor) parameters.set("cursor", cursor);
          const { result } = decodeHistory(await query("/v5/asset/fundinghistory", parameters.toString()));
          for (const entry of result.list) {
            if (entry.showBusiType !== "fundingAccountRecordBybitCard" || entry.currency !== "EUR") continue;
            const purchase = entry.ioDirection === "O" && entry.descriptionEn === "Purchase";
            const refund = entry.ioDirection === "I" && /^(refund|reversal)$/i.test(entry.descriptionEn);
            if (!purchase && !refund) continue;
            const row = fromBybitCard({
              reference: entry.currcCursor,
              timestamp: entry.createTime,
              amount: Math.abs(entry.txnAmt) * (purchase ? -1 : 1),
            }, feed, owner);
            rows.set(row.id, row);
          }
          cursor = result.nextPageCursor;
        } while (cursor);
      }
      return { feed, accounts: [feed], rows: [...rows.values()] };
    },
    catch: () => new BankError({ feed, message: "Bybit funding history unavailable" }),
  });
