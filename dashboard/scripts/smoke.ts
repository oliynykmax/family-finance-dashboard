import { MEMBER_IDS, OWNER_IDS, household, labelFor } from "../app/domain/Identity.ts";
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
  await page.goto(origin + "/?month=2026-12");
  await page.getByRole("heading", { name: "Analytics", exact: true }).waitFor();
  await page.getByText("Spending by category", { exact: true }).waitFor();
  const initialSpending = await page.locator(".analytics-summary strong").innerText();
  if (OWNER_IDS.length === 1 && (await page.locator("#filters").isVisible()))
    throw new Error("Solo mode shows a redundant people selector");
  if (MEMBER_IDS.length > 2) {
    const who = page.getByRole("combobox", { name: "People", exact: true });
    const last = MEMBER_IDS.at(-1)!;
    await who.selectOption(last);
    await page.locator(".analytics-summary").getByText(labelFor(last), { exact: true }).waitFor({ state: "visible" });
    await who.selectOption("all");
  }
  await page.getByRole("link", { name: "Planning", exact: true }).click();
  await page.getByRole("button", { name: "+ Plan for Groceries", exact: true }).click();
  await page.getByRole("textbox", { name: "Groceries plan in euros" }).fill("450");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).waitFor({ state: "hidden" });
  await page.reload();
  await page.getByRole("button", { name: "Change Groceries plan, €450.00" }).waitFor();
  await page.getByRole("link", { name: "Payments", exact: true }).click();
  await page.getByText("Example grocery", { exact: true }).first().waitFor();
  const purchase = page.getByRole("button", { name: /Example grocery.*Edit transaction/ }).first();
  await purchase.click();
  const toggle = page.getByRole("switch", { name: "Exclude from analytics" });
  await toggle.waitFor();
  if (await toggle.isChecked()) throw new Error("Exclusion defaulted on");
  const saveButton = page.locator("#ed-save");
  const writes: unknown[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/edits") || r.url().endsWith("/api/analytics-exclusions")) writes.push(r.postDataJSON());
  });
  await toggle.click();
  if (!(await toggle.isChecked()) || !(await saveButton.isEnabled()) || writes.length) throw new Error("Switch did not update locally");
  await page.route("**/api/edits", (route) => route.fulfill({ status: 503 }));
  await saveButton.click();
  await page.getByText("Could not save. Check your connection and try again.").waitFor();
  if (!(await toggle.isChecked()) || !(await saveButton.isEnabled())) throw new Error("Failed save lost the draft");
  await page.unroute("**/api/edits");
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/edits") && r.ok());
  await saveButton.click();
  await saved;
  await toggle.waitFor({ state: "hidden" });
  const payload = writes.at(-1) as { changes: unknown[]; analyticsExclusion?: { id: string; excluded: boolean } };
  if (payload.changes.length || !payload.analyticsExclusion?.id || !payload.analyticsExclusion.excluded) throw new Error("Exclusion-only save changed category");
  await page.reload();
  await page.getByText(/Excluded from analytics/).first().waitFor({ state: "visible" });
  await page.goto(origin + "/?month=2026-12");
  await page.getByText("Spending by category", { exact: true }).waitFor();
  if ((await page.locator(".analytics-summary strong").innerText()) === initialSpending) throw new Error("Analytics total did not change");
  await page.goto(origin + "/payments");
  await purchase.click();
  if (!(await toggle.isChecked())) throw new Error("Exclusion did not survive reload");
  const restoreCount = writes.length;
  await toggle.click();
  if (await toggle.isChecked() || writes.length !== restoreCount || !(await saveButton.isEnabled())) throw new Error("Restore did not update locally");
  const restored = page.waitForResponse((r) => r.url().endsWith("/api/edits") && r.ok());
  await saveButton.click();
  await restored;
  await toggle.waitFor({ state: "hidden" });
  await page.reload();
  await page.getByText("Example grocery", { exact: true }).first().waitFor();
  if (await page.getByText(/Excluded from analytics/).count()) throw new Error("Restored payment still marked excluded");
  await page.goto(origin + "/?month=2026-12");
  await page.getByText("Spending by category", { exact: true }).waitFor();
  if ((await page.locator(".analytics-summary strong").innerText()) !== initialSpending) throw new Error("Restored analytics total did not return");
  await page.goto(origin + "/payments");
  const incomeRow = page.getByRole("button", { name: /Example employer.*Edit transaction/ }).first();
  await incomeRow.click();
  await toggle.waitFor();
  if (await page.locator("#ed-delete").isVisible()) throw new Error("Income editor exposed spending deletion");
  if (await saveButton.isEnabled()) throw new Error("Untouched income incorrectly enabled Save");
  await toggle.click();
  if (!(await saveButton.isEnabled()) || !(await toggle.isChecked())) throw new Error("Income exclusion is not editable");
  const incomeSaved = page.waitForResponse((r) => r.url().endsWith("/api/edits") && r.ok());
  await saveButton.click();
  await incomeSaved;
  await toggle.waitFor({ state: "hidden" });
  await incomeRow.click();
  if (!(await toggle.isChecked())) throw new Error("Income exclusion did not persist");
  await toggle.click();
  const incomeRestored = page.waitForResponse((r) => r.url().endsWith("/api/edits") && r.ok());
  await saveButton.click();
  await incomeRestored;
  await toggle.waitFor({ state: "hidden" });
  const lidl = page.locator('img.payment-merchant-mark[src="/logos/lidl.fi.png"]').first();
  await lidl.waitFor({ state: "visible" });
  await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('img.payment-merchant-mark[src="/logos/lidl.fi.png"]')).some((img) => img.complete && img.naturalWidth > 0));
  await page.locator(".cicon svg.material-payment-icon").first().waitFor({ state: "visible" });
  if (OWNER_IDS.length === 1 && (await page.getByRole("combobox", { name: "Who", exact: true }).count()))
    throw new Error("Solo mode has a payment-owner filter");
  if (MEMBER_IDS.length > 2) {
    const last = MEMBER_IDS.at(-1)!;
    const who = page.getByRole("combobox", { name: "Who", exact: true });
    await who.selectOption(last);
    const payment = page.getByRole("button", { name: new RegExp(labelFor(last)) }).first();
    await payment.waitFor({ state: "visible" });
    await who.selectOption("all");
    await page.goto(origin + "/year");
    await page.getByRole("heading", { name: "Yearly report" }).waitFor();
    await page.getByText("Spending and transfers by person", { exact: true }).click();
    await page.locator('#butterfly svg[aria-label="Spending per category by household member"]').waitFor();
  }
  await page.getByRole("link", { name: "Net worth", exact: true }).click();
  await page.getByRole("heading", { name: "Net worth", exact: true }).waitFor();
  if (MEMBER_IDS.length > 2)
    await page
      .locator(".networth-accounts .phead")
      .getByText(labelFor(MEMBER_IDS.at(-1)!), { exact: true })
      .waitFor({ state: "visible" });
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Toggle theme" }).click();
  if (await page.locator(".classic-payment-icon").count()) throw new Error("Classic payment icons rendered");
  if (await page.locator("html[data-payment-icons]").count()) throw new Error("Legacy theme icon toggle still active");
  // Same compiled frontend, different persisted roster returned by its normal data endpoint.
  const runtimeMember = { id: "runtime_added", label: "Runtime added person" };
  await page.route(origin + "/api/data", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { household: typeof household; rows: Record<string, unknown>[] };
    body.household = { ...household, members: [...household.members, runtimeMember] };
    body.rows.push({ ...body.rows[0], id: "runtime-fixture", owner: runtimeMember.id, account: "revolut_runtime_added", amount: -12, amount_orig: -12, counterparty: "Runtime fixture", merchant: "runtime fixture", kind: "", peer: undefined });
    body.rows.push(
      { ...body.rows[0], id: "runtime-auth-zero", owner: runtimeMember.id, account: "revolut_runtime_added", amount: 0, amount_orig: 0, counterparty: "Synthetic zero authorization", merchant: "synthetic zero authorization", kind: "", peer: undefined, source: "api", pending: true },
      { ...body.rows[0], id: "runtime-pending-payment", owner: runtimeMember.id, account: "revolut_runtime_added", amount: -7.5, amount_orig: -7.5, counterparty: "Synthetic pending purchase", merchant: "synthetic pending purchase", kind: "", peer: undefined, source: "api", pending: true },
    );
    await route.fulfill({ response, json: body });
  });
  await page.goto(origin + "/payments");
  const runtimeFilter = page.getByRole("combobox", { name: "Who", exact: true });
  await runtimeFilter.selectOption(runtimeMember.id);
  await page.getByRole("button", { name: /Runtime added person/ }).first().waitFor({ state: "visible" });
  await page.getByText("Synthetic pending purchase", { exact: true }).waitFor({ state: "visible" });
  if (await page.getByText("Synthetic zero authorization", { exact: true }).count())
    throw new Error("Zero-value bank authorization is visible in Payments");
  if (errors.length || extern.length) throw new Error(`Unexpected browser events: ${JSON.stringify({ errors, extern })}`);
  console.log("Analytics, plan save/reload and payment list verified; no external requests or page errors.");
} finally {
  await browser?.close();
  server.kill();
}
