import { assertIdentity } from "../app/domain/Identity.ts";
// Server-only instance configuration. Never include secret values here.
import config from "../instance.local.json";
type AdapterConfig = { publicKey: { kty: "EC"; crv: "P-256"; x: string; y: string }; expires: string };
export const instance = config as Omit<typeof config, "dotAdapter" | "hostAliases"> & {
  dotAdapter: AdapterConfig | null;
  hostAliases: readonly string[];
};
export const adapterIdentity = () =>
  instance.dotAdapter
    ? {
        publicKey: instance.dotAdapter.publicKey,
        audience: `https://${instance.hostname}/api/dot-adapter`,
        expiresAt: Date.parse(instance.dotAdapter.expires),
      }
    : null;
export function assertDeployable() {
  assertIdentity();
  if (!["custom-domain", "service-binding"].includes(instance.ingressMode)) throw new Error("Unsupported ingress mode");
  if (!instance.hostAliases.every((host) => /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(host) && host !== instance.hostname))
    throw new Error("Invalid host aliases");
  const adapter = adapterIdentity();
  if (
    adapter &&
    (!Number.isFinite(adapter.expiresAt) ||
      adapter.expiresAt <= Date.now() ||
      adapter.publicKey.kty !== "EC" ||
      adapter.publicKey.crv !== "P-256" ||
      ![adapter.publicKey.x, adapter.publicKey.y].every((v) => /^[A-Za-z0-9_-]{43}$/.test(v)))
  )
    throw new Error("Invalid signed adapter identity");
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(instance.secretsStoreName)) throw new Error("Invalid Secrets Store name");
  if (!Object.values(instance.secretNames).every((name) => /^[A-Z][A-Z0-9_]{2,100}$/.test(name))) throw new Error("Invalid secret names");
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
