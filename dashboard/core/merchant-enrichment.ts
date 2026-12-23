import type { MerchantLogo, Model, Rules } from "../app/domain/contracts.ts";

export type MerchantProfile = {
  merchant: string;
  brand: string;
  domain: string;
  category: string;
  icon: string | null;
};

export function withMerchantProfiles(rules: Rules, profiles: readonly MerchantProfile[]): Rules {
  const merchants = { ...rules.merchants };
  const brands = { ...rules.brands };
  const logos = { ...rules.logos };
  for (const profile of profiles) {
    // Deployed rules (and later, explicit payment edits) win over automation.
    if (!Object.hasOwn(merchants, profile.merchant)) {
      Object.defineProperty(merchants, profile.merchant, {
        value: { category: profile.category, confidence: "high", note: "Merchant enrichment" },
        enumerable: true,
      });
    }
    if (!Object.hasOwn(brands, profile.merchant)) {
      Object.defineProperty(brands, profile.merchant, { value: { brand: profile.brand, domain: profile.domain }, enumerable: true });
    }
    if (profile.icon && !Object.hasOwn(logos, profile.domain)) {
      logos[profile.domain] = "data:image/png;base64," + profile.icon;
    }
  }
  return { ...rules, merchants, brands, logos };
}

export function withMerchantLogos(rules: Rules, logos: readonly MerchantLogo[]): Rules {
  if (!logos.length) return rules;
  const brands = { ...rules.brands };
  const images = { ...rules.logos };
  for (const { merchant, icon } of logos) {
    const domain = `merchant-logo:${merchant}`;
    Object.defineProperty(brands, merchant, { value: { ...brands[merchant], domain }, enumerable: true });
    images[domain] = "data:image/png;base64," + icon;
  }
  return { ...rules, brands, logos: images };
}

// Never include account IDs, dates, amounts, counterparties or raw bank descriptions in the output.
export function merchantCandidates(model: Model, keys: readonly string[], limit = 12): { merchant: string }[] {
  const unknown = new Set(
    model.txns
      .filter((r) => r.flow === "expense" && r.confidence === "unknown" && r.category === "Other spending" && !r.edited)
      .map((r) => r.merchant),
  );
  return keys
    .filter((key) => /^[\p{L}\p{M}][\p{L}\p{M}0-9 .&'’()_+/-]{1,199}$/u.test(key) && unknown.has(key))
    .slice(0, limit)
    .map((merchant) => ({ merchant }));
}
