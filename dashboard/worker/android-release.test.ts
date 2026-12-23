import { describe, expect, test } from "bun:test";
import { androidReleaseNeedsSession, androidReleaseRoute, serveAndroidRelease, serveNativeAndroidUpdate } from "./android-release.ts";

const manifest = "/android/releases/latest.json";
const asset = `/android/releases/10/FamilyFinance-${"a".repeat(64)}.apk`;
const request = (path: string, method = "GET") => new Request("https://finance.example.test" + path, { method });

function bucket(value: string) {
  const keys: string[] = [];
  return {
    keys,
    get(key: string) {
      keys.push(key);
      const bytes = new ArrayBuffer(value.length);
      new TextEncoder().encodeInto(value, new Uint8Array(bytes));
      return Promise.resolve(bytes);
    },
  };
}

describe("Android release downloads", () => {
  test("release metadata is anonymous and not cached", async () => {
    const store = bucket('{"versionCode":10}');
    expect(androidReleaseRoute(manifest)).toBe(true);
    expect(androidReleaseNeedsSession(manifest)).toBe(false);
    const response = await serveAndroidRelease(request(manifest), false, store);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ versionCode: 10 });
    expect(store.keys).toEqual(["family-finance/android/latest.json"]);
  });

  test("unauthenticated APK fetch cannot read storage; login preserves only the fixed path", async () => {
    const store = bucket("synthetic signed APK");
    expect(androidReleaseNeedsSession(asset)).toBe(true);
    const response = await serveAndroidRelease(request(asset + "?next=//elsewhere.invalid"), false, store);
    expect(response.status).toBe(302);
    const login = new URL(response.headers.get("location")!);
    expect(login.origin).toBe("https://finance.example.test");
    expect(login.pathname).toBe("/auth/login");
    expect(login.searchParams.get("next")).toBe(asset);
    expect(store.keys).toHaveLength(0);
  });

  test("authenticated APK download is an uncached attachment", async () => {
    const store = bucket("synthetic signed APK");
    const response = await serveAndroidRelease(request(asset), true, store);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="FamilyFinance-10.apk"');
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).toBe("synthetic signed APK");
    expect(store.keys).toEqual([asset.replace("/android/releases/", "family-finance/android/")]);
  });

  test("malformed paths and methods cannot read storage", async () => {
    const store = bucket("");
    for (const path of ["/android/releases/anything", "/android/releases/apk%2flatest.json"])
      expect((await serveAndroidRelease(request(path), true, store)).status).toBe(404);
    expect((await serveAndroidRelease(request(asset, "POST"), true, store)).status).toBe(405);
    expect(store.keys).toHaveLength(0);
  });

  test("missing or oversized assets are not delivered", async () => {
    expect((await serveAndroidRelease(request(manifest), false, { get: () => Promise.resolve(null) })).status).toBe(404);
    expect((await serveAndroidRelease(request(manifest), false, bucket("a".repeat(4097)))).status).toBe(404);
    expect(
      (
        await serveAndroidRelease(request(asset), true, {
          get: () => Promise.reject(Error("offline")),
        })
      ).status,
    ).toBe(503);
  });
});

const native = asset.replace("/android/releases/", "/mcp/android/update/apk/");
test("native downloads use the same private APK key without browser redirects", async () => {
  const store = bucket("synthetic signed APK");
  const denied = await serveNativeAndroidUpdate(request(native), false, store);
  expect(denied.status).toBe(403);
  expect(denied.headers.get("location")).toBeNull();
  expect(store.keys).toHaveLength(0);
  const accepted = await serveNativeAndroidUpdate(request(native), true, store);
  expect(accepted.status).toBe(200);
  expect(accepted.headers.get("content-type")).toBe("application/vnd.android.package-archive");
  expect(accepted.headers.get("cache-control")).toBe("private, no-store");
  expect(await accepted.text()).toBe("synthetic signed APK");
  expect(store.keys).toEqual([asset.replace("/android/releases/", "family-finance/android/")]);
});

test("native release only accepts literal, queryless version/hash paths and GET/HEAD", async () => {
  const store = bucket("synthetic signed APK");
  for (const invalid of [manifest, native + "?token=bad", native.replace("/10/", "/10%2F")]) {
    expect((await serveNativeAndroidUpdate(request(invalid), true, store)).status).toBe(404);
  }
  expect((await serveNativeAndroidUpdate(request(native, "POST"), true, store)).status).toBe(405);
  expect(store.keys).toHaveLength(0);
  const head = await serveNativeAndroidUpdate(request(native, "HEAD"), true, store);
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
});
