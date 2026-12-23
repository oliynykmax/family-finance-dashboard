// Runs only on a separately provisioned, fictional integration instance. It never uses a production login or ledger.
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";

function requireThat(value: unknown, description: string): asserts value {
  if (!value) throw new Error(description);
}
const origin = process.env.FINANCE_SMOKE_ORIGIN ?? "";
const parsed = new URL(origin);
requireThat(
  parsed.origin === origin && parsed.protocol === "https:" && /^finance-e2e-[a-z0-9-]+\./.test(parsed.hostname),
  "Use a dedicated HTTPS hostname beginning finance-e2e-.",
);
requireThat(process.env.FINANCE_SMOKE_CONFIRM === origin, "Confirm the exact disposable origin in FINANCE_SMOKE_CONFIRM.");
const fixtureId = "import:finance-e2e-sentinel";
const fixtureName = "Finance smoke fixture";
const fixtureAmount = -12.34;
const resource = origin + "/mcp";
const callback = origin + "/android/sign-in";

const check = (response: Response, status: number, label: string) => {
  requireThat(response.status === status, `${label}: HTTP ${response.status}, expected ${status}`);
  return response;
};
const get = (path: string, token?: string) =>
  fetch(origin + path, {
    redirect: "manual",
    headers: token ? { Authorization: "Bearer " + token } : {},
  });
const post = (path: string, body: unknown, token?: string, form = false) =>
  fetch(origin + path, {
    redirect: "manual",
    method: "POST",
    headers: {
      "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: form ? (body as URLSearchParams) : JSON.stringify(body),
  });
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

check(await get("/api/data"), 401, "Anonymous ledger");
check(await get("/mcp/android/v1/snapshot"), 401, "Anonymous Android API");
check(await get("/mcp"), 401, "Anonymous MCP");
const metadata = (await check(await get("/.well-known/oauth-authorization-server"), 200, "OAuth discovery").json()) as {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
};
requireThat(
  metadata.authorization_endpoint === origin + "/authorize" &&
    metadata.token_endpoint === origin + "/oauth/token" &&
    metadata.registration_endpoint === origin + "/oauth/register",
  "OAuth discovery points outside the disposable instance.",
);

const browser = await chromium.launch({
  headless: false,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const page = await browser.newPage();
try {
  async function authorize(scopes: string[]) {
    const registration = (await check(
      await post("/oauth/register", {
        client_name: "Finance disposable smoke",
        redirect_uris: [callback],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: scopes.join(" "),
      }),
      201,
      "Client registration",
    ).json()) as { client_id: string };
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: registration.client_id,
      redirect_uri: callback,
      resource,
      response_type: "code",
      scope: scopes.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    console.log(`In the browser, sign in as the disposable identity and approve only: ${scopes.join(", ")}`);
    await page.goto(url.href);
    await page.waitForURL((u) => u.origin + u.pathname === callback, { timeout: 300_000 });
    const result = new URL(page.url());
    requireThat(result.searchParams.get("state") === state && result.searchParams.get("iss") === origin, "Invalid OAuth callback");
    const code = result.searchParams.get("code");
    requireThat(code, "Consent denied or missing authorization code.");
    const token = (await check(
      await post(
        "/oauth/token",
        new URLSearchParams({
          grant_type: "authorization_code",
          client_id: registration.client_id,
          redirect_uri: callback,
          resource,
          code,
          code_verifier: verifier,
        }),
        undefined,
        true,
      ),
      200,
      "Token exchange",
    ).json()) as { access_token: string; scope: string };
    requireThat(
      token.access_token && token.scope.split(/\s+/).sort().join(" ") === [...scopes].sort().join(" "),
      "Consent scope does not match requested permissions.",
    );
    return token.access_token;
  }
  const reader = await authorize(["finance:read"]);
  // Verify the current signed-in server has exactly the disposable fixture before requesting any write scope.
  const dataResponse = await page.request.get(origin + "/api/data", { maxRedirects: 0 });
  requireThat(dataResponse.status() === 200, "Authenticated web ledger unavailable.");
  const data = (await dataResponse.json()) as {
    rows: { id: string; counterparty: string; amount: number; owner: string }[];
    feeds: unknown[];
    edits: unknown[];
    deleted: unknown[];
    household?: { members: { id: string }[]; joint: boolean };
  };
  requireThat(
    data.rows.length === 1 &&
      data.rows[0].id === fixtureId &&
      data.rows[0].counterparty === fixtureName &&
      data.rows[0].amount === fixtureAmount &&
      data.rows[0].owner === "smoke" &&
      data.feeds.length === 0 &&
      data.edits.length === 0 &&
      data.deleted.length === 0 &&
      data.household?.members.length === 1 &&
      data.household.members[0].id === "smoke" &&
      !data.household.joint,
    "Not the expected disposable ledger; refusing writes.",
  );
  await page.goto(origin + "/payments");
  await page.getByRole("heading", { name: "Payments", exact: true }).waitFor();
  await page.getByText(fixtureName, { exact: true }).first().waitFor();
  console.log("PASS signed-in web Payments and isolated D1 fixture");

  const mcp = async (method: string, params: unknown, id: number) => {
    const response = await fetch(resource, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: "Bearer " + reader,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    check(response, 200, "MCP " + method);
    const body = await response.text();
    const message = body.startsWith("{")
      ? body
      : body
          .split("\n")
          .find((l) => l.startsWith("data: "))
          ?.slice(6);
    requireThat(message, "Missing MCP JSON response.");
    return JSON.parse(message) as {
      result: { protocolVersion?: string; tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean };
    };
  };
  requireThat(
    (await mcp("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "smoke", version: "1" } }, 1)).result
      .protocolVersion,
    "MCP initialize failed.",
  );
  requireThat(
    (await mcp("tools/list", {}, 2)).result.tools?.some((t) => t.name === "code"),
    "MCP code tool missing.",
  );
  async function transaction() {
    const reply = await mcp(
      "tools/call",
      {
        name: "code",
        arguments: {
          code: "async () => { const rows = await finance.transactions({}); return rows.map(r => ({ id:r.id, amount:r.amount, category:r.category })); }",
        },
      },
      3,
    );
    requireThat(!reply.result.isError && reply.result.content?.[0], "MCP code tool failed.");
    const result = JSON.parse(reply.result.content[0].text) as { result: { id: string; amount: number; category: string }[] };
    requireThat(
      result.result.length === 1 && result.result[0].id === fixtureId && result.result[0].amount === fixtureAmount,
      "Unexpected MCP ledger.",
    );
    return result.result[0];
  }
  const baseline = await transaction();
  const android = (await check(await get("/mcp/android/v1/snapshot", reader), 200, "Android snapshot").json()) as {
    data: { payments: unknown[][] };
  };
  requireThat(android.data.payments.length === 1 && android.data.payments[0][3] === fixtureAmount, "Android read does not match fixture.");
  const edits = [{ target: "row:" + fixtureId, category: baseline.category === "Transport" ? "Groceries" : "Transport" }];
  check(await post("/mcp/android/v1/payment-edits", edits, reader), 403, "Read-only write denial");
  const writer = await authorize(["finance:read", "finance:write"]);
  try {
    check(await post("/mcp/android/v1/payment-edits", edits, writer), 200, "Android payment edit");
    requireThat((await transaction()).category === edits[0].category, "MCP did not observe persisted Android edit.");
    await page.goto(origin + "/payments");
    await page.getByText(fixtureName, { exact: true }).first().waitFor();
    await page.getByText(edits[0].category, { exact: true }).first().waitFor();
    console.log("PASS Android write observed by MCP and web");
  } finally {
    check(await post("/mcp/android/v1/payment-edits", [{ target: "row:" + fixtureId, category: null }], writer), 200, "Restore fixture");
    requireThat((await transaction()).category === baseline.category, "Fixture edit was not restored.");
  }

  const release = (await check(await get("/android/releases/latest.json"), 200, "Disposable Android manifest").json()) as {
    packageName: string;
    versionCode: number;
    sha256: string;
  };
  requireThat(
    release.packageName.startsWith("org.familyfinance.smoke.") && release.versionCode > 0 && /^[0-9a-f]{64}$/.test(release.sha256),
    "Unexpected disposable Android release manifest.",
  );
  const apk = `/mcp/android/update/apk/${release.versionCode}/FamilyFinance-${release.sha256}.apk`;
  check(await get(apk), 401, "Anonymous Android binary");
  const downloaded = check(await get(apk, reader), 200, "Authorized Android binary");
  requireThat(downloaded.headers.get("content-type") === "application/vnd.android.package-archive", "Invalid APK media type");
  const bytes = await downloaded.arrayBuffer();
  requireThat(
    bytes.byteLength <= 2 * 1024 * 1024 && createHash("sha256").update(Buffer.from(bytes)).digest("hex") === release.sha256,
    "APK hash mismatch",
  );
  console.log("PASS OAuth/MCP, Android API, and authenticated APK download (device install is a separate step)");
} finally {
  await browser.close();
}
