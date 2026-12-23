import { PRIMARY_ID, SECONDARY_ID, accountFor } from "../app/domain/Identity.ts";
import type { RawRow } from "../app/domain/contracts.ts";
import { statementCovered } from "../core/model.ts";
import { expect, mock, spyOn, test } from "bun:test";
import { Effect } from "effect";
import { fromEnableBanking, fromMonobank, fromT212, t212Day } from "../core/feeds.ts";
import { ebAccounts, enableBanking, monoBalances, t212, t212Balance } from "./banks.ts";
import { refreshFeed } from "./feed-refresh.ts";

test("Revolut EUR and USD accounts with the same IBAN belong to the same person", () => {
  const sessions = {
    [`Revolut/${PRIMARY_ID}`]: {
      id: "s1",
      valid_until: "2099-01-01",
      accounts: [
        { uid: "member1-eur", iban: "MAX", currency: "EUR" },
        { uid: "member1-usd", iban: "MAX", currency: "USD" },
        { uid: "joint-member1", iban: "JOINT", currency: "EUR" },
      ],
    },
    [`Revolut/${SECONDARY_ID}`]: {
      id: "s2",
      valid_until: "2099-01-01",
      accounts: [
        { uid: "member2-eur", iban: "OLYA", currency: "EUR" },
        { uid: "member2-usd", iban: "OLYA", currency: "USD" },
        { uid: "member2-pocket-1", iban: null, currency: "EUR" },
        { uid: "member2-pocket-2", iban: null, currency: "EUR" },
        { uid: "joint-member2", iban: "JOINT", currency: "EUR" },
      ],
    },
  };

  expect(ebAccounts(sessions).map(({ account, owner, pockets }) => ({ account, owner, pockets }))).toEqual([
    { account: accountFor("revolut", PRIMARY_ID), owner: PRIMARY_ID, pockets: [] },
    { account: "revolut_joint", owner: "joint", pockets: [] },
    // Savings pockets have no IBAN; their balances count with Member B's personal account, never the joint one.
    { account: accountFor("revolut", SECONDARY_ID), owner: SECONDARY_ID, pockets: ["member2-pocket-1", "member2-pocket-2"] },
  ]);
});

test("Monobank balances exclude the credit limit and convert each Black card currency to EUR", async () => {
  const balances = await Effect.runPromise(
    monoBalances(
      PRIMARY_ID,
      {
        accounts: [
          { id: "uah", type: "black", currencyCode: 980, balance: 1000, creditLimit: 6000 },
          { id: "usd", type: "black", currencyCode: 840, balance: 1000, creditLimit: 0 },
          { id: "eur", type: "black", currencyCode: 978, balance: 0, creditLimit: 0 },
          { id: "white", type: "white", currencyCode: 980, balance: 40000, creditLimit: 0 },
        ],
      },
      { uahPerEur: 50, uahPerUsd: 45 },
    ),
  );
  expect(balances).toEqual([
    { currency: "UAH", amount: -50, eur: -1 },
    { currency: "USD", amount: 10, eur: 9 },
    { currency: "EUR", amount: 0, eur: 0 },
  ]);
});

test("Trading 212 card payments settled overnight count on the day they were made, in Finnish time", () => {
  const day = (type: string, dateTime: string) => t212Day({ type, dateTime });
  expect(day("WITHDRAW", "2026-11-30T04:05:38.087Z")).toBe("2026-11-29"); // 06:05 batch: Yalla, bought the evening before
  expect(day("WITHDRAW", "2026-11-29T02:00:13.356Z")).toBe("2026-11-28"); // 04:00 batch
  expect(day("WITHDRAW", "2026-11-29T10:34:56.049Z")).toBe("2026-11-29"); // settled straight away
  expect(day("WITHDRAW", "2026-11-29T21:30:00.000Z")).toBe("2026-11-29"); // 23:30 Finnish time stays on its own day
  expect(day("INTEREST_ON_FREE_CASH", "2026-11-30T02:28:00.944Z")).toBe("2026-11-30");
  expect(day("WITHDRAW", "2026-03-01T03:00:00.000Z")).toBe("2026-02-28");
});

test("Monobank and Trading 212 rows carry the payment's time of day, Enable Banking rows do not", () => {
  const mono = fromMonobank(
    accountFor("monobank", PRIMARY_ID),
    PRIMARY_ID,
    { id: "i", time: Date.parse("2026-11-27T21:57:35Z") / 1000, amount: -150754, description: "Coffee", mcc: 5812 },
    50,
  );
  expect(mono.date).toBe("2026-11-27"); // 23:57 in Kyiv
  expect(mono.time).toBe(23 * 3600 + 57 * 60 + 35);
  const t212 = fromT212({ type: "WITHDRAW", amount: -3.1, currency: "EUR", reference: "r", dateTime: "2026-11-25T08:30:08Z" });
  expect(t212.date).toBe("2026-11-25"); // 10:30 in Helsinki, settled during the day
  expect(t212.time).toBe(10 * 3600 + 30 * 60 + 8);
  const eb = fromEnableBanking("op", PRIMARY_ID, {
    entry_reference: "x",
    credit_debit_indicator: "CRDT",
    transaction_amount: { amount: "1" },
    booking_date: "2026-11-30",
  });
  expect(eb.time).toBeUndefined();
});

test("Enable Banking money out counts on the day it started, money in on the day it arrived", () => {
  const t = {
    entry_reference: "x",
    transaction_amount: { amount: "1" },
    transaction_date: "2026-11-27",
    booking_date: "2026-11-30",
    value_date: "2026-11-30",
  };
  expect(fromEnableBanking("op", PRIMARY_ID, { ...t, credit_debit_indicator: "CRDT" }).date).toBe("2026-11-30"); // A salary sent Friday
  expect(fromEnableBanking("op", PRIMARY_ID, { ...t, credit_debit_indicator: "DBIT" }).date).toBe("2026-11-27");
  expect(fromEnableBanking("op", PRIMARY_ID, { ...t, credit_debit_indicator: "CRDT", value_date: null, booking_date: null }).date).toBe(
    "2026-11-27",
  );
});

test("API rows on a statement's last day stay unless the statement has the same payment", () => {
  const row = (source: string, date: string, amount: number, id: string) =>
    ({ id, source, date, amount, amount_orig: amount, account: "t212" }) as unknown as RawRow;
  const raw = [
    row("statement", "2026-11-26", -3, "s0"),
    row("statement", "2026-11-27", -14.9, "s1"), // Ravintola Saba, in the export
    row("api", "2026-11-26", -3, "a0"),
    row("api", "2026-11-27", -14.9, "a1"),
    row("api", "2026-11-27", -38, "a2"), // Tiflisi, bought that evening after the export
    row("api", "2026-11-28", -24.22, "a3"),
  ];
  const covered = statementCovered(raw);
  expect(raw.filter((r) => r.source === "api" && !covered(r)).map((r) => r.id)).toEqual(["a2", "a3"]);
});

test("Trading 212 shows its investments and, as cash, the rest of the account's total", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(
      Response.json({
        currency: "EUR",
        totalValue: 2083.9,
        cash: { availableToTrade: 3.14, reservedForOrders: 0, inPies: 5.78 },
        investments: { currentValue: 520.86 },
      }),
    )) as unknown as typeof fetch;
  try {
    expect(await Effect.runPromise(t212Balance({ id: "id", secret: "secret" }))).toEqual([
      { currency: "EUR", amount: 1563.04, eur: 1563.04, part: "cash" },
      { currency: "EUR", amount: 520.86, eur: 520.86, part: "investments" },
    ]);
  } finally {
    globalThis.fetch = real;
  }
});

test("a malformed later Trading 212 page fails the refresh without overwriting stored rows", async () => {
  const valid = { type: "WITHDRAW", amount: -3.1, currency: "EUR", reference: "incoming", dateTime: "2026-03-10T12:00:00Z" };
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ items: [valid], nextPagePath: "/api/v0/equity/history/transactions?cursor=next" }))
    .mockResolvedValueOnce(Response.json({ items: [{ ...valid, dateTime: "invalid date" }], nextPagePath: null }));
  const stored = [fromT212({ ...valid, reference: "previous" })];
  const save = mock(() => Effect.sync(() => stored.splice(0, stored.length)));
  const fail = mock(() => Effect.void);
  try {
    const job = t212({ id: "id", secret: "secret" }, "2026-03-01");
    await Effect.runPromise(refreshFeed("t212", job, save, fail));

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fail).toHaveBeenCalledWith("t212", "invalid transaction history response");
    expect(save).not.toHaveBeenCalled();
    expect(stored.map(({ id }) => id)).toEqual(["t212:previous"]);
  } finally {
    fetch.mockRestore();
  }
});

test("Trading 212 history distinguishes a request failure from a response schema failure", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("Service unavailable", { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [], nextPagePath: 2 }));
  try {
    const job = t212({ id: "id", secret: "secret" }, "2026-03-01").pipe(Effect.flip);
    expect(await Effect.runPromise(job)).toMatchObject({ feed: "t212", kind: "request" });
    expect(await Effect.runPromise(job)).toMatchObject({ feed: "t212", kind: "decode" });
  } finally {
    fetch.mockRestore();
  }
});

test("Nordea pending payments without a reference each keep their own row", async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign"],
  )) as CryptoKeyPair;
  const key = btoa(String.fromCharCode(...new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer)));
  const pending = (amount: string) => ({
    entry_reference: null,
    transaction_amount: { currency: "EUR", amount },
    credit_debit_indicator: "DBIT",
    status: "PDNG",
    transaction_date: "2026-12-04",
    booking_date: null,
    value_date: null,
  });
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({ transactions: [pending("3.1"), pending("0.15"), pending("3.1")], continuation_key: null }),
  );
  try {
    const [acct] = ebAccounts({
      [`Nordea/${SECONDARY_ID}`]: { id: "s", valid_until: "2099-01-01", accounts: [{ uid: "nordea", iban: "OLYA", currency: "EUR" }] },
    });
    const got = await Effect.runPromise(enableBanking({ key, appId: "app" }, acct, "2026-12-01", undefined));
    expect(got.rows.map((r) => [r.amount, r.pending])).toEqual([
      [-3.1, true],
      [-0.15, true],
      [-3.1, true],
    ]);
    expect(new Set(got.rows.map((r) => r.id)).size).toBe(3);
  } finally {
    fetch.mockRestore();
  }
});
