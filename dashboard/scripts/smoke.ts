import { chromium } from "playwright-core";
const port = "5197";
const origin = `http://127.0.0.1:${port}`;
const server = Bun.spawn(["bun", "run", "dev"], { env: { ...process.env, PORT: port }, stdout: "ignore", stderr: "inherit" });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    ready = await fetch(origin + "/api/data")
      .then((r) => r.ok)
      .catch(() => false);
    if (ready) break;
    await Bun.sleep(100);
  }
  if (!ready) throw new Error("Demo did not start");
  browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  });
  const page = await browser.newPage();
  const errors: string[] = [];
  const extern: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => {
    if (!r.url().startsWith(origin) && !r.url().startsWith("data:")) extern.push(new URL(r.url()).hostname);
  });
  await page.addInitScript(() => localStorage.setItem("ff-payment-icons", "classic"));
  await page.goto(origin + "/");
  await page.getByRole("heading", { name: "Analytics", exact: true }).waitFor();
  await page.getByText("Spending by category", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Planning", exact: true }).click();
  await page.getByRole("button", { name: "+ Plan for Groceries", exact: true }).click();
  await page.getByRole("textbox", { name: "Groceries plan in euros" }).fill("450");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).waitFor({ state: "hidden" });
  await page.reload();
  await page.getByRole("button", { name: "Change Groceries plan, €450.00" }).waitFor();
  await page.getByRole("link", { name: "Payments", exact: true }).click();
  await page.getByText("Example grocery", { exact: true }).first().waitFor();
  const lidl = page.locator('img.payment-merchant-mark[src="/logos/lidl.fi.png"]').first();
  await lidl.waitFor({ state: "visible" });
  await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('img.payment-merchant-mark[src="/logos/lidl.fi.png"]')).some((img) => img.complete && img.naturalWidth > 0));
  await page.locator(".cicon svg.material-payment-icon").first().waitFor({ state: "visible" });
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Toggle theme" }).click();
  if (await page.locator(".classic-payment-icon").count()) throw new Error("Classic payment icons rendered");
  if (await page.locator("html[data-payment-icons]").count()) throw new Error("Legacy theme icon toggle still active");
  if (errors.length || extern.length) throw new Error(`Unexpected browser events: ${JSON.stringify({ errors, extern })}`);
  console.log("Analytics, plan save/reload and payment list verified; no external requests or page errors.");
} finally {
  await browser?.close();
  server.kill();
}
