import { validMemberId } from "../app/domain/Identity.ts";
import { z } from "zod";
import { type MerchantCall, parseMerchantCall } from "./merchant-enrichment.ts";

// Operator-configured service identity; disabled by default. The private key never lives here.
export type AdapterIdentity = {
  publicKey: JsonWebKey;
  audience: string;
  expiresAt: number;
};
export const dotPath = "/api/dot-adapter";
const encoder = new TextEncoder();
const json = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const decode = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (n) => n.toString(16).padStart(2, "0")).join("");
const input = z.strictObject({
  name: z.string().max(80),
  args: z.record(z.string(), z.unknown()),
});
const empty = z.strictObject({});
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const date = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(-[0-3]\d)?$/);
const cents = z.number().int().min(0).max(100_000_000);
const script = (method: string, arg?: unknown) => `async () => finance.${method}(${arg === undefined ? "" : JSON.stringify(arg)})`;
const allowlist = {
  status: () => null,
  finance_categories: () => script("categories"),
  finance_accounts: () => script("accounts"),
  finance_subscriptions: () => script("subscriptions"),
  finance_balances: () => "async () => { const { history, ...summary } = await finance.netWorth(); return summary; }",
  finance_forecast: () => script("forecast"),
  finance_data_status: () => script("dataStatus"),
  finance_feed_status: () => script("feeds"),
  finance_refresh_feeds: () => script("refresh"),
};
export function buildDotCall(name: string, args: Record<string, unknown>) {
  if (Object.hasOwn(allowlist, name)) {
    if (!empty.safeParse(args).success) return undefined;
    return allowlist[name as keyof typeof allowlist]();
  }
  switch (name) {
    case "finance_list_payments": {
      const parsed = z
        .strictObject({
          from: date.optional(),
          to: date.optional(),
          who: z.string().refine((id) => id === "joint" || validMemberId(id)).optional(),
          flow: z.enum(["expense", "income", "transfer", "offset"]).optional(),
          category: text(100).optional(),
          search: text(100).optional(),
          limit: z.number().int().min(1).max(50).optional(),
        })
        .safeParse(args);
      if (!parsed.success) return undefined;
      const { limit = 20, ...filter } = parsed.data;
      return `async () => (await finance.transactions(${JSON.stringify(filter)})).slice(-${limit}).reverse().map(({id,date,amount,owner,brand,merchant,category,flow})=>({id,date,amount,owner,brand,merchant,category,flow}))`;
    }
    case "finance_read_plan": {
      const p = z.strictObject({ month: month.optional() }).safeParse(args);
      return p.success ? script("plan", p.data.month) : undefined;
    }
    case "finance_set_payment_category": {
      const p = z.strictObject({ id: text(150), category: text(40) }).safeParse(args);
      return p.success
        ? script("setCategory", {
            target: "row:" + p.data.id,
            category: p.data.category,
          })
        : undefined;
    }
    case "finance_rename_payment_merchant": {
      const p = z.strictObject({ id: text(150), name: text(100) }).safeParse(args);
      return p.success ? script("setMerchantName", p.data) : undefined;
    }
    case "finance_set_plan_amount": {
      const p = z.strictObject({ month, category: text(100), cents }).safeParse(args);
      return p.success
        ? script("savePlan", {
            month: p.data.month,
            changes: [{ category: p.data.category, cents: p.data.cents }],
          })
        : undefined;
    }
    case "finance_upsert_plan_item": {
      const p = z
        .strictObject({
          month,
          category: text(100),
          id: z.string().regex(/^[a-zA-Z0-9-]{8,64}$/),
          name: text(100),
          cents,
        })
        .safeParse(args);
      if (!p.success) return undefined;
      const { month: target, ...item } = p.data;
      return script("savePlan", { month: target, items: [item] });
    }
    default:
      return undefined;
  }
}

// Verify headers before reading or forwarding the body. The target checks the signed body digest and replay nonce.
export async function verifyDotEnvelope(req: Request, identity: AdapterIdentity, now = Date.now()) {
  const ts = req.headers.get("x-finance-date") ?? "";
  const nonce = req.headers.get("x-finance-nonce") ?? "";
  const digest = req.headers.get("x-finance-digest") ?? "";
  const sig = req.headers.get("x-finance-signature") ?? "";
  if (
    now >= identity.expiresAt ||
    !/^\d{10}$/.test(ts) ||
    Math.abs(now - Number(ts) * 1000) > 30_000 ||
    !/^[0-9a-f]{32}$/.test(nonce) ||
    !/^[0-9a-f]{64}$/.test(digest) ||
    !/^[a-zA-Z0-9_-]{86}$/.test(sig)
  )
    return null;
  try {
    const key = await crypto.subtle.importKey("jwk", identity.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const canonical = ["family-finance-dot-1", identity.audience, "POST", ts, nonce, digest].join("\n");
    if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, decode(sig), encoder.encode(canonical)))) return null;
  } catch {
    return null;
  }
  return { ts, nonce, digest, sig };
}

export async function handleDotCall(
  req: Request,
  claim: (nonce: string, expiry: number) => Promise<boolean>,
  run: (call: string) => Promise<{
    content: Array<{ type: string; text?: string }>;
    isError?: boolean;
  }>,
  identity: AdapterIdentity,
  now = Date.now(),
  runMerchant?: (call: MerchantCall) => Promise<object>,
) {
  const requestUrl = new URL(req.url);
  if (requestUrl.origin + requestUrl.pathname !== identity.audience || requestUrl.search || req.method !== "POST")
    return json({ error: "not found" }, 404);
  const denied = () => json({ error: "invalid adapter authorization" }, 401);
  const authorization = await verifyDotEnvelope(req, identity, now);
  if (!authorization) return denied();
  const { ts, nonce, digest } = authorization;
  const raw = await req.text();
  if (raw.length > 8192 || digest !== hex(await crypto.subtle.digest("SHA-256", encoder.encode(raw)))) return denied();
  let incoming;
  try {
    incoming = input.safeParse(JSON.parse(raw));
  } catch {
    return json({ error: "invalid request" }, 400);
  }
  if (!incoming.success) return json({ error: "invalid request" }, 400);
  const merchant = parseMerchantCall(incoming.data.name, incoming.data.args);
  if (merchant !== undefined) {
    if (!merchant || !runMerchant) return json({ error: "operation not allowed" }, 400);
    if (!(await claim(nonce, Number(ts) + 35))) return denied();
    try {
      return json({ result: await runMerchant(merchant) });
    } catch {
      return json({ error: "Finance rejected the operation" }, 422);
    }
  }
  const call = buildDotCall(incoming.data.name, incoming.data.args);
  if (call === undefined) return json({ error: "operation not allowed" }, 400);
  if (!(await claim(nonce, Number(ts) + 35))) return denied();
  if (call === null) return json({ result: { linked: true } });
  const out = await run(call);
  if (out.isError || out.content[0]?.type !== "text" || !out.content[0]?.text)
    return json({ error: "Finance rejected the operation" }, 422);
  try {
    const decoded: unknown = JSON.parse(out.content[0].text);
    const parsed = z.object({ result: z.unknown() }).safeParse(decoded);
    if (!parsed.success || parsed.data.result === undefined) return json({ error: "Finance did not confirm the operation" }, 502);
    return json({ result: parsed.data.result });
  } catch {
    return json({ error: "Finance did not confirm the operation" }, 502);
  }
}
