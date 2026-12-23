/** Browser fallback when Android does not open the verified App Link automatically. */
import { instance } from "./instance.ts";
export function androidSignInReturn(req: Request): Response {
  const url = new URL(req.url);
  const callback = new URLSearchParams();
  for (const key of ["state", "iss", "code", "error"]) {
    const value = url.searchParams.get(key);
    if (value !== null && value.length <= 2048) callback.set(key, value);
  }
  const valid =
    callback.has("state") && callback.get("iss") === `https://${instance.hostname}` && (callback.has("code") || callback.has("error"));
  const handoff = `intent://${instance.hostname}/android/sign-in?${callback.toString().replaceAll("&", "&amp;")}#Intent;scheme=https;package=${instance.androidPackage};end`;
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Return to Finance Dashboard</title>
<style>body{font:1rem system-ui;max-width:32rem;margin:12vh auto;padding:0 1rem;color-scheme:light dark}a{display:inline-block;padding:.8rem}</style>
<h1>Return to Finance Dashboard</h1>${
      valid
        ? `<p>If the app didn’t open automatically, use the button below.</p><a href="${handoff}">Open Finance Dashboard</a>`
        : "<p>This sign-in link is incomplete. Start again from the app.</p>"
    }</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
    },
  );
}
