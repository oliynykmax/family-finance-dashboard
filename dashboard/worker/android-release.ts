const root = "/android/releases/";
const manifest = root + "latest.json";
const apkName = /^([1-9][0-9]{0,9})\/FamilyFinance-([0-9a-f]{64})\.apk$/;
const nativeRoot = "/mcp/android/update/apk/";
const keys = "family-finance/android/";

export const androidReleaseRoute = (path: string) => path.startsWith(root);
export const androidReleaseNeedsSession = (path: string) => path.startsWith(root) && apkName.test(path.slice(root.length));
export const androidNativeUpdateRoute = (path: string) => path.startsWith(nativeRoot);

type Store = { get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null> };

export async function serveAndroidRelease(req: Request, signedIn: boolean, store: Store) {
  const url = new URL(req.url);
  const key = url.pathname.slice(root.length);
  const match = url.pathname.startsWith(root) ? key.match(apkName) : null;
  const isManifest = url.pathname === manifest;
  const headers = privateHeaders();
  if (!isManifest && !match) return new Response(null, { status: 404, headers });
  if (req.method !== "GET" && req.method !== "HEAD") {
    headers.set("Allow", "GET, HEAD");
    return new Response(null, { status: 405, headers });
  }
  if (match && !signedIn) {
    // The existing login returns to this exact APK, without passing a native OAuth token to the browser.
    const login = new URL("/auth/login", url);
    login.searchParams.set("next", url.pathname);
    headers.set("Location", login.href);
    return new Response(null, { status: 302, headers });
  }
  return assetResponse(req, store, key, match?.[1], headers);
}

export async function serveNativeAndroidUpdate(req: Request, allowed: boolean, store: Store) {
  const url = new URL(req.url);
  const headers = privateHeaders();
  const key = url.pathname.slice(nativeRoot.length);
  const match = androidNativeUpdateRoute(url.pathname) && !url.search ? key.match(apkName) : null;
  if (!match) return new Response(null, { status: 404, headers });
  // This route is dispatched only after the OAuth provider validates the existing /mcp grant.
  if (!allowed) return new Response(null, { status: 403, headers });
  if (req.method !== "GET" && req.method !== "HEAD") {
    headers.set("Allow", "GET, HEAD");
    return new Response(null, { status: 405, headers });
  }
  return assetResponse(req, store, key, match[1], headers);
}

function privateHeaders() {
  return new Headers({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
}

async function assetResponse(req: Request, store: Store, key: string, version: string | undefined, headers: Headers) {
  const isManifest = version === undefined;
  let asset;
  try {
    asset = await store.get(keys + key, "arrayBuffer");
  } catch {
    return new Response(null, { status: 503, headers });
  }
  if (!asset || asset.byteLength === 0 || asset.byteLength > (isManifest ? 4096 : 2 * 1024 * 1024)) {
    return new Response(null, { status: 404, headers });
  }
  headers.set("Content-Length", String(asset.byteLength));
  headers.set("Content-Type", isManifest ? "application/json" : "application/vnd.android.package-archive");
  if (version) headers.set("Content-Disposition", `attachment; filename="FamilyFinance-${version}.apk"`);
  return new Response(req.method === "HEAD" ? null : asset, { headers });
}
