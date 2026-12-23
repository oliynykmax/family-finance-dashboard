// Cloudflare Access OIDC sign-in. The session is a signed cookie (email and expiry, HMAC-SHA256), so nothing is
// stored server side; signing out clears the cookie.
import * as Effect from "effect/Effect";
import { createRemoteJWKSet, jwtVerify } from "jose";

import { instance } from "./instance.ts";
export const ALLOWED = new Set(instance.allowedEmails.map((email) => email.toLowerCase()));
const SESSION = "access_session";
const STATE = "oauth_state";
const NEXT = "signin_next"; // where to go after signing in: a same-site path, such as an MCP client's /authorize
const VERIFIER = "oauth_verifier";
const NONCE = "oauth_nonce";
const SESSION_DAYS = 1;

const enc = new TextEncoder();
const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

let hmacKey: Promise<CryptoKey> | undefined;
const key = (secret: string) =>
  (hmacKey ??= crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]));

const sign = async (secret: string, data: string) =>
  b64url(new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(data))));

export function cookie(req: Request, name: string) {
  for (const part of (req.headers.get("cookie") ?? "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (part.slice(0, i) === name) return part.slice(i + 1);
  }
  return undefined;
}

const setCookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; Member A-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

/** The signed-in email, or undefined. */
export const sessionEmail = (req: Request, secret: string) =>
  Effect.promise(async () => {
    const raw = cookie(req, SESSION);
    if (!raw) return undefined;
    const [body, sig] = raw.split(".");
    if (!body || !sig) return undefined;
    const ok = await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig), enc.encode(body));
    if (!ok) return undefined;
    const { e, x } = JSON.parse(new TextDecoder().decode(fromB64url(body))) as { e: string; x: number };
    return x > Date.now() && ALLOWED.has(e) ? e : undefined;
  });

/** A key only this Worker can compute, for URLs that must stay unguessable (the Monobank webhook). */
export const derivedKey = (secret: string, purpose: string) => Effect.promise(async () => (await sign(secret, purpose)).slice(0, 32));

export interface Access {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly sessionSecret: string;
  readonly issuer: string;
}

/** A path on this site to return to, or "/" for anything else (an absolute or protocol-relative URL). */
const decoded = (s: string | undefined) => {
  try {
    return decodeURIComponent(s ?? "");
  } catch {
    return "";
  }
};

export const safeNext = (next: string | null | undefined) => (next && /^\/(?![/\\])/.test(next) ? next : "/");

export const startAccessSignIn = (req: Request, g: Access) =>
  Effect.promise(async () => {
    const origin = new URL(req.url).origin;
    const next = safeNext(new URL(req.url).searchParams.get("next"));
    const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const nonce = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))));
    const url = new URL(`${g.issuer}/authorization`);
    url.search = new URLSearchParams({
      client_id: g.clientId,
      redirect_uri: `${origin}/auth/callback`,
      response_type: "code",
      scope: "openid email",
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    const headers = new Headers({ Location: url.toString(), "Cache-Control": "no-store" });
    headers.append("Set-Cookie", setCookie(STATE, state, 600));
    headers.append("Set-Cookie", setCookie(NEXT, encodeURIComponent(next), 600));
    headers.append("Set-Cookie", setCookie(VERIFIER, verifier, 600));
    headers.append("Set-Cookie", setCookie(NONCE, nonce, 600));
    return new Response(null, { status: 302, headers });
  });

export const signInPage = (status = 200, message = "Your family’s spending, income, and savings.", next = "/") =>
  new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <meta name="color-scheme" content="light dark">
  <title>Sign in · Finance Dashboard</title>
  <link rel="icon" href="/icons/icon-192.png">

  <script>try {
    const theme = localStorage.getItem("ff-theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch {}</script>
  <style>
    :root { color-scheme:light; --bg:#fff; --fg:#171717; --muted-fg:#5c5c5c; --border:#e3e3e3; }
    @media (prefers-color-scheme:dark) {
      :root:not([data-theme="light"]) { color-scheme:dark; --bg:#000; --fg:#f5f5f5; --muted-fg:#a3a3a3; --border:#2e2e2e; }
    }
    :root[data-theme="dark"] { color-scheme:dark; --bg:#000; --fg:#f5f5f5; --muted-fg:#a3a3a3; --border:#2e2e2e; }
    * { box-sizing:border-box; }
    body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.5 "Schibsted Grotesk",ui-sans-serif,system-ui,sans-serif; -webkit-font-smoothing:antialiased; }
    header { border-bottom:1px solid var(--border); }
    .brand { max-width:72rem; height:56px; margin:auto; padding:0 16px; display:flex; align-items:center; gap:8px; font-size:16px; font-weight:600; }
    main { max-width:27rem; margin:clamp(56px,12vh,120px) auto 0; padding:0 16px 48px; }
    h1 { margin:0; font-size:24px; font-weight:600; letter-spacing:-.01em; }
    p { margin:4px 0 20px; color:var(--muted-fg); font-size:14px; }
    button { min-height:44px; padding:0 16px; border:0; border-radius:8px; background:var(--fg); color:var(--bg); font:inherit; font-weight:600; cursor:pointer; }
    button:hover { background:var(--muted-fg); }
    button:focus-visible { outline:2px solid var(--fg); outline-offset:3px; }
  </style>
</head>
<body>
  <header><div class="brand">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0-1 1v4h3a1 1 0 0 0 1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/></svg>
    Finance Dashboard
  </div></header>
  <main>
    <h1>Finance Dashboard</h1>
    <p>${message}</p>
    <form action="/auth/access">${next === "/" ? "" : `<input type="hidden" name="next" value="${next.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}">`}<button type="submit">Continue with Cloudflare Access</button></form>
  </main>
</body>
</html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );

export const callback = (req: Request, g: Access) =>
  Effect.promise(async () => {
    const url = new URL(req.url);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const verifier = cookie(req, VERIFIER);
    const nonce = cookie(req, NONCE);
    if (!code || !state || state !== cookie(req, STATE) || !verifier || !nonce)
      return signInPage(400, "Your sign-in link expired. Try again.");
    const res = await fetch(`${g.issuer}/token`, {
      method: "POST",
      body: new URLSearchParams({
        code,
        client_id: g.clientId,
        client_secret: g.clientSecret,
        redirect_uri: `${url.origin}/auth/callback`,
        grant_type: "authorization_code",
        code_verifier: verifier,
      }),
    });
    if (!res.ok) return signInPage(502, "Cloudflare Access sign-in failed. Try again.");
    let email: string | undefined;
    try {
      const { id_token } = await res.json<{ id_token: string }>();
      const keys = createRemoteJWKSet(new URL(`${g.issuer}/jwks`));
      const { payload } = await jwtVerify(id_token, keys, {
        issuer: g.issuer,
        audience: g.clientId,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "iat", "sub"],
      });
      if (payload.nonce !== nonce || typeof payload.email !== "string") throw new Error("Invalid identity");
      email = payload.email.toLowerCase();
    } catch {
      return signInPage(403, "Cloudflare Access could not verify your identity. Try again.");
    }
    if (!ALLOWED.has(email)) return signInPage(403, "This account can’t open the dashboard. Try another account.");
    const body = b64url(enc.encode(JSON.stringify({ e: email, x: Date.now() + SESSION_DAYS * 864e5 })));
    const headers = new Headers({ Location: safeNext(decoded(cookie(req, NEXT))) });
    headers.append("Set-Cookie", setCookie(SESSION, `${body}.${await sign(g.sessionSecret, body)}`, SESSION_DAYS * 86400));
    headers.append("Set-Cookie", setCookie(STATE, "", 0));
    headers.append("Set-Cookie", setCookie(NEXT, "", 0));
    headers.append("Set-Cookie", setCookie(VERIFIER, "", 0));
    headers.append("Set-Cookie", setCookie(NONCE, "", 0));
    return new Response(null, { status: 302, headers });
  });

export const logout = () => {
  const res = signInPage(200, "You’re signed out.");
  res.headers.append("Set-Cookie", setCookie(SESSION, "", 0));
  return res;
};
