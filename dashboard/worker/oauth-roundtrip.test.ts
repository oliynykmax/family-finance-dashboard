import { Database } from "bun:sqlite";
import { expect, mock, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import * as Effect from "effect/Effect";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { PRIMARY_ID } from "../app/domain/Identity.ts";
import type { Edit, RawRow, Rules } from "../app/domain/contracts.ts";
import { buildModel } from "../core/model.ts";
import { upsertTxnQuery } from "./txns.ts";
import { analyticsExclusionWrite, readAnalyticsExclusionsQuery } from "./analytics-exclusions.ts";
import type { AnalyticsExclusion } from "../app/domain/contracts.ts";
import * as Auth from "./auth.ts";
import { serveNativeAndroidUpdate } from "./android-release.ts";
import type { FinanceApi, McpEnv } from "./mcp.ts";

await mock.module("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
const { handle } = await import("./mcp.ts");

const origin = "https://finance.example.test";
const resource = origin + "/mcp";
const redirectUri = origin + "/android/sign-in";
const issuer = "https://oidc.example.test";
const config = { issuer, clientId: "client", clientSecret: "secret", sessionSecret: "session-secret" };
const cookies = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const b64 = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const digest = async (s: string) => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

function memoryKv() {
  const values = new Map<string, string>();
  return {
    get: (name: string, type?: string | { type?: string }) => {
      const mode = typeof type === "object" ? type.type : type;
      const value = values.get(name);
      return Promise.resolve(value === undefined ? null : mode === "json" ? (JSON.parse(value) as unknown) : value);
    },
    put: (name: string, value: string) => {
      values.set(name, value);
      return Promise.resolve();
    },
    delete: (name: string) => {
      values.delete(name);
      return Promise.resolve();
    },
    list: () => Promise.resolve({ keys: [], list_complete: true }),
  } as unknown as KVNamespace;
}

test("fresh database: OIDC sign-in, OAuth consent and MCP / Android read-write-update roundtrip", async () => {
  const db = new Database(":memory:");
  const oldFetch = globalThis.fetch;
  try {
    const directory = `${import.meta.dir}/../migrations`;
    for (const name of readdirSync(directory)
      .filter((n) => n.endsWith(".sql"))
      .sort()) {
      db.exec(readFileSync(`${directory}/${name}`, "utf8"));
    }
    const row: RawRow = {
      id: "fixture-only",
      date: "2026-12-01",
      seq: 1,
      account: "op",
      owner: PRIMARY_ID,
      amount: -12.34,
      amount_orig: -12.34,
      currency: "EUR",
      counterparty: "Fixture store",
      kind: "CARD PAYMENT",
      details: "",
      party: "",
      iban: "",
      merchant: "fixture store",
      source: "fixture",
    };
    db.query(upsertTxnQuery).run(row.id, row.account, row.date, row.source, 0, "2026-12-01", JSON.stringify(row), "2026-12-01");
    const rules: Omit<Rules, "logos"> = {
      merchants: { "fixture store": { category: "Groceries" } },
      brands: {},
      offsets: [],
      rebook: [],
      overrides: [],
      places: { online: [], brand_city: {}, points: {} },
    };
    const model = () =>
      buildModel(
        db
          .query("SELECT row FROM txns ORDER BY id")
          .all()
          .map((r) => JSON.parse((r as { row: string }).row) as RawRow),
        rules,
        { edits: db.query("SELECT target, category, email, at FROM edits").all() as (typeof Edit.Type)[], analyticsExclusions: db.query(readAnalyticsExclusionsQuery).all() as (typeof AnalyticsExclusion.Type)[] },
      );
    const api: FinanceApi = {
      model: () => Promise.resolve(model()),
      plan: () => Promise.resolve({ plans: [], items: [] }),
      savePlan: () => Promise.reject(new Error("unused")),
      netWorth: () => Promise.resolve({ accounts: [], history: [], transit: 0, snapshotAt: null, unavailable: 0 }),
      feeds: () => Promise.resolve([]),
      refresh: () => Promise.resolve({ refreshed: false }),
      setCategory: () => Promise.reject(new Error("unused")),
      savePaymentEdits: (changes, email, exclusion) => {
        db.transaction(() => {
          for (const { target, category } of changes)
            if (category === null) db.query("DELETE FROM edits WHERE target=?").run(target);
            else
              db.query(
                "INSERT INTO edits(target,category,email,at) VALUES (?,?,?,?) ON CONFLICT(target) DO UPDATE SET category=excluded.category",
              ).run(target, category, email, new Date().toISOString());
          if (exclusion) {
            const write = analyticsExclusionWrite(exclusion, email, new Date().toISOString());
            db.query(write.sql).run(...write.params);
          }
        })();
        return Promise.resolve();
      },
      deletions: () => Promise.resolve([]),
      setDeleted: () => Promise.reject(new Error("unused")),
    };
    const apk = new Uint8Array([0x50, 0x4b, 1, 2]);
    const binary = origin + "/mcp/android/update/apk/1/FamilyFinance-" + "a".repeat(64) + ".apk";
    const env: McpEnv = { OAUTH_KV: memoryKv() };
    const ctx = { waitUntil: (_: Promise<unknown>) => {}, passThroughOnException: () => {} } as ExecutionContext;
    const request = async (req: Request) =>
      handle(
        req,
        env,
        ctx,
        api,
        await Effect.runPromise(Auth.sessionEmail(req, config.sessionSecret)),
        () => Promise.resolve(false),
        (r, allowed) => serveNativeAndroidUpdate(r, allowed, { get: () => Promise.resolve(apk.buffer) }),
      );

    expect((await request(new Request(resource))).status).toBe(401);
    expect((await request(new Request(origin + "/mcp/android/v1/snapshot"))).status).toBe(401);
    expect((await request(new Request(binary))).status).toBe(401);
    const discovery = await request(new Request(origin + "/.well-known/oauth-authorization-server"));
    expect(discovery.status).toBe(200);
    expect(await discovery.json()).toMatchObject({
      authorization_endpoint: origin + "/authorize",
      token_endpoint: origin + "/oauth/token",
      registration_endpoint: origin + "/oauth/register",
    });

    const register = async () => {
      const response = await request(
        new Request(origin + "/oauth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            client_name: "Synthetic roundtrip",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
        }),
      );
      expect(response.status).toBe(201);
      return (await response.json<{ client_id: string }>()).client_id;
    };

    // Start the genuine application OIDC flow; mock only the external identity provider.
    const email = [...Auth.ALLOWED][0];
    const login = await Effect.runPromise(Auth.startAccessSignIn(new Request(origin + "/auth/access"), config));
    expect(login.status).toBe(302);
    const upstream = new URL(login.headers.get("location")!);
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "fixture", alg: "RS256", use: "sig" };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === issuer + "/jwks") return Response.json({ keys: [jwk] });
      if (url !== issuer + "/token") throw new Error("Unexpected outbound request in fixture");
      const form = init?.body as URLSearchParams;
      expect(await digest(form.get("code_verifier")!)).toBe(upstream.searchParams.get("code_challenge")!);
      return Response.json({
        id_token: await new SignJWT({ email, nonce: upstream.searchParams.get("nonce")! })
          .setProtectedHeader({ alg: "RS256", kid: "fixture" })
          .setIssuer(issuer)
          .setAudience(config.clientId)
          .setSubject("synthetic")
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(privateKey),
      });
    }) as typeof fetch;
    const signedIn = await Effect.runPromise(
      Auth.callback(
        new Request(origin + "/auth/callback?code=fixture&state=" + upstream.searchParams.get("state"), {
          headers: { cookie: cookies(login) },
        }),
        config,
      ),
    );
    expect(signedIn.status).toBe(302);
    const session = cookies(signedIn);
    expect(await Effect.runPromise(Auth.sessionEmail(new Request(origin, { headers: { cookie: session } }), config.sessionSecret))).toBe(
      email,
    );

    async function consent(scopes: string[]) {
      const client = await register();
      const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
      const url = new URL("/authorize", origin);
      url.search = new URLSearchParams({
        client_id: client,
        redirect_uri: redirectUri,
        resource,
        response_type: "code",
        scope: scopes.join(" "),
        state: "fixture-state",
        code_challenge: await digest(verifier),
        code_challenge_method: "S256",
      }).toString();
      const anonymous = await request(new Request(url));
      expect(anonymous.status).toBe(302);
      expect(new URL(anonymous.headers.get("location")!).pathname).toBe("/auth/login");
      const page = await request(new Request(url, { headers: { cookie: session } }));
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain("Allow Synthetic roundtrip to access the finance dashboard?");
      const deal = html.match(/name="handle" value="([^"]+)"/)?.[1];
      expect(deal).toBeString();
      const form = new URLSearchParams({ handle: deal!, decision: "approve", planAndPaymentWrites: "1" });
      for (const scope of scopes) form.append("scope", scope);
      const headers = { cookie: session + "; " + cookies(page) };
      const approved = await request(new Request(origin + "/authorize", { method: "POST", headers, body: form }));
      expect(approved.status).toBe(302);
      const callback = new URL(approved.headers.get("location")!);
      expect(callback.searchParams.get("state")).toBe("fixture-state");
      expect(callback.origin + callback.pathname).toBe(redirectUri);
      const code = callback.searchParams.get("code");
      expect(code).toBeString();
      const tokenForm = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client,
        redirect_uri: redirectUri,
        resource,
        code: code!,
        code_verifier: verifier,
      });
      const token = await request(new Request(origin + "/oauth/token", { method: "POST", body: tokenForm }));
      expect(token.status).toBe(200);
      const tokens = await token.json<{ access_token: string; refresh_token: string }>();
      expect(tokens.access_token).toBeString();
      expect(tokens.refresh_token).toBeString();
      const replay = await request(new Request(origin + "/oauth/token", { method: "POST", body: tokenForm }));
      expect(replay.status).toBe(400);
      return tokens.access_token;
    }
    const reader = await consent(["finance:read"]);
    const writer = await consent(["finance:read", "finance:write"]);
    const android = (token: string, path: string, body?: unknown) =>
      request(
        new Request(origin + "/mcp/android/v1/" + path, {
          ...(body !== undefined ? { method: "POST", body: JSON.stringify(body) } : {}),
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        }),
      );
    const read = await android(reader, "snapshot");
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      data: { payments: [["2026-12-01", expect.any(String), "Groceries", -12.34, expect.any(String), false, "expense"]] },
    });
    const edits = [{ target: "row:fixture-only", category: "Transport" }];
    expect((await android(reader, "payment-edits", edits)).status).toBe(403);
    expect((await android(writer, "payment-edits", edits)).status).toBe(200);
    expect((await android(reader, "snapshot")).status).toBe(200);
    expect(await (await android(reader, "snapshot")).json()).toMatchObject({
      data: { payments: [["2026-12-01", expect.any(String), "Transport", -12.34, expect.any(String), false, "expense"]] },
    });
    const envelope = { changes: [{ target: "row:fixture-only", category: "Groceries" }], analyticsExclusion: { id: "fixture-only", excluded: true } };
    expect((await android(reader, "payment-edits", envelope)).status).toBe(403);
    expect((await android(writer, "payment-edits", { ...envelope, analyticsExclusion: { id: "missing", excluded: true } })).status).toBe(422);
    expect(model().txns.find(t => t.id === "fixture-only")?.category).toBe("Transport");
    expect((await android(writer, "payment-edits", envelope)).status).toBe(200);
    expect(model().txns.find(t => t.id === "fixture-only")).toMatchObject({ category: "Groceries", excludedFromAnalytics: true });
    expect((await android(writer, "payment-edits", { changes: edits, analyticsExclusion: { id: "fixture-only", excluded: false } })).status).toBe(200);
    expect(model().txns.find(t => t.id === "fixture-only")?.excludedFromAnalytics).toBeUndefined();
    const mcp = async (method: string, params: unknown, id: number) => {
      const response = await request(
        new Request(resource, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + reader,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2025-11-25",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        }),
      );
      expect(response.status).toBe(200);
      const text = await response.text();
      const data = text.startsWith("{")
        ? text
        : text
            .split("\n")
            .find((s) => s.startsWith("data: "))
            ?.slice(6);
      return JSON.parse(data!) as { result: { content?: { text: string }[]; tools?: { name: string }[]; protocolVersion?: string } };
    };
    expect(
      (await mcp("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fixture", version: "1" } }, 1))
        .result.protocolVersion,
    ).toBeString();
    expect((await mcp("tools/list", {}, 2)).result.tools?.some((t) => t.name === "code")).toBe(true);
    const call = await mcp(
      "tools/call",
      {
        name: "code",
        arguments: {
          code: "async () => { const rows = await finance.transactions({}); return rows.map(r => ({ id: r.id, category: r.category })); }",
        },
      },
      3,
    );
    expect(JSON.parse(call.result.content![0].text)).toEqual({ result: [{ id: "fixture-only", category: "Transport" }] });
    const download = await request(new Request(binary, { headers: { Authorization: "Bearer " + reader } }));
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(apk);
    expect(download.headers.get("content-type")).toBe("application/vnd.android.package-archive");
  } finally {
    globalThis.fetch = oldFetch;
    db.close();
  }
}, 30_000);
