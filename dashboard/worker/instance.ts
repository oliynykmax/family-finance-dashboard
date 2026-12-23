// Server-only instance configuration. Never include secret values here.
import config from "../instance.local.json";
export const instance = config;
export function assertDeployable() {
  const id = /^[a-f0-9]{32}$/;
  if (
    !id.test(instance.accountId) ||
    /^0+$/.test(instance.accountId) ||
    [instance.oauthNamespaceId, instance.androidNamespaceId].some((v) => !id.test(v) || /^0+$/.test(v)) ||
    !/^[a-f0-9-]{36}$/.test(instance.databaseId) ||
    /^0+(?:-0+)+$/.test(instance.databaseId)
  )
    throw new Error("Configure your own Cloudflare resources in instance.local.json");
  if (
    !/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(instance.hostname) ||
    /\.test$/.test(instance.hostname) ||
    !/^[a-z0-9-]+$/.test(instance.workerName)
  )
    throw new Error("Configure an actual instance hostname and worker name");
  if (!instance.allowedEmails.length || instance.allowedEmails.some((e) => !/^\S+@\S+\.\S+$/.test(e) || /\.test$/i.test(e)))
    throw new Error("Configure your household's allowed sign-in emails");
  if (!/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(instance.androidPackage))
    throw new Error("Configure a valid Android package identifier");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(instance.startDate)) throw new Error("Configure a valid import start date");
}
