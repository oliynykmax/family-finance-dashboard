import { describe, expect, mock, test } from "bun:test";
import { serveNativeAndroidUpdate } from "./android-release.ts";
import type { FinanceApi, McpEnv } from "./mcp.ts";

await mock.module("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
const { getOAuthApi } = await import("@cloudflare/workers-oauth-provider");
const { handle } = await import("./mcp.ts");

const origin = "https://finance.example.test";
const resource = origin + "/mcp";
const binaryUrl = origin + "/mcp/android/update/apk/14/FamilyFinance-" + "a".repeat(64) + ".apk";
const redirectUri = origin + "/android/sign-in";
const scope = ["finance:read"];
const email = "fixture@example.com";

function fixture(apiOverride?: FinanceApi) {
  const values = new Map<string, string>();
  const kv = {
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
  };
  const env = { OAUTH_KV: kv as unknown as KVNamespace };
  const ctx = { waitUntil: (_: Promise<unknown>) => {}, passThroughOnException: () => {} } as ExecutionContext;
  const helpers = getOAuthApi<McpEnv>(
    {
      apiRoute: "/mcp",
      apiHandler: { fetch: () => new Response(null, { status: 501 }) },
      defaultHandler: { fetch: () => new Response(null, { status: 404 }) },
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      scopesSupported: [...scope, "finance:write", "finance:logos:write"],
      requiredScopes: scope,
      resourceMetadata: { resource, resource_name: "Finance Dashboard" },
    },
    env,
  );
  const api =
    apiOverride ??
    new Proxy({} as FinanceApi, {
      get: () => {
        throw new Error("APK requests must not access the finance model");
      },
    });
  const keys: string[] = [];
  const apk = new Uint8Array([0x50, 0x4b, 1, 2]);
  const handleRequest = (req: Request) =>
    handle(
      req,
      env,
      ctx,
      api,
      undefined,
      () => Promise.resolve(false),
      (req, allowed) =>
        serveNativeAndroidUpdate(req, allowed, {
          get: (key) => {
            keys.push(key);
            return Promise.resolve(apk.buffer);
          },
        }),
    );
  async function androidToken(dashboardAccess: boolean, grants = scope) {
    const client = await helpers.createClient({
      tokenEndpointAuthMethod: "none",
      redirectUris: [redirectUri],
      grantTypes: ["authorization_code"],
      responseTypes: ["code"],
    });
    const verifier = "v".repeat(43);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const challenge = btoa(String.fromCharCode(...digest))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    const { redirectTo } = await helpers.completeAuthorization({
      request: {
        responseType: "code",
        clientId: client.clientId,
        issuer: origin,
        redirectUri,
        resource,
        scope: grants,
        state: "fixture-state",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
      },
      userId: email,
      scope: grants,
      props: { email, dashboardAccess },
      metadata: {},
      revokeExistingGrants: false,
    });
    const code = new URL(redirectTo).searchParams.get("code")!;
    const response = await handleRequest(
      new Request(origin + "/oauth/token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client.clientId,
          redirect_uri: redirectUri,
          resource,
          code,
          code_verifier: verifier,
        }),
      }),
    );
    const body = await response.json<{ access_token?: string }>();
    expect(response.status).toBe(200);
    expect(body.access_token).toBeString();
    return body.access_token!;
  }
  return { handleRequest, androidToken, keys, apk };
}

describe("Android release OAuth boundary", () => {
  test("requires a real bearer before touching the release store", async () => {
    const { handleRequest, keys } = fixture();
    for (const headers of [{ Cookie: "dashboard=irrelevant" }, { Authorization: "Bearer not-a-token" }] as HeadersInit[]) {
      const response = await handleRequest(new Request(binaryUrl, { headers }));
      expect(response.status).toBe(401);
      expect(response.headers.get("location")).toBeNull();
    }
    expect(keys).toEqual([]);
  });

  test("uses an existing scoped, /mcp-audience Android grant with no new consent or redirect", async () => {
    const { handleRequest, androidToken, keys, apk } = fixture();
    const access = await androidToken(true);
    const response = await handleRequest(new Request(binaryUrl, { headers: { Authorization: `Bearer ${access}` } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/vnd.android.package-archive");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(apk);
    expect(keys).toEqual(["family-finance/android/14/FamilyFinance-" + "a".repeat(64) + ".apk"]);
  });

  test("a legacy grant without dashboard access cannot read the APK", async () => {
    const { handleRequest, androidToken, keys } = fixture();
    const access = await androidToken(false);
    const response = await handleRequest(new Request(binaryUrl, { headers: { Authorization: `Bearer ${access}` } }));
    expect(response.status).toBe(403);
    expect(keys).toEqual([]);
  });
});

describe("direct Android JSON API with existing OAuth tokens", () => {
  const route = origin + "/mcp/android/v1/";
  test("a held read grant reaches the API without MCP headers", async () => {
    const { handleRequest, androidToken } = fixture({
      plan: () => Promise.resolve({ plans: [], items: [] }),
    } as unknown as FinanceApi);
    const access = await androidToken(true);
    const headers = { Authorization: `Bearer ${access}`, "Content-Type": "application/json" };
    const response = await handleRequest(
      new Request(route + "analytics", { method: "POST", headers, body: JSON.stringify({ code: "not an analytics request" }) }),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const noBearer = await handleRequest(new Request(route + "snapshot", { headers: { Cookie: "dashboard=irrelevant" } }));
    expect(noBearer.status).toBe(401);
  });

  test("read grants cannot edit, delete, save plans or upload a logo", async () => {
    const { handleRequest, androidToken } = fixture();
    const access = await androidToken(true);
    for (const action of ["payment-edits", "save-plan", "payment-deletion", "merchant-logo"]) {
      const req = new Request(route + action, {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
        body: "{}",
      });
      expect((await handleRequest(req)).status).toBe(403);
    }
    const legacy = await androidToken(false);
    expect((await handleRequest(new Request(route + "snapshot", { headers: { Authorization: `Bearer ${legacy}` } }))).status).toBe(403);
  });
});
