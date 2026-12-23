import { instance, assertDeployable } from "../worker/instance.ts";
assertDeployable();
if (process.env.CLOUDFLARE_ACCOUNT_ID !== instance.accountId)
  throw new Error("Configured Cloudflare account and deployment account do not match");
if (process.env.FINANCE_CUTOVER_ACTIVE !== "true") throw new Error("Explicitly set FINANCE_CUTOVER_ACTIVE=true for your instance");
for (const command of [
  ["bun", "run", "check"],
  ["bun", "test"],
  ["bun", "run", "build"],
  ["bun", "alchemy", "deploy", "--stage", "prod"],
]) {
  const result = Bun.spawnSync(command, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1);
}
