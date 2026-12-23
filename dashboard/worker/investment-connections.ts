import { validMemberId, accountFor } from "../app/domain/Identity.ts";

type Provider = "t212" | "bybit";
export type CredentialNames = Readonly<{ id: string; secret: string }>;
export type InvestmentConnection = Readonly<{ feed: string; owner: string; provider: Provider; names: CredentialNames }>;
type Config = {
  feeds: { trading212: boolean; bybit: boolean };
  secretNames: { t212Id: string; t212Secret: string; bybitId: string; bybitSecret: string };
  trading212Secrets?: Readonly<Record<string, CredentialNames>>;
  bybitSecrets?: Readonly<Record<string, CredentialNames>>;
};

const secret = /^[A-Z][A-Z0-9_]{2,100}$/;

/** Resolve stable account IDs; legacy primary feeds retain their IDs and existing history. Secret values never enter this config. */
export function investmentConnections(config: Config, primary: string): InvestmentConnection[] {
  const out: InvestmentConnection[] = [];
  const used = new Set<string>();
  const add = (provider: Provider, owner: string, names: CredentialNames) => {
    if (!validMemberId(owner) || !names || Object.keys(names).length !== 2 ||
      typeof names.id !== "string" || typeof names.secret !== "string" ||
      !secret.test(names.id) || !secret.test(names.secret) || names.id === names.secret)
      throw new Error("Invalid investment connection secret names or member ID");
    const feed = owner === primary ? provider : accountFor(provider, owner);
    const previous = out.find((c) => c.feed === feed);
    if (previous) {
      if (previous.names.id !== names.id || previous.names.secret !== names.secret) throw new Error("Conflicting legacy investment connection");
      return;
    }
    if (used.has(names.id) || used.has(names.secret)) throw new Error("Investment credentials cannot be shared between connections");
    used.add(names.id); used.add(names.secret);
    out.push({ feed, owner, provider, names });
  };
  if (config.feeds.trading212) add("t212", primary, { id: config.secretNames.t212Id, secret: config.secretNames.t212Secret });
  if (config.feeds.bybit) add("bybit", primary, { id: config.secretNames.bybitId, secret: config.secretNames.bybitSecret });
  for (const [owner, names] of Object.entries(config.trading212Secrets ?? {})) add("t212", owner, names);
  for (const [owner, names] of Object.entries(config.bybitSecrets ?? {})) add("bybit", owner, names);
  return out;
}
