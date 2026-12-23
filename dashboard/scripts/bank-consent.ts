import { createPrivateKey, randomBytes, sign } from "node:crypto";
import { z } from "zod";

const provider = "https://api.enablebanking.com";
const canonicalBank = z.enum(["OP", "Nordea", "Revolut"]);
export const bankName = (value: string) => canonicalBank.parse(value);
const boundedString = z.string().min(1).max(500);
const expiry = z.string().refine((v) => Number.isFinite(Date.parse(v)), "invalid expiry");
const storedAccount = z.object({ uid: boundedString, iban: boundedString.nullable(), currency: z.string().regex(/^[A-Z]{3}$/) });
const storedSession = z.object({ id: boundedString, valid_until: expiry, accounts: z.array(storedAccount).min(1) });
const storedSessions = z.record(z.string().regex(/^(OP|Nordea|Revolut)\/[a-z][a-z0-9_]{0,20}$/), storedSession);

export type EbSessions = z.infer<typeof storedSessions>;

export function parseSessions(value: unknown): EbSessions {
  const parsed = storedSessions.safeParse(value);
  if (!parsed.success) throw new Error("Invalid session file; existing sessions were not modified");
  return parsed.data;
}

type Request = typeof fetch;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function authToken(pem: string, appId: string, now: number) {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "rsa") throw new Error("Enable Banking requires an RSA application key");
  const iat = Math.floor(now / 1000);
  const head = encode({ alg: "RS256", typ: "JWT", kid: appId });
  const body = encode({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat, exp: iat + 3600 });
  const message = `${head}.${body}`;
  return `${message}.${sign("RSA-SHA256", Buffer.from(message), key).toString("base64url")}`;
}
const bankList = z.object({
  aspsps: z.array(z.object({ name: boundedString, country: z.string().length(2), maximum_consent_validity: z.number().positive() })),
});
const sessionResponse = z.object({
  session_id: boundedString,
  access: z.object({ valid_until: expiry }),
  aspsp: z.object({ name: boundedString, country: z.string().length(2) }),
  psu_type: z.literal("personal"),
  accounts: z
    .array(
      z.object({
        uid: boundedString,
        currency: z.string().regex(/^[A-Z]{3}$/),
        account_id: z.object({ iban: boundedString.nullable().optional() }).nullable().optional(),
      }),
    )
    .min(1),
});
const startResponse = z.object({ url: z.string().url() });
const sessionStatus = z.object({ status: z.string().regex(/^[A-Z_]{1,40}$/) });
const authorizationWindow = 20 * 60_000;

export class BankConsent {
  constructor(
    private readonly pem: string,
    private readonly appId: string,
    private readonly request: Request = fetch,
    private readonly clock = Date.now,
  ) {}
  private async send<T>(path: string, schema: z.ZodType<T>, body?: unknown) {
    const options = {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${authToken(this.pem, this.appId, this.clock())}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      redirect: "error" as const,
      signal: AbortSignal.timeout(20_000),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    };
    // Never surface a provider error body, request ID, or credential in CLI output.
    let result: Response;
    try {
      result = await this.request(provider + path, options);
    } catch {
      throw new Error("Enable Banking request failed");
    }
    if (!result.ok) throw new Error(`Enable Banking rejected request (HTTP ${result.status})`);
    const value = schema.safeParse(await result.json().catch(() => null));
    if (!value.success) throw new Error("Enable Banking returned an unexpected response");
    return value.data;
  }
  async start(bank: ReturnType<typeof bankName>, country: string, callback: string) {
    const choices = (await this.send(`/aspsps?country=${encodeURIComponent(country)}`, bankList)).aspsps.filter(
      (v) => v.name.toLowerCase() === bank.toLowerCase() && v.country === country,
    );
    if (choices.length !== 1) throw new Error("Bank not uniquely available in this country");
    const selected = choices[0];
    const state = randomBytes(32).toString("base64url");
    const now = this.clock();
    // Leave time for transport so the submitted timestamp cannot exceed the provider's maximum.
    const validUntil = new Date(now + Math.max(1, selected.maximum_consent_validity - 30) * 1000).toISOString();
    const result = await this.send("/auth", startResponse, {
      access: { valid_until: validUntil },
      aspsp: { name: selected.name, country },
      state,
      redirect_url: callback,
      psu_type: "personal",
    });
    const url = new URL(result.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Provider returned an unsafe authorization URL");
    return { url: url.href, state, callback, bank: selected.name, country, deadline: now + authorizationWindow };
  }
  async exchange(flow: Awaited<ReturnType<BankConsent["start"]>>, returned: string) {
    const code = validatedCallback(flow, returned, this.clock());
    const result = await this.send("/sessions", sessionResponse, { code });
    if (result.aspsp.name !== flow.bank || result.aspsp.country !== flow.country || Date.parse(result.access.valid_until) <= this.clock())
      throw new Error("Session does not match the expected bank or is expired");
    const accounts = result.accounts.map((account) => ({
      uid: account.uid,
      iban: account.account_id?.iban ?? null,
      currency: account.currency,
    }));
    if (!accounts.some((a) => a.iban && a.currency === "EUR")) throw new Error("No supported EUR account was authorized");
    return { id: result.session_id, valid_until: new Date(result.access.valid_until).toISOString(), accounts };
  }
  async status(id: string) {
    return (await this.send(`/sessions/${encodeURIComponent(id)}`, sessionStatus)).status;
  }
}

export function validatedCallback(flow: { callback: string; state: string; deadline: number }, returned: string, now: number) {
  if (now > flow.deadline) throw new Error("Authorization expired; start again");
  let actual: URL;
  try {
    actual = new URL(returned);
  } catch {
    throw new Error("Expected the entire callback address");
  }
  const expected = new URL(flow.callback);
  if (actual.origin !== expected.origin || actual.pathname !== expected.pathname || actual.username || actual.password || actual.hash)
    throw new Error("Callback does not match the configured HTTPS address");
  if (actual.searchParams.has("error")) throw new Error("Bank authorization was not completed");
  if (actual.searchParams.getAll("state").length !== 1 || actual.searchParams.get("state") !== flow.state)
    throw new Error("Authorization state mismatch");
  const codes = actual.searchParams.getAll("code");
  if (codes.length !== 1 || !codes[0] || codes[0].length > 2048) throw new Error("Callback contains no valid code");
  return codes[0];
}

// Keep the account identity that the ledger already uses. A replacement with a different IBAN
// requires account reconciliation, not silently merging unrelated transactions into one account.
export function replaceSession(sessions: EbSessions, key: string, next: EbSessions[string]): EbSessions {
  const previous = sessions[key];
  if (previous) {
    const oldIbans = previous.accounts.filter((a) => a.currency === "EUR" && a.iban).map((a) => a.iban);
    if (oldIbans.some((iban) => !next.accounts.some((a) => a.iban === iban && a.currency === "EUR")))
      throw new Error("Renewal omitted a previously authorized EUR account; existing session was preserved");
    const ordered = oldIbans.flatMap((iban) => next.accounts.filter((a) => a.iban === iban && a.currency === "EUR"));
    next = { ...next, accounts: [...ordered, ...next.accounts.filter((a) => !ordered.includes(a))] };
  }
  return parseSessions({ ...sessions, [key]: next });
}

const cfResult = z.object({
  success: z.literal(true),
  result: z.object({
    id: z.string(),
    name: z.string(),
    status: z.enum(["pending", "active", "deleted"]).optional(),
    store_id: z.string().optional(),
  }),
});
const cfId = /^[a-f0-9]{32}$/;
export async function publishSessionSecret(
  options: { account: string; store: string; secret: string; storeName: string; secretName: string; token: string },
  sessions: EbSessions,
  request: Request = fetch,
) {
  if (![options.account, options.store, options.secret].every((id) => cfId.test(id) && !/^0+$/.test(id)))
    throw new Error("Expected Cloudflare account, store and secret IDs");
  if (!Object.keys(sessions).length) throw new Error("Refusing to replace remote consent with an empty session file");
  const packed = JSON.stringify(parseSessions(sessions));
  if (Buffer.byteLength(packed) > 65_536) throw new Error("Session file exceeds Cloudflare's 64 KiB secret limit");
  const base = `https://api.cloudflare.com/client/v4/accounts/${options.account}/secrets_store/stores/${options.store}`;
  async function send(url: string, body?: unknown) {
    const response = await request(url, {
      method: body === undefined ? "GET" : "PATCH",
      headers: { Authorization: `Bearer ${options.token}`, "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => {
      throw new Error("Cloudflare request failed");
    });
    if (!response.ok) throw new Error(`Cloudflare rejected request (HTTP ${response.status})`);
    const value = cfResult.safeParse(await response.json().catch(() => null));
    if (!value.success) throw new Error("Cloudflare returned an unexpected response");
    return value.data.result;
  }
  const store = await send(base);
  if (store.id !== options.store || store.name !== options.storeName) throw new Error("Store does not match instance configuration");
  const url = `${base}/secrets/${options.secret}`;
  const secret = await send(url);
  if (
    secret.id !== options.secret ||
    secret.name !== options.secretName ||
    secret.store_id !== options.store ||
    !secret.status ||
    secret.status === "deleted"
  )
    throw new Error("Secret does not match instance configuration or is unavailable");
  if (secret.status === "pending") throw new Error("Secret update is already pending; verify Cloudflare before retrying");
  const saved = await send(url, { value: packed });
  if (
    saved.id !== options.secret ||
    saved.name !== options.secretName ||
    saved.store_id !== options.store ||
    !saved.status ||
    saved.status === "deleted"
  )
    throw new Error("Unexpected updated secret identity/status; verify Cloudflare before retrying");
  return saved.status;
}
