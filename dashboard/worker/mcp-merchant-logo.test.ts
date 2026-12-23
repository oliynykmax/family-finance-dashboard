import { expect, test } from "bun:test";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { LOGO_WRITE, registerMerchantLogoTool, type SaveMerchantLogo } from "./mcp-merchant-logo.ts";
import type { MerchantLogo } from "./merchant-enrichment.ts";

const icon = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==";
const logo = { merchant: "lidl", icon };

type Envelope = {
  error?: { code: number };
  result?: { tools?: Array<{ name: string }>; isError?: boolean };
};

function caller(scopes: readonly string[], dashboardAccess: boolean, save: SaveMerchantLogo) {
  const handler = createMcpHandler(() => {
    const mcp = new McpServer({ name: "test", version: "1.0.0" });
    mcp.registerTool("code", {}, () => Promise.resolve({ content: [{ type: "text", text: "read-only probe" }] }));
    registerMerchantLogoTool(mcp, scopes, dashboardAccess, save);
    return mcp;
  });
  return async (method: string, params: unknown = {}) => {
    const response = await handler.fetch(
      new Request("https://test.example/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    expect(response.ok).toBe(true);
    const body = await response.text();
    return JSON.parse(
      body.startsWith("{")
        ? body
        : body
            .split("\n")
            .find((line) => line.startsWith("data: "))!
            .slice(6),
    ) as Envelope;
  };
}
const upload = (args: unknown) => ({
  name: "upload_merchant_logo",
  arguments: args,
});

test("existing read and broad write grants cannot call or discover logo uploads", async () => {
  for (const [scopes, dashboardAccess] of [
    [["finance:read"], true],
    [["finance:read", "finance:write"], true],
    [["finance:read", LOGO_WRITE], false],
  ] as const) {
    const call = caller(scopes, dashboardAccess, () => {
      throw new Error("unexpected write");
    });
    const listing = await call("tools/list");
    expect(listing.result?.tools?.map((t) => t.name)).toContain("code");
    expect(listing.result?.tools?.map((t) => t.name)).not.toContain("upload_merchant_logo");
    const response = await call("tools/call", upload(logo));
    expect(Boolean(response.error || response.result?.isError)).toBe(true);
  }
});

test("logo-only grant saves a PNG without transaction write scope, rejects URLs and unknown merchants", async () => {
  const saved: MerchantLogo[] = [];
  const call = caller(["finance:read", LOGO_WRITE], true, (value) => {
    if (value.merchant !== "lidl") return Promise.resolve(false);
    saved.push(value);
    return Promise.resolve(true);
  });
  const listing = await call("tools/list");
  expect(listing.result?.tools?.map((t) => t.name)).toContain("upload_merchant_logo");
  for (const arg of [
    { ...logo, icon: "https://example.com/logo.png" },
    { ...logo, icon: "a".repeat(5601) },
  ]) {
    const invalid = await call("tools/call", upload(arg));
    expect(Boolean(invalid.error || invalid.result?.isError)).toBe(true);
  }
  expect((await call("tools/call", upload({ ...logo, merchant: "unknown" }))).result?.isError).toBe(true);
  expect((await call("tools/call", upload(logo))).result?.isError).not.toBe(true);
  expect(saved).toEqual([logo]);
});
