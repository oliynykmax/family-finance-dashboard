import { expect, test } from "bun:test";
import { paymentLogoAsset } from "./payment-logo-asset.ts";

const origin = "https://finance.example";
test("loads bundled PNG and JPEG assets from the dashboard's asset binding", async () => {
  const fetchAsset = (request: Request) => {
    const path = new URL(request.url).pathname;
    expect(new URL(request.url).origin).toBe(origin);
    expect(["/logos/shop.example.png", "/logos/shop.example.jpg"]).toContain(path);
    return Promise.resolve(
      new Response(new Uint8Array([0, 128, 255]), {
        headers: { "content-type": path.endsWith("png") ? "image/png" : "image/jpeg" },
      }),
    );
  };
  expect(await paymentLogoAsset(origin, "/logos/shop.example.png", fetchAsset)).toBe("AID/");
  expect(await paymentLogoAsset(origin, "/logos/shop.example.jpg", fetchAsset)).toBe("AID/");
});

test("rejects foreign paths, HTML fallbacks and oversized assets", async () => {
  const unreachable = () => Promise.reject(new Error("unexpected fetch"));
  expect(await paymentLogoAsset(origin, "https://external.example/logos/shop.png", unreachable)).toBe("");
  expect(await paymentLogoAsset(origin, "/logos/shop.png", () => Promise.resolve(new Response("<html>fallback</html>")))).toBe("");
  expect(
    await paymentLogoAsset(origin, "/logos/shop.png", () =>
      Promise.resolve(
        new Response(new Uint8Array(7201), {
          headers: { "content-type": "image/png" },
        }),
      ),
    ),
  ).toBe("");
});
