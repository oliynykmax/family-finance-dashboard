import { expect, test } from "bun:test";
import { androidSignInReturn } from "./android-sign-in.ts";

const root = "https://finance.example.test";
test("callback fallback only links to the verified Finance Dashboard app", async () => {
  const url = new URL("/android/sign-in", root);
  url.search = new URLSearchParams({
    iss: root,
    state: "one",
    code: 'test#Intent;package=com.example.bad;end"><script>',
    redirect_uri: "https://other.example",
  }).toString();
  const response = androidSignInReturn(new Request(url));
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  const body = await response.text();
  expect(body).toContain("Open Finance Dashboard");
  expect(body).toContain("#Intent;scheme=https;package=org.familyfinance.app;end");
  expect(body).not.toContain("<script>");
  expect(body).not.toContain("redirect_uri");
  expect(body).not.toContain("https://other.example");
});

test("missing or wrong issuer does not launch the app", async () => {
  for (const query of ["", "?state=one&code=test", "?state=one&code=test&iss=https%3A%2F%2Fother.example"]) {
    expect(await androidSignInReturn(new Request(root + "/android/sign-in" + query)).text()).not.toContain("intent://");
  }
});
