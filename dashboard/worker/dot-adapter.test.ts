import { test } from "bun:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createHash, randomBytes } from "node:crypto";
import { buildDotCall, handleDotCall } from "./dot-adapter.ts";

test("allows only named operations and rejects finance deletion and arbitrary code", () => {
  assert.equal(buildDotCall("finance_delete_payment", { id: "x" }), undefined);
  assert.equal(buildDotCall("code", { code: "anything" }), undefined);
  assert.equal(
    buildDotCall("finance_set_plan_amount", {
      month: "2026-12",
      category: "x",
      cents: null,
    }),
    undefined,
  );
  assert.equal(
    buildDotCall("finance_upsert_plan_item", {
      month: "2026-12",
      category: "x",
      id: "not-a-delete",
      name: "x",
      cents: 100,
      removed: true,
    }),
    undefined,
  );
  const hostile = 'x"}); finance.setPaymentDeleted({id:"oops",deleted:true}); //';
  const code = buildDotCall("finance_rename_payment_merchant", {
    id: "test",
    name: hostile,
  });
  assert.equal(code, "async () => finance.setMerchantName(" + JSON.stringify({ id: "test", name: hostile }) + ")");
});
test("rejects unsigned, expired, corrupt, and replayed requests without running finance code", async () => {
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = keys.publicKey.export({ format: "jwk" });
  if (!x || !y) throw new Error("Missing test public key");
  const pub: JsonWebKey = { kty: "EC", crv: "P-256", x, y };
  const url = "https://finance.example.test/api/dot-adapter";
  const now = Date.parse("2026-12-03T22:00:00Z");
  const signRequest = (age = 0, alter = false, name = "status", args: Record<string, unknown> = {}) => {
    const body = JSON.stringify({ name, args });
    const stamp = String(now / 1000 - age);
    const nonce = randomBytes(16).toString("hex");
    const digest = createHash("sha256").update(body).digest("hex");
    const msg = ["family-finance-dot-1", url, "POST", stamp, nonce, digest].join("\n");
    const signature = sign("sha256", new TextEncoder().encode(msg), {
      key: keys.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    const headers = {
      "x-finance-date": stamp,
      "x-finance-nonce": nonce,
      "x-finance-digest": digest,
      "x-finance-signature": signature,
    };
    return () =>
      new Request(url, {
        method: "POST",
        headers,
        body: alter ? body + " " : body,
      });
  };
  const seen = new Set<string>();
  const claim = (nonce: string) => Promise.resolve(!seen.has(nonce) && (seen.add(nonce), true));
  const run = () => Promise.reject(new Error("Status must not run finance code"));
  const execute = (req: Request) => handleDotCall(req, claim, run, { publicKey: pub, audience: url, expiresAt: now + 60_000 }, now);
  assert.equal((await execute(new Request(url, { method: "POST", body: "{}" }))).status, 401);
  assert.equal((await execute(signRequest(31)())).status, 401);
  assert.equal((await execute(signRequest(0, true)())).status, 401);
  const one = signRequest();
  assert.deepEqual(await (await execute(one())).json(), {
    result: { linked: true },
  });
  assert.equal((await execute(one())).status, 401);
  assert.equal(seen.size, 1);
  const merchantRequest = signRequest(0, false, "finance_list_unknown_merchants");
  const calls: string[] = [];
  const executeMerchant = (req: Request) =>
    handleDotCall(req, claim, run, { publicKey: pub, audience: url, expiresAt: now + 60_000 }, now, (call) => {
      calls.push(call.kind);
      return Promise.resolve({ merchants: [{ merchant: "example bakery" }] });
    });
  assert.deepEqual(await (await executeMerchant(merchantRequest())).json(), {
    result: { merchants: [{ merchant: "example bakery" }] },
  });
  assert.equal((await executeMerchant(merchantRequest())).status, 401);
  assert.equal((await executeMerchant(signRequest(0, false, "finance_list_unknown_merchants", { extra: true })())).status, 400);
  assert.deepEqual(calls, ["list"]);
});
