import { validMemberId, rosterOwners } from "../app/domain/Identity.ts";
import { z } from "zod";
import { androidApiPrefix } from "./android-api-route.ts";
import { analytics, payments, snapshot, type PaymentsFilter } from "./android-views.ts";
import { financeFunctions, READ, WRITE, type FinanceApi } from "./mcp-code.ts";
import { LOGO_WRITE, type SaveMerchantLogo } from "./mcp-merchant-logo.ts";
import { parseMerchantLogo } from "./merchant-enrichment.ts";

type Grant = {
  email: string;
  dashboardAccess?: boolean;
  planAndPaymentWrites?: boolean;
};

const respond = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const bad = () => respond({ error: "Invalid request" }, 400);

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const day = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
const owner = z.string().refine((id) => id === "" || id === "joint" || validMemberId(id));
const filterText = z.string().max(512);
const paymentInput: z.ZodType<PaymentsFilter> = z
  .strictObject({
    owner,
    search: filterText,
    type: z.enum(["", "spending", "expense", "refund", "income", "transfer", "deleted"]),
    month: z.union([z.literal(""), month]),
    account: filterText,
    category: filterText,
    place: filterText,
    merchant: filterText,
    offset: z.number().int().min(0).max(1_000_000),
    reportThrough: day.optional(),
  })
  .transform(({ reportThrough, ...rest }) => (reportThrough ? { ...rest, reportThrough } : rest));
const analyticsInput = z.strictObject({
  month: z.union([month, z.literal("all")]),
  owner,
  category: filterText,
  today: day,
  merchant: filterText,
});
const planInput = z.strictObject({ month });
const bodyLimit = 32_768;

async function readJson(request: Request): Promise<unknown> {
  const stream = request.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
  if (!stream || request.headers.get("content-type")?.split(";")[0] !== "application/json") throw new Error("JSON required");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) return JSON.parse(text + decoder.decode()) as unknown;
      bytes += value.byteLength;
      if (bytes > bodyLimit) throw new Error("Body too large");
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await stream.cancel().catch(() => undefined);
    throw error;
  } finally {
    stream.releaseLock();
  }
}

export async function serveAndroidApi(
  request: Request,
  api: FinanceApi,
  grant: Grant | undefined,
  scopes: readonly string[],
  saveLogo: SaveMerchantLogo,
) {
  if (!grant?.email || grant.dashboardAccess !== true || !scopes.includes(READ))
    return respond({ error: "Dashboard access required" }, 403);
  const route = new URL(request.url).pathname.slice(androidApiPrefix.length);
  const get = route === "snapshot" || route === "merchants";
  if (request.method !== (get ? "GET" : "POST")) return respond({ error: "Method not allowed" }, 405);
  const scope = route === "merchant-logo" ? LOGO_WRITE : ["payment-edits", "payment-deletion", "payment-analytics-exclusion", "save-plan"].includes(route) ? WRITE : READ;
  if (!scopes.includes(scope) || (["payment-deletion", "save-plan"].includes(route) && grant.planAndPaymentWrites !== true))
    return respond({ error: "Permission required" }, 403);

  let input: unknown;
  if (!get) {
    try {
      input = await readJson(request);
    } catch {
      return bad();
    }
  }
  const finance = financeFunctions(api, grant.email, scopes, true, grant.planAndPaymentWrites === true);
  try {
    switch (route) {
      case "snapshot":
        return respond({ data: await snapshot(finance) });
      case "merchants":
        return respond({ data: await finance.merchants() });
      case "payments": {
        const d = paymentInput.safeParse(input);
        if (!d.success || (d.data.owner && !rosterOwners(await finance.members()).includes(d.data.owner))) return bad();
        const page = await payments(finance, d.data);
        if (!api.manualPaymentLogos) return respond({ data: page });
        const keys = [...new Set(page.shown.map((row) => row.merchant).filter(Boolean))];
        // Web payment rows only replace the category icon with a manually uploaded image.
        // Logo-read failure must not make the ledger unavailable.
        const manualLogos = await api.manualPaymentLogos(keys).catch(() => undefined);
        return respond({ data: manualLogos ? { ...page, manualLogos } : page });
      }
      case "analytics": {
        const d = analyticsInput.safeParse(input);
        if (!d.success) return bad();
        const { month, owner, category, today, merchant } = d.data;
        if (owner && !rosterOwners(await finance.members()).includes(owner)) return bad();
        return respond({ data: await analytics(finance, month, owner, category, today, merchant) });
      }
      case "plan": {
        const d = planInput.safeParse(input);
        return d.success ? respond({ data: await finance.plan(d.data.month) }) : bad();
      }
      case "payment-logos": {
        // Older Android builds still call the separate route. Apply web parity there too.
        if (!api.manualPaymentLogos) return respond({ data: {} });
        const legacy = financeFunctions({ ...api, paymentLogos: api.manualPaymentLogos.bind(api) }, grant.email, scopes, true);
        return respond({ data: await legacy.paymentLogos(input) });
      }
      case "payment-edits":
        return respond({ data: await finance.savePaymentEdits(input) });
      case "payment-analytics-exclusion":
        return respond({ data: await finance.setPaymentAnalyticsExcluded(input) });
      case "payment-deletion":
        return respond({ data: await finance.setPaymentDeleted(input) });
      case "save-plan":
        return respond({ data: await finance.savePlan(input) });
      case "merchant-logo": {
        const logo = parseMerchantLogo(input);
        if (!logo) return bad();
        return (await saveLogo(logo)) ? respond({ data: { saved: true } }) : respond({ error: "Merchant not found" }, 404);
      }
      default:
        return respond({ error: "Not found" }, 404);
    }
  } catch {
    // Finance failures can contain private ledger details. Never expose them in an HTTP response.
    return respond({ error: "Dashboard request failed" }, 422);
  }
}
