// The MCP server at /mcp, for Member A's and Member B's agents. Its main Code Mode tool lets the agent write a JavaScript
// function that calls `finance.*`, and it runs in QuickJS inside this Worker (worker/sandbox.ts) with no network access. Agents sign in
// with OAuth (the same Access sign-in as the dashboard, then a consent page), handled by workers-oauth-provider,
// which keeps clients, grants and hashed tokens in the OAUTH_KV namespace.
import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { androidApiRoute } from "./android-api-route.ts";
import { serveAndroidApi } from "./android-api.ts";
import { androidNativeUpdateRoute } from "./android-release.ts";
import { DESCRIPTION, executeFinanceCode, READ, WRITE, MEMBERS_WRITE, type FinanceApi } from "./mcp-code.ts";
import { LOGO_WRITE, registerMerchantLogoTool, type SaveMerchantLogo } from "./mcp-merchant-logo.ts";
export type { FinanceApi } from "./mcp-code.ts";

export interface McpEnv {
  OAUTH_KV: KVNamespace;
}

type Props = { email: string; dashboardAccess?: boolean; planAndPaymentWrites?: boolean };

function server(api: FinanceApi, grant: Props, scopes: readonly string[], saveMerchantLogo: SaveMerchantLogo) {
  const mcp = new McpServer({ name: "family-finance", version: "1.0.0" });
  mcp.registerTool(
    "code",
    {
      title: "Finance Dashboard",
      description: DESCRIPTION,
      inputSchema: z.object({ code: z.string().describe("An async arrow function, e.g. async () => { ... }") }),
    },
    async ({ code }) =>
      executeFinanceCode(api, grant.email, scopes, code, grant.dashboardAccess === true, grant.planAndPaymentWrites === true),
  );
  registerMerchantLogoTool(mcp, scopes, grant.dashboardAccess === true, saveMerchantLogo);
  return mcp;
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function consentPage(d: Awaited<ReturnType<OAuthHelpers["describeConsent"]>>, handle: string, email: string) {
  const name = escape(d.clientName || "An app");
  const scope = (s: string, label: string) =>
    `<label><input type="checkbox" name="scope" value="${s}" ${s === READ ? "checked disabled" : d.scope.includes(s) ? "checked" : ""}> ${label}</label>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="color-scheme" content="light dark"><title>Allow ${name} · Finance Dashboard</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:30rem;margin:12vh auto;padding:0 16px}h1{font-size:22px;margin:0 0 8px}
p{color:GrayText;margin:0 0 16px}label{display:block;margin:6px 0}.row{display:flex;gap:8px;margin-top:20px}
button{min-height:44px;padding:0 16px;border-radius:8px;border:1px solid CanvasText;font:inherit;font-weight:600;cursor:pointer;background:Canvas;color:CanvasText}
button[value=approve]{background:CanvasText;color:Canvas}</style></head><body>
<h1>Allow ${name} to access the finance dashboard?</h1>
<p>${d.clientDomain ? `Published by <strong>${escape(d.clientDomain)}</strong>.` : "This app registered itself, so its name is not verified."}
Access goes to <strong>${escape(d.redirectHost)}</strong> and acts as ${escape(email)}.</p>
${d.redirectIsLoopback ? "<p><strong>This sends access to an app on your computer.</strong> Continue only if you just connected one.</p>" : ""}
<form method="post"><input type="hidden" name="handle" value="${escape(handle)}"><input type="hidden" name="scope" value="${READ}">
<input type="hidden" name="planAndPaymentWrites" value="1">
${scope(READ, "Read payments, including deleted payments, monthly spending plans, balances and account history")}
${scope(MEMBERS_WRITE, "Add or rename ledger members (does not grant login access)")}
${scope(LOGO_WRITE, "Upload or replace merchant logos")}
${scope(WRITE, "Edit spending plans and budget items, delete or restore payments, change categories and merchant names, and refresh bank feeds")}
<div class="row"><button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></div></form></body></html>`;
}

/**
 * Handles /mcp, /authorize, /oauth/* and the OAuth discovery documents.
 * `email` is the dashboard session, which /authorize needs before it shows the consent page.
 */
export function handle(
  req: Request,
  env: McpEnv,
  ctx: ExecutionContext,
  api: FinanceApi,
  email: string | undefined,
  saveMerchantLogo: SaveMerchantLogo,
  serveAndroidUpdate?: (req: Request, allowed: boolean) => Promise<Response>,
) {
  const provider = new OAuthProvider<McpEnv>({
    apiRoute: "/mcp",
    apiHandler: {
      fetch: (request: Request, _: McpEnv, ctx: ExecutionContext) => {
        const c = ctx as ExecutionContext & { props: Props; auth?: { scope: string[] } };
        if (androidNativeUpdateRoute(new URL(request.url).pathname)) {
          const allowed = c.props?.dashboardAccess === true && c.auth?.scope.includes(READ) === true;
          return serveAndroidUpdate?.(request, allowed) ?? new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
        }
        if (androidApiRoute(new URL(request.url).pathname))
          return serveAndroidApi(request, api, c.props, c.auth?.scope ?? [], saveMerchantLogo);
        const scopes = c.auth?.scope ?? [READ];
        return createMcpHandler(() => server(api, c.props, scopes, saveMerchantLogo)).fetch(request);
      },
    },
    defaultHandler: {
      fetch: async (request: Request, e: McpEnv) => {
        if (new URL(request.url).pathname !== "/authorize") return new Response("Not found", { status: 404 });
        return authorize(request, (e as McpEnv & { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER, email);
      },
    },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [READ, WRITE, LOGO_WRITE, MEMBERS_WRITE],
    requiredScopes: [READ],
    accessTokenTTL: 3600,
    refreshTokenTTL: 90 * 86400,
    refreshTokenIdleTTL: 30 * 86400,
    resourceMetadata: { resource: `${new URL(req.url).origin}/mcp`, resource_name: "Finance Dashboard" },
  });
  // The provider writes props and auth onto the context it is given, so it gets its own object.
  const own = {
    waitUntil: (p: Promise<unknown>) => ctx.waitUntil(p),
    passThroughOnException: () => ctx.passThroughOnException(),
    props: {},
  };
  return provider.fetch(req, env, own as unknown as ExecutionContext);
}

async function authorize(req: Request, oauth: OAuthHelpers, email: string | undefined) {
  const url = new URL(req.url);
  if (!email) {
    // Sign in with Access first, then come back to this same /authorize request.
    return Response.redirect(new URL(`/auth/login?next=${encodeURIComponent(url.pathname + url.search)}`, url).toString(), 302);
  }
  try {
    if (req.method === "GET") {
      const request = await oauth.parseAuthRequest(req);
      const details = await oauth.describeConsent(request);
      const consent = await oauth.beginConsent(request);
      consent.headers.set("Content-Type", "text/html; charset=utf-8");
      return new Response(consentPage(details, consent.handle, email), { headers: consent.headers });
    }
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const form = await req.formData();
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    const handle = text(form.get("handle"));
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const scope = [...new Set([READ, ...form.getAll("scope").map(text)])].filter((s) => s === READ || s === WRITE || s === LOGO_WRITE || s === MEMBERS_WRITE);
    const approved = await oauth.approveConsent(req, handle, { scope });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: email,
      metadata: {},
      scope: approved.request.scope,
      props: {
        email,
        dashboardAccess: true,
        planAndPaymentWrites: approved.request.scope.includes(WRITE) && form.get("planAndPaymentWrites") === "1",
      } satisfies Props,
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    const e = error as { redirectTo?: string; message?: string };
    if (e.redirectTo) return Response.redirect(e.redirectTo, 302);
    return new Response(`Could not authorize this app: ${escape(e.message ?? "unknown error")}`, {
      status: 400,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}
