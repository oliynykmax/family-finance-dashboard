import { expect, test } from "bun:test";
import type { Model } from "../app/domain/contracts.ts";
import { serveAndroidApi } from "./android-api.ts";
import type { FinanceApi } from "./mcp-code.ts";

const merchant = (key: string) => ({
  id: key,
  date: "2026-12-11",
  amount: -20,
  brand: "Sample " + key,
  merchant: key,
  flow: "expense",
  category: "Groceries",
});
const model = {
  txns: [merchant("manual"), merchant("automatic")],
  deleted: [],
  accounts: {},
  spending: ["Groceries"],
  income: [],
} as unknown as Model;
const call = (manualPaymentLogos: NonNullable<FinanceApi["manualPaymentLogos"]>, category = "") =>
  serveAndroidApi(
    new Request("https://finance.example/mcp/android/v1/payments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ owner: "", search: "", type: "", month: "", account: "", category, place: "", merchant: "", offset: 0 }),
    }),
    {
      model: () => Promise.resolve(model),
      manualPaymentLogos,
      paymentLogos: () => Promise.reject(new Error("Must not load automatic brand assets")),
    } as unknown as FinanceApi,
    { email: "fixture@example.test", dashboardAccess: true },
    ["finance:read"],
    () => Promise.resolve(false),
  );

test("Payments bundles only custom logos for merchants in the returned rows", async () => {
  const keys: string[] = [];
  const response = await call((merchants) => {
    keys.push(...merchants);
    return Promise.resolve({ manual: "synthetic-base64" });
  });
  const result = await response.json<{ data: { shown: unknown[]; manualLogos: Record<string, string> } }>();
  expect(response.status).toBe(200);
  expect(new Set(keys)).toEqual(new Set(["manual", "automatic"]));
  expect(result.data.shown).toHaveLength(2);
  expect(result.data.manualLogos).toEqual({ manual: "synthetic-base64" });
});

test("Payments remains readable if the optional custom logo lookup fails", async () => {
  const response = await call(() => Promise.reject(new Error("fixture unavailable")));
  const result = await response.json<{ data: { shown: unknown[]; manualLogos?: unknown } }>();
  expect(response.status).toBe(200);
  expect(result.data.shown).toHaveLength(2);
  expect(result.data.manualLogos).toBeUndefined();
});

test("older Android versions still receive custom logos, not automatic ones", async () => {
  const request = new Request("https://finance.example/mcp/android/v1/payment-logos", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(["manual", "automatic"]),
  });
  const result = await serveAndroidApi(
    request,
    {
      manualPaymentLogos: () => Promise.resolve({ manual: "synthetic-base64" }),
      paymentLogos: () => Promise.reject(new Error("Must not load automatic brand assets")),
    } as unknown as FinanceApi,
    { email: "fixture@example.test", dashboardAccess: true },
    ["finance:read"],
    () => Promise.resolve(false),
  );
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ data: { manual: "synthetic-base64" } });
});
