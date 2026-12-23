import { chromium } from "playwright-core";
import { reporting, reportingMonth, reportingNotice } from "../core/reporting.ts";
import { eur, rawEur } from "../app/domain/format.ts";
if (reporting.currency === "EUR") throw new Error("Configure a non-EUR synthetic reporting profile before this smoke test");
const port = process.env.REPORTING_PORT ?? "5213";
const origin = "http://127.0.0.1:" + port;
const server = Bun.spawn(["bun", "run", "dev"], { env: { ...process.env, PORT: port }, stdout: "ignore", stderr: "inherit" });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await fetch(origin + "/api/data").then((r) => r.ok).catch(() => false);
    if (!ready) await Bun.sleep(100);
  }
  if (!ready) throw new Error("Demo unavailable");
  const ledger = () => fetch(origin + "/api/data").then((r) => r.json() as Promise<{ rows: { amount: number }[] }>);
  const data = await ledger();
  if (!data.rows?.length) throw new Error("Synthetic ledger missing");
  const before = data.rows[0].amount;
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"], ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(origin + "/");
  await page.getByRole("heading", { name: "Analytics", exact: true }).waitFor();
  await page.getByText("Spending by category", { exact: true }).waitFor();
  await page.locator(".reporting-notice").waitFor();
  if ((await page.locator(".reporting-notice").textContent())?.trim() !== reportingNotice()) throw new Error("Fixed rate notice missing");
  await page.getByRole("link", { name: "Net worth", exact: true }).click();
  await page.getByRole("heading", { name: "Net worth" }).waitFor();
  await page.getByText(eur(4210.55, 2), { exact: true }).first().waitFor();
  await page.getByText(rawEur(4210.55, 2), { exact: true }).first().waitFor();
  await page.getByRole("link", { name: "Planning", exact: true }).click();
  await page.getByRole("button", { name: "+ Plan for Groceries", exact: true }).click();
  await page.locator(".plan-euro").first().waitFor();
  if ((await page.locator(".plan-euro").first().textContent())?.trim() !== "€") throw new Error("Budget input would be mislabelled");
  await page.getByRole("textbox", { name: "Groceries plan in euros" }).fill("450");
  const request = page.waitForResponse((r) => r.url().endsWith("/api/plans") && r.request().method() === "PUT", { timeout: 10000 });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const saved = await request;
  if (!saved.ok()) throw new Error("Demo plan save failed: " + saved.status() + " " + await saved.text());
  await page.reload();
  await page.getByRole("button", { name: `Change Groceries plan, ${eur(450, 2)}` }).waitFor();
  const plan = await fetch(origin + "/api/plans").then((r) => r.json() as Promise<{ month: string; plans: {category: string; cents: number}[] }>);
  if (plan.plans.find((p) => p.category === "Groceries")?.cents !== 45000) throw new Error("Plan changed accounting currency");
  if (plan.month !== reportingMonth()) throw new Error("Default plan month is not in reporting zone");
  if ((await ledger()).rows[0].amount !== before)
    throw new Error("Display conversion modified the ledger");
  if (errors.length) throw Error(errors.join("\n"));
  console.log("Non-EUR display, original EUR bank balance, fixed-rate notice, planning EUR and unchanged ledger verified");
} finally {
  await browser?.close();
  server.kill();
  await server.exited;
}
