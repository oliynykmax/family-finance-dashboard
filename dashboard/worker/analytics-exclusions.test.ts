import { expect, test } from "bun:test";
import { PRIMARY_ID } from "../app/domain/Identity.ts";
import type { RawRow, Rules } from "../app/domain/contracts.ts";
import { buildModel } from "../core/model.ts";
import { monthSpending } from "../app/domain/Spending.ts";
import { monthTotals } from "../app/domain/History.ts";
import { forecastFor } from "../app/domain/Forecast.ts";
import { scoped } from "../app/components/stats/data.ts";
import { financeFunctions, READ, WRITE, type FinanceApi } from "./mcp-code.ts";
import { serveAndroidApi } from "./android-api.ts";
import { analytics, payments, snapshot } from "./android-views.ts";
import { parseAnalyticsExclusionChange, type AnalyticsExclusionChange } from "./analytics-exclusions.ts";
const today = "2026-12-12";
const month = "2026-12";
function row(id: string, amount: number): RawRow {
  return { id, date: today, account: "op", owner: PRIMARY_ID, amount, amount_orig: amount, currency: "EUR", counterparty: id, kind: "CARD PAYMENT", details: "", party: "", iban: "", merchant: id, source: "fixture" };
}
const rules: Rules = { merchants: { shop: { category: "Groceries" }, pending: { category: "Groceries" }, refund: { category: "Groceries" }, salary: { category: "Salary", income_category: "Salary" } }, brands: {}, offsets: [], rebook: [], overrides: [], logos: {}, places: { online: [], brand_city: {}, points: {} } };
const rows = [row("shop", -40), row("refund", 5), row("salary", 100), {...row("pending", -7), pending: true as const}];
const changes = new Map<string, {id: string; email: string; at: string}>();
const model = () => buildModel(rows, rules, { today, analyticsExclusions: [...changes.values()] });
const makeData = () => ({model: model(), feeds: [], logos: {}, checkedAt: null});
const set = (change: AnalyticsExclusionChange, email: string) => {
  if (change.excluded) changes.set(change.id, {id:change.id,email,at:today}); else changes.delete(change.id);
  return Promise.resolve();
};
const api: FinanceApi = {model: () => Promise.resolve(model()), plan: () => Promise.resolve({plans: [], items: []}), savePlan: () => Promise.reject(new Error("unused")), netWorth: () => Promise.resolve({accounts: [{feed:"op",currency:"EUR",amount:58,eur:58,asOf:today}], history: [], transit:0,snapshotAt:today,unavailable:0}), refresh: () => Promise.resolve({refreshed:false}), feeds: () => Promise.resolve([]), setCategory: () => Promise.reject(new Error("unused")), deletions: () => Promise.resolve([]), setDeleted: () => Promise.reject(new Error("unused")), setAnalyticsExcluded: set, savePaymentEdits: async (edits, email, exclusion) => { if (edits.length) throw new Error("Unexpected edit"); if (exclusion) await set(exclusion, email); }};
const filter = {search:"",type:"",month,category:"",account:"",owner:"",place:"",merchant:"",offset:0};
const grant = {email:"fixture@example.test",dashboardAccess:true,planAndPaymentWrites:false};
const call = (route:string, input:unknown, scopes:string[]) => serveAndroidApi(new Request("https://fixture.example.test/mcp/android/v1/"+route,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)}),api,grant,scopes,()=>Promise.resolve(false));

test("analytics and planning omit selected rows, full payment history and net worth do not", async () => {
  changes.clear();
  const before = model();
  const data = () => makeData();
  const f = financeFunctions(api, grant.email, [READ, WRITE], true);
  const worth = await f.netWorth();
  const beforeTotals = monthTotals(before.txns,"all",[month],today)[0];
  const beforeForecast = forecastFor(data(),"all");
  expect(beforeTotals.earned).toBe(100);
  expect(beforeTotals.spent).toBe(42);
  expect(await f.setPaymentAnalyticsExcluded({id:"shop",excluded:true})).toEqual({saved:true});
  expect(await f.setPaymentAnalyticsExcluded({id:"salary",excluded:true})).toEqual({saved:true});
  const after = model();
  expect(after.accounts).toEqual(before.accounts);
  expect(after.txns.map(({excludedFromAnalytics:_, ...t})=>t)).toEqual([...before.txns]);
  expect(monthSpending(after.txns,"all",month,today)).toEqual([{category:"Groceries",amount:2}]);
  expect(monthTotals(after.txns,"all",[month],today)[0]).toEqual({month,earned:0,spent:2});
  expect(scoped({data:data(),member:"all",period:month}).map(t=>t.id)).toEqual(["pending","refund"]);
  expect(forecastFor(data(),"all").soFar).toBeLessThan(beforeForecast.soFar);
  expect(await f.netWorth()).toEqual(worth);
  const snap = await snapshot({ ...f, plan: () => f.plan(month) });
  expect(snap.income).toBe(0);
  expect(snap.payments).toHaveLength(4);
  expect(await f.transactions({analyticsOnly:true})).toHaveLength(2);
  expect(await f.transactions({})).toHaveLength(4);
  const report = await analytics(f,month,"","",today,"");
  expect(report.total).toEqual([2,0]);
  expect((await payments(f,filter)).shown.find(t=>t.id==="shop")?.excludedFromAnalytics).toBe(true);
  expect((await payments(f,{...filter,reportThrough:today})).shown.map(t=>t.id).sort()).toEqual(["pending","refund"]);
  await f.setPaymentAnalyticsExcluded({id:"shop",excluded:false});
  await f.setPaymentAnalyticsExcluded({id:"salary",excluded:false});
  expect(model()).toEqual(before);
});

test("Android route requires edit permission, validates IDs, saves exclusion and restores via the real handler", async () => {
  changes.clear();
  expect(parseAnalyticsExclusionChange({id:"shop",excluded:1})).toBeNull();
  expect((await call("payment-analytics-exclusion",{id:"shop",excluded:true},[READ])).status).toBe(403);
  expect((await call("payment-analytics-exclusion",{id:"unknown",excluded:true},[READ,WRITE])).status).toBe(422);
  expect((await call("payment-analytics-exclusion",{id:"shop",excluded:true},[READ,WRITE])).status).toBe(200);
  const ledger = await call("payments",filter,[READ]);
  const body = await ledger.json<{data:{shown:Array<{id:string;excludedFromAnalytics:boolean}>}}>();
  expect(body.data.shown.find(t=>t.id==="shop")?.excludedFromAnalytics).toBe(true);
  const summary = await call("analytics",{month,owner:"",category:"",today,merchant:""},[READ]);
  expect((await summary.json<{data:{total:number[]}}>()).data.total).toEqual([2,100]);
  expect((await call("payment-analytics-exclusion",{id:"shop",excluded:false},[READ,WRITE])).status).toBe(200);
  expect(model().txns.find(t=>t.id==="shop")?.excludedFromAnalytics).toBeUndefined();
});

test("Native save accepts an exclusion-only draft, validates the whole envelope before writing", async () => {
  changes.clear();
  const draft = {changes: [], analyticsExclusion: {id:"shop", excluded:true}};
  expect((await call("payment-edits",draft,[READ])).status).toBe(403);
  expect((await call("payment-edits",{...draft,changes:[{target:"invalid",category:"Groceries"}]},[READ,WRITE])).status).toBe(422);
  expect(changes.size).toBe(0);
  expect((await call("payment-edits",draft,[READ,WRITE])).status).toBe(200);
  expect(model().txns.find(t=>t.id==="shop")?.excludedFromAnalytics).toBe(true);
  expect((await call("payment-edits",{changes:[],analyticsExclusion:{id:"shop",excluded:false}},[READ,WRITE])).status).toBe(200);
  expect(changes.size).toBe(0);
});
