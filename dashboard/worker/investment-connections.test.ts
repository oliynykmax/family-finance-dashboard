import { test, expect, spyOn } from "bun:test";
import { Effect } from "effect";
import { PRIMARY_ID } from "../app/domain/Identity.ts";
import { fromT212, fromBybitCard } from "../core/feeds.ts";
import { investmentConnections } from "./investment-connections.ts";
import { t212 } from "./banks.ts";
import { accountCatalog, familyPeer } from "../core/model.ts";

const config = {
  feeds: { trading212: true, bybit: true },
  secretNames: { t212Id: "LEGACY_T_ID", t212Secret: "LEGACY_T_KEY", bybitId: "LEGACY_B_ID", bybitSecret: "LEGACY_B_KEY" },
  trading212Secrets: { other: { id: "OTHER_T_ID", secret: "OTHER_T_KEY" } },
  bybitSecrets: { third: { id: "THIRD_B_ID", secret: "THIRD_B_KEY" } },
};
test("legacy and per-member investment account IDs are isolated and share no secret names", () => {
  const result = investmentConnections(config, PRIMARY_ID);
  expect(result.map(({feed, owner}) => [feed, owner])).toEqual([["t212", PRIMARY_ID], ["bybit", PRIMARY_ID], ["t212_other", "other"], ["bybit_third", "third"]]);
  expect(() => investmentConnections({ ...config, trading212Secrets: { other: {id:"LEGACY_T_ID", secret:"OTHER_T_KEY"} } }, PRIMARY_ID)).toThrow("shared");
  expect(() => investmentConnections({ ...config, bybitSecrets: { joint: { id:"OTHER_B_ID", secret:"OTHER_B_KEY" } } }, PRIMARY_ID)).toThrow("member ID");
});
test("same transaction reference across members cannot produce the same ledger ID", () => {
  const t = { type:"WITHDRAW", currency:"EUR", amount:-10, reference:"same", dateTime:"2026-12-13T12:00:00Z" };
  expect(fromT212(t).id).toBe("t212:same");
  expect(fromT212(t, "t212_other", "other")).toMatchObject({id:"t212_other:same", account:"t212_other", owner:"other", amount:-10});
  expect(() => fromT212({...t, currency:"USD"})).toThrow("EUR");
  const card = {reference:"same", timestamp:1760000000, amount:-3};
  expect(fromBybitCard(card).id).toBe("bybit:funding:same");
  expect(fromBybitCard(card, "bybit_third", "third")).toMatchObject({id:"bybit_third:funding:same", owner:"third"});
});
test("Trading 212 refresh uses the actual connection and stable account identity", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
    items: [{ type:"WITHDRAW", currency:"EUR", amount:-10, reference:"same", dateTime:"2026-12-13T12:00:00Z" }],
    nextPagePath:null,
  })));
  try {
    const result = await Effect.runPromise(t212({id:"synthetic-id",secret:"synthetic-key"}, "2026-12-01", "t212_other", "other"));
    expect(result.feed).toBe("t212_other");
    expect(result.accounts).toEqual(["t212_other"]);
    expect(result.rows[0]).toMatchObject({owner:"other", account:"t212_other"});
  } finally { fetch.mockRestore(); }
});
test("member-specific account catalog and own-broker transfer preserve ownership", () => {
  const roster = { members:[{id:"alex",label:"Alex"},{id:"other",label:"Other"}], joint:false };
  expect(accountCatalog(roster)["t212_other"][0]).toContain("Other");
  const payment = { account:"op_other", owner:"other", merchant:"adyen", kind:"" };
  expect(familyPeer(payment, {}, [], ["alex", "other"], new Set(["t212_other"]))).toBe("self");
});
