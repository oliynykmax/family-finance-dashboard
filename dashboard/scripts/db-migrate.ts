import { instance } from "../worker/instance.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const configured = instance.databaseId;
if (!uuid.test(configured) || /^0+(?:-0+)+$/.test(configured))
  throw new Error("Set databaseId in instance.local.json");
if (process.env.CLOUDFLARE_ACCOUNT_ID !== instance.accountId || !/^[a-f0-9]{32}$/.test(instance.accountId) || /^0+$/.test(instance.accountId))
  throw new Error("Set CLOUDFLARE_ACCOUNT_ID to the configured account");
const cf = Bun.which("cf");
if (!cf) throw new Error("Install the Cloudflare CLI (cf) before applying migrations");
const command = Bun.argv.includes("--list") ? "list" : "apply";
const args = [cf, "d1", "migrations", command, configured, "--dir", new URL("../migrations", import.meta.url).pathname];
if (Bun.argv.includes("--dry-run")) args.push("--dry-run");
const result = Bun.spawnSync(args, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
process.exit(result.exitCode ?? 1);
