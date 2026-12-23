import { investmentConnections, type CredentialNames } from "./investment-connections.ts";
import { assertIdentity, PRIMARY_ID, SECONDARY_ID, validMemberId } from "../app/domain/Identity.ts";
// Server-only instance configuration. Never include secret values here.
import config from "../instance.local.json";
type AdapterConfig = {
  publicKey: { kty: "EC"; crv: "P-256"; x: string; y: string };
  expires: string;
};
export const instance = config as Omit<typeof config, "dotAdapter" | "hostAliases" | "monobankSecrets" | "trading212Secrets" | "bybitSecrets"> & {
  dotAdapter: AdapterConfig | null;
  hostAliases: readonly string[];
  monobankSecrets?: Readonly<Record<string, string>>;
  trading212Secrets?: Readonly<Record<string, CredentialNames>>;
  bybitSecrets?: Readonly<Record<string, CredentialNames>>;
};
export function monobankSecretNames() {
  const refs: Record<string, string> = {};
  if (instance.feeds.monobankMember1) refs[PRIMARY_ID] = instance.secretNames.monoMember1;
  if (instance.feeds.monobankMember2) refs[SECONDARY_ID] = instance.secretNames.monoMember2;
  for (const [id, name] of Object.entries(instance.monobankSecrets ?? {})) {
    if (!validMemberId(id) || !/^[A-Z][A-Z0-9_]{2,100}$/.test(name) || (refs[id] && refs[id] !== name))
      throw new Error("Invalid or conflicting Monobank secret binding for household member");
    refs[id] = name;
  }
  if (!Object.keys(refs).every(validMemberId)) throw new Error("Monobank requires a configured member");
  return refs;
}
export const configuredInvestments = () => investmentConnections(instance, PRIMARY_ID);
export const hasBankFeeds = () => Object.values(instance.feeds).some(Boolean) || Object.keys(monobankSecretNames()).length > 0 || configuredInvestments().length > 0;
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
  monobankSecretNames();
  configuredInvestments();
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
