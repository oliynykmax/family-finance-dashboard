import { instance, assertDeployable } from "../worker/instance.ts";
import { seedHousehold } from "../app/domain/Identity.ts";

let failed = false;
function check(label: string, action: () => void) {
  try {
    action();
    console.log(`OK  ${label}`);
  } catch (error) {
    failed = true;
    console.log(`FIX ${label}: ${error instanceof Error ? error.message : "invalid configuration"}`);
  }
}
check("Local instance and roster", assertDeployable);
check("Independent KV namespaces", () => {
  if (instance.oauthNamespaceId === instance.androidNamespaceId) throw new Error("Create separate OAuth and Android namespaces");
});
check("Cloudflare target account", () => {
  if (process.env.CLOUDFLARE_ACCOUNT_ID !== instance.accountId) throw new Error("Set CLOUDFLARE_ACCOUNT_ID to your configured account");
});
check("Cloudflare CLI", () => {
  if (!Bun.which("cf")) throw new Error("Install cf for D1 migrations");
});
console.log(
  `${seedHousehold.members.length} configured household member(s); ${Object.values(instance.feeds).filter(Boolean).length} optional feed flag(s) enabled.`,
);
console.log("Offline preflight only. Verify OAuth, Secrets Store bindings, D1 migrations and feed credentials before deployment.");
process.exitCode = failed ? 1 : 0;
