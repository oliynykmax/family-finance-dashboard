import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { readFile, writeFile, lstat, open, rm } from "node:fs/promises";
import { BankConsent, bankName, parseSessions, publishSessionSecret, replaceSession } from "./bank-consent.ts";
import { instance } from "../worker/instance.ts";
import { validMemberId } from "../app/domain/Identity.ts";
import { atomicPrivateWrite } from "./setup-guide.ts";

const path = new URL("../bank-sessions.local.json", import.meta.url).pathname;
const [command, ...args] = Bun.argv.slice(2);
const [bankArg, memberArg, countryArg = "FI"] = args;
const help = "bun run bank init | status [--remote] | connect <OP|Nordea|Revolut> <member-id> [country] | publish <store-id> <secret-id>";
async function sessions() {
  const stat = await lstat(path).catch(() => {
    throw new Error("No local session file. New installation: bank init. Existing: securely restore its complete session JSON first.");
  });
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error("Session file must be a regular private file (chmod 600)");
  return parseSessions(JSON.parse(await readFile(path, "utf8")));
}
async function withLock<T>(action: () => Promise<T>): Promise<T> {
  const lockPath = path + ".lock";
  const lock = await open(lockPath, "wx", 0o600).catch(() => {
    throw new Error("Consent file is locked. If no other bank command is running, remove its .lock file.");
  });
  try {
    return await action();
  } finally {
    await lock.close();
    await rm(lockPath);
  }
}
async function hiddenCallback() {
  // Keep the one-time code out of terminal scrollback and shell history.
  process.stdout.write("Paste the complete callback address (input hidden): ");
  const quiet = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const input = createInterface({ input: process.stdin, output: quiet, terminal: true });
  try {
    return await input.question("");
  } finally {
    input.close();
    process.stdout.write("\n");
  }
}
function requireInteractive() {
  if (!process.stdin.isTTY) throw new Error("Run this command in an interactive terminal");
  return createInterface({ input: process.stdin, output: process.stdout });
}
async function client() {
  const appId = process.env.ENABLE_BANKING_APP_ID;
  const keyFile = process.env.ENABLE_BANKING_KEY_FILE;
  if (!appId || !keyFile) throw new Error("Set ENABLE_BANKING_APP_ID and ENABLE_BANKING_KEY_FILE (path to application RSA PEM)");
  return new BankConsent(await readFile(keyFile, "utf8"), appId);
}
async function run() {
  if (command === "--help" || command === undefined) {
    console.log(help);
    return;
  }
  if (command === "init" && !bankArg) {
    const io = requireInteractive();
    try {
      if ((await io.question("Only initialize a new installation without existing bank consents. Type NEW: ")).trim() !== "NEW") return;
      await writeFile(path, "{}\n", { flag: "wx", mode: 0o600 });
      console.log("New private session file initialized.");
    } finally {
      io.close();
    }
    return;
  }
  const existing = await sessions();
  if (command === "status" && (!bankArg || bankArg === "--remote") && !memberArg) {
    const check = bankArg === "--remote" ? await client() : undefined;
    for (const [key, session] of Object.entries(existing)) {
      const days = Math.ceil((Date.parse(session.valid_until) - Date.now()) / 86_400_000);
      const status = days <= 0 ? "expired" : days <= 14 ? "renew soon" : "valid";
      const remote = check ? await check.status(session.id).catch(() => "unavailable") : undefined;
      console.log(`${key}: ${status} (${session.valid_until.slice(0, 10)})${remote ? `; provider: ${remote}` : ""}`);
    }
    if (!Object.keys(existing).length) console.log("No bank consents configured.");
    return;
  }
  if (command === "connect" && bankArg && memberArg && args.length <= 3) {
    const bank = bankName(bankArg);
    if (!validMemberId(memberArg) || !/^[A-Z]{2}$/.test(countryArg))
      throw new Error("Expected a current household member ID and a two-letter country code");
    if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(instance.hostname) || /\.test$/.test(instance.hostname))
      throw new Error("Configure an actual dashboard hostname first");
    const io = requireInteractive();
    try {
      const key = `${bank}/${memberArg}`;
      console.log(`Connect ${key}. Verify this is the current ledger member ID (including members added later through MCP).`);
      if ((await io.question("Continue? Type CONNECT: ")).trim() !== "CONNECT") return;
      const api = await client();
      const flow = await api.start(bank, countryArg, `https://${instance.hostname}/bank/callback`);
      console.log("Open this provider authorization address in the browser and complete consent yourself:");
      console.log(flow.url);
      io.close();
      const returned = await hiddenCallback();
      const session = await api.exchange(flow, returned.trim());
      await withLock(async () => {
        const latest = await sessions();
        // Do not overwrite an independently renewed session or a different local file.
        if (JSON.stringify(latest[key]) !== JSON.stringify(existing[key]))
          throw new Error("Session changed during authorization; start again");
        await atomicPrivateWrite(path, JSON.stringify(replaceSession(latest, key, session), null, 2) + "\n");
      });
      console.log(`${key} stored privately; consent expires ${session.valid_until.slice(0, 10)}. Run bank publish to update Cloudflare.`);
    } finally {
      io.close();
    }
    return;
  }
  if (command === "publish" && bankArg && memberArg && args.length === 2) {
    const token = process.env.CLOUDFLARE_API_TOKEN;
    if (!token || process.env.CLOUDFLARE_ACCOUNT_ID !== instance.accountId)
      throw new Error("Set scoped CLOUDFLARE_API_TOKEN and matching CLOUDFLARE_ACCOUNT_ID");
    const io = requireInteractive();
    try {
      console.log(
        `Replace the entire ${instance.secretNames.ebSessions} value for ${instance.hostname} with ${Object.keys(existing).length} local session(s).`,
      );
      console.log("Ensure this local file contains every existing consent; Cloudflare will not return the old secret value.");
      if ((await io.question(`Type ${instance.hostname} to publish: `)).trim() !== instance.hostname) return;
      const status = await withLock(async () => {
        const latest = await sessions();
        if (JSON.stringify(latest) !== JSON.stringify(existing)) throw new Error("Session file changed; review and publish again");
        return publishSessionSecret(
          {
            account: instance.accountId,
            store: bankArg,
            secret: memberArg,
            storeName: instance.secretsStoreName,
            secretName: instance.secretNames.ebSessions,
            token,
          },
          existing,
        );
      });
      console.log(
        status === "active"
          ? "Consent secret is active. Refresh the dashboard to read the renewed sessions."
          : "Consent update accepted and pending. Allow propagation, then verify the secret status before refreshing.",
      );
    } finally {
      io.close();
    }
    return;
  }
  throw new Error(help);
}
// Do not print stack traces or untrusted API/JSON parsing error details which may contain private data.
try {
  await run();
} catch (error) {
  console.error(
    error instanceof SyntaxError || error instanceof TypeError || error?.constructor?.name === "ZodError"
      ? "Invalid configuration or command input"
      : error instanceof Error
        ? error.message
        : "Bank command failed",
  );
  process.exitCode = 1;
}
