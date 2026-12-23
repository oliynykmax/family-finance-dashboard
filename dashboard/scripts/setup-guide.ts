import { readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import configExample from "../instance.example.json";
import { validMemberId } from "../app/domain/Identity.ts";

type Config = typeof configExample;
type Ask = (question: string) => Promise<string>;
const hex = /^[a-f0-9]{32}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const nonzero = (value: string, re: RegExp) => re.test(value) && !/^0+(?:-0+)*$/.test(value);
const date = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const email = (value: string) => /^\S+@\S+\.\S+$/.test(value) && !/\.test$/i.test(value);

export async function atomicPrivateWrite(path: string, contents: string) {
  const temporary = `${path}.${randomUUID()}.local`;
  await writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
  try {
    await rename(temporary, path);
  } finally {
    await import("node:fs/promises").then(({ rm }) => rm(temporary, { force: true }));
  }
}

async function field(ask: Ask, name: string, current: string, validate: (v: string) => boolean) {
  while (true) {
    const answer = (await ask(`${name}${validate(current) ? ` [${current}]` : ""}: `)).trim() || current;
    if (validate(answer)) return answer;
    console.log("Invalid value; try again.");
  }
}

export async function collectInstance(current: Config, ask: Ask): Promise<Config> {
  const accountId = await field(ask, "Cloudflare account ID", current.accountId, (v) => nonzero(v, hex));
  const databaseId = await field(ask, "D1 database ID", current.databaseId, (v) => nonzero(v, uuid));
  const oauthNamespaceId = await field(ask, "OAuth KV namespace ID", current.oauthNamespaceId, (v) => nonzero(v, hex));
  const androidNamespaceId = await field(
    ask,
    "Android KV namespace ID",
    current.androidNamespaceId,
    (v) => nonzero(v, hex) && v !== oauthNamespaceId,
  );
  const hostname = await field(
    ask,
    "Dashboard hostname (no https://)",
    current.hostname,
    (v) => /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(v) && !/\.test$/.test(v),
  );
  const workerName = await field(ask, "Worker name", current.workerName, (v) => /^[a-z0-9][a-z0-9-]{0,62}$/.test(v));
  const addresses = await field(ask, "Allowed sign-in addresses (comma separated)", current.allowedEmails.join(", "), (v) =>
    v.split(",").every((part) => email(part.trim())),
  );
  const startDate = await field(ask, "Import start date (YYYY-MM-DD)", current.startDate, date);
  return {
    ...current,
    accountId,
    databaseId,
    oauthNamespaceId,
    androidNamespaceId,
    hostname,
    workerName,
    allowedEmails: [...new Set(addresses.split(",").map((v) => v.trim()))],
    startDate,
  };
}

export async function collectMembers(ask: Ask) {
  const count = Number(await field(ask, "How many household members?", "1", (v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 100));
  const members: { id: string; label: string }[] = [];
  for (let i = 0; i < count; i++) {
    const id = await field(ask, `Member ${i + 1} stable ID`, `member${i + 1}`, (v) => validMemberId(v) && !members.some((m) => m.id === v));
    const label = await field(ask, `Member ${i + 1} display name`, `Member ${i + 1}`, (v) => Boolean(v.trim()) && !/[\p{Cc}]/u.test(v));
    members.push({ id, label });
  }
  const joint = count > 1 && (await field(ask, "Track a shared account? (yes/no)", "yes", (v) => ["yes", "no"].includes(v))) === "yes";
  return (
    `joint = ${joint}\n` + members.map((m) => `\n[[members]]\nid = ${JSON.stringify(m.id)}\nlabel = ${JSON.stringify(m.label)}\n`).join("")
  );
}

export async function guidedSetup(configPath: string, membersPath: string) {
  if (!process.stdin.isTTY) throw new Error("Run setup --guide in an interactive terminal");
  const io = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("Enter resource IDs from your own Cloudflare account. No network requests, deployment or secret values are needed.");
    console.log("Create D1 and two separate KV namespaces first; see docs/self-hosting.md for commands.");
    const current = JSON.parse(await readFile(configPath, "utf8")) as Config;
    const next = await collectInstance(current, (q) => io.question(q));
    // Existing rosters and legacy member settings are left alone unless explicitly selected.
    let members: string | undefined;
    if ((await io.question("Set a new household roster? Only do this before importing data (yes/no) [no]: ")).trim() === "yes")
      members = await collectMembers((q) => io.question(q));
    if ((await io.question(`Save local config for ${next.hostname}${members ? " and new roster" : ""}? Type SAVE: `)).trim() !== "SAVE") {
      console.log("No changes saved.");
      return;
    }
    await atomicPrivateWrite(configPath, JSON.stringify(next, null, 2) + "\n");
    if (members) await atomicPrivateWrite(membersPath, members);
    console.log("Local settings saved. Run bun run doctor; then configure authentication and secrets using docs/self-hosting.md.");
  } finally {
    io.close();
  }
}
