import { afterEach, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import * as Auth from "./auth.ts";

const issuer = "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client";
const config = { issuer, clientId: "client", clientSecret: "secret", sessionSecret: "session-secret" };
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("Access login checks state, nonce, issuer and audience before creating a session", async () => {
  const login = await Effect.runPromise(
    Auth.startAccessSignIn(new Request("https://fin.example/auth/access?next=%2Fauthorize%3Fclient_id%3Dtest"), config),
  );
  const authorize = new URL(login.headers.get("location")!);
  expect(authorize.origin + authorize.pathname).toBe(`${issuer}/authorization`);
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  for (const cookie of login.headers.getSetCookie()) expect(cookie).toContain("; Max-Age=600; HttpOnly; Secure; SameSite=Lax");
  const cookies = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const nonce = authorize.searchParams.get("nonce")!;
  const state = authorize.searchParams.get("state")!;
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "key", alg: "RS256", use: "sig" };
  let audience = "client";
  let tokenIssuer = issuer;
  let tokenNonce = nonce;
  let signingKey = privateKey;
  const otherKey = (await generateKeyPair("RS256")).privateKey;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if ((input instanceof Request ? input.url : input.toString()).endsWith("/jwks")) return Response.json({ keys: [jwk] });
    const token = await new SignJWT({ email: [...Auth.ALLOWED][0], nonce: tokenNonce })
      .setProtectedHeader({ alg: "RS256", kid: "key" })
      .setIssuer(tokenIssuer)
      .setAudience(audience)
      .setSubject("user")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(signingKey);
    return Response.json({ id_token: token });
  }) as typeof fetch;
  const callback = (s: string) => new Request(`https://fin.example/auth/callback?code=code&state=${s}`, { headers: { cookie: cookies } });
  expect((await Effect.runPromise(Auth.callback(callback("wrong"), config))).status).toBe(400);
  audience = "other";
  expect((await Effect.runPromise(Auth.callback(callback(state), config))).status).toBe(403);
  audience = "client";
  tokenIssuer = "https://wrong.example";
  expect((await Effect.runPromise(Auth.callback(callback(state), config))).status).toBe(403);
  tokenIssuer = issuer;
  tokenNonce = "wrong";
  expect((await Effect.runPromise(Auth.callback(callback(state), config))).status).toBe(403);
  tokenNonce = nonce;
  signingKey = otherKey;
  expect((await Effect.runPromise(Auth.callback(callback(state), config))).status).toBe(403);
  signingKey = privateKey;
  const response = await Effect.runPromise(Auth.callback(callback(state), config));
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/authorize?client_id=test");
  const session = response.headers.getSetCookie().find((c) => c.startsWith("access_session="))!;
  expect(session).toContain("; Max-Age=86400; HttpOnly; Secure; SameSite=Lax");
  expect(response.headers.getSetCookie().filter((c) => !c.startsWith("access_session="))).toHaveLength(4);
  for (const cookie of response.headers.getSetCookie().filter((c) => !c.startsWith("access_session=")))
    expect(cookie).toContain("; Max-Age=0;");
  expect(Auth.logout().headers.getSetCookie()[0]).toContain("access_session=; Path=/; Max-Age=0;");
  expect(
    await Effect.runPromise(Auth.sessionEmail(new Request("https://fin.example", { headers: { cookie: session } }), config.sessionSecret)),
  ).toBe([...Auth.ALLOWED][0]);
});
