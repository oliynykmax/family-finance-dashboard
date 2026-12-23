import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { BankConsent, parseSessions, publishSessionSecret, replaceSession, validatedCallback } from "./bank-consent.ts";

const now = Date.parse("2026-12-23T18:00:00Z");
const callback = "https://finance.example.invalid/bank/callback";
const expires = new Date(now + 10 * 86400_000).toISOString();
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

async function rejects(promise: Promise<unknown>, message: string) {
  const result = await promise.then(
    () => "resolved",
    (error: unknown) => (error instanceof Error ? error.message : "unknown error"),
  );
  expect(result).toContain(message);
}

function providerMock() {
  const calls: { path: string; body: Record<string, unknown> | undefined }[] = [];
  const request = ((input: string, init?: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe("https://api.enablebanking.com");
    const token = new Headers(init?.headers).get("Authorization")!.split(" ")[1];
    const parts = token.split(".");
    expect(verify("RSA-SHA256", Buffer.from(parts.slice(0, 2).join(".")), pair.publicKey, Buffer.from(parts[2], "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(parts[0], "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT", kid: "fixture-application" });
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ path: url.pathname, body });
    if (url.pathname === "/aspsps")
      return Promise.resolve(Response.json({ aspsps: [{ name: "Nordea", country: "FI", maximum_consent_validity: 180 * 86400 }] }));
    if (url.pathname === "/auth") return Promise.resolve(Response.json({ url: "https://auth.enablebanking.com/synthetic" }));
    if (url.pathname === "/sessions")
      return Promise.resolve(
        Response.json({
          session_id: "synthetic-new",
          aspsp: { name: "Nordea", country: "FI" },
          psu_type: "personal",
          access: { valid_until: expires },
          accounts: [{ uid: "synthetic-account", currency: "EUR", account_id: { iban: "TEST-IBAN" } }],
        }),
      );
    throw new Error("unexpected route");
  }) as typeof fetch;
  return { request, calls };
}
describe("Enable Banking authorization", () => {
  test("real JWT, provider maximum, state and code exchange", async () => {
    const { request, calls } = providerMock();
    const client = new BankConsent(pem, "fixture-application", request, () => now);
    const flow = await client.start("Nordea", "FI", callback);
    expect(flow.state.length).toBeGreaterThan(32);
    expect(calls[1].body).toEqual({
      access: { valid_until: new Date(now + (180 * 86400 - 30) * 1000).toISOString() },
      aspsp: { name: "Nordea", country: "FI" },
      state: flow.state,
      redirect_url: callback,
      psu_type: "personal",
    });
    await rejects(client.exchange(flow, callback + "?state=wrong&code=fixture"), "state mismatch");
    expect(calls.length).toBe(2);
    const session = await client.exchange(flow, callback + "?state=" + flow.state + "&code=fixture");
    expect(calls[2].body).toEqual({ code: "fixture" });
    expect(session).toEqual({
      id: "synthetic-new",
      valid_until: expires,
      accounts: [{ uid: "synthetic-account", currency: "EUR", iban: "TEST-IBAN" }],
    });
  });
  test("rejects callback surprises and expiry", () => {
    const flow = { callback, state: "state", deadline: now + 1 };
    for (const returned of [
      "http://finance.example.invalid/bank/callback?state=state&code=a",
      "https://finance.example.invalid.evil.test/bank/callback?state=state&code=a",
      "https://finance.example.invalid/other?state=state&code=a",
      callback + "?state=state&state=state&code=a",
      callback + "?state=state&code=a&code=b",
      callback + "?state=state&code=a#error",
      callback + "?state=state&error=access_denied",
    ])
      expect(() => validatedCallback(flow, returned, now)).toThrow();
    expect(() => validatedCallback(flow, callback + "?state=state&code=a", now + 2)).toThrow("expired");
  });
  test("renew preserves other members and account identity", () => {
    const account = { uid: "old-uid", iban: "TEST-IBAN", currency: "EUR" };
    const old = { id: "synthetic-old", valid_until: expires, accounts: [account] };
    const other = { ...old, id: "synthetic-other" };
    const sessions = parseSessions({ "Nordea/member1": old, "OP/member2": other });
    const replacement = { ...old, id: "synthetic-new", accounts: [{ ...account, uid: "new-uid" }] };
    const updated = replaceSession(sessions, "Nordea/member1", replacement);
    expect(updated["Nordea/member1"]).toEqual(replacement);
    expect(updated["OP/member2"]).toEqual(other);
    expect(() => replaceSession(sessions, "Nordea/member1", { ...replacement, accounts: [{ ...account, iban: "other-iban" }] })).toThrow(
      "omitted",
    );
    expect(sessions["Nordea/member1"]).toEqual(old);
  });
});

test("Cloudflare publish verifies target and submits only secret value", async () => {
  const cfg = {
    account: "a".repeat(32),
    store: "b".repeat(32),
    secret: "c".repeat(32),
    storeName: "store-fixture",
    secretName: "SESSION_FIXTURE",
    token: "fixture-token",
  };
  const sessions = parseSessions({
    "Nordea/member1": {
      id: "fixture-session",
      valid_until: expires,
      accounts: [{ uid: "fixture-account", iban: "TEST-IBAN", currency: "EUR" }],
    },
  });
  const calls: string[] = [];
  let wrong = true;
  let alreadyPending = false;
  const request = ((url: string, init?: RequestInit) => {
    calls.push(init?.method ?? "GET");
    expect(url.startsWith("https://api.cloudflare.com/client/v4/accounts/" + cfg.account)).toBe(true);
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fixture-token");
    if (!url.includes("/secrets/"))
      return Promise.resolve(Response.json({ success: true, result: { id: cfg.store, name: cfg.storeName } }));
    if (init?.method === "PATCH") {
      expect(typeof init.body).toBe("string");
      expect(JSON.parse(init.body as string)).toEqual({ value: JSON.stringify(sessions) });
    }
    return Promise.resolve(
      Response.json({
        success: true,
        result: {
          id: cfg.secret,
          name: wrong ? "wrong-secret" : cfg.secretName,
          store_id: cfg.store,
          status: init?.method === "PATCH" || alreadyPending ? "pending" : "active",
        },
      }),
    );
  }) as typeof fetch;
  await rejects(publishSessionSecret(cfg, sessions, request), "Secret does not match");
  expect(calls).toEqual(["GET", "GET"]);
  wrong = false;
  alreadyPending = true;
  await rejects(publishSessionSecret(cfg, sessions, request), "already pending");
  expect(calls).toEqual(["GET", "GET", "GET", "GET"]);
  alreadyPending = false;
  expect(await publishSessionSecret(cfg, sessions, request)).toBe("pending");
  expect(calls).toEqual(["GET", "GET", "GET", "GET", "GET", "GET", "PATCH"]);
  await rejects(publishSessionSecret(cfg, {}, request), "empty session");
  const large = parseSessions({
    "OP/member1": {
      id: "fixture",
      valid_until: expires,
      accounts: Array.from({ length: 200 }, () => ({ uid: "x".repeat(500), currency: "EUR", iban: null })),
    },
  });
  await rejects(publishSessionSecret(cfg, large, request), "64 KiB");
  expect(calls).toHaveLength(7);
});
