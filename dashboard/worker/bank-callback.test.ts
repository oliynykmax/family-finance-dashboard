import { expect, test } from "bun:test";
import { bankCallback } from "./bank-callback.ts";

test("bank return page is credential-free and prevents caching or referrer sharing", async () => {
  const result = bankCallback();
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(result.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(result.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
  expect(await result.text()).toContain("bun run bank connect");
});
