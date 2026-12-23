// The merchant key every rule is looked up by. A port of pipeline/load.py merchant_key, used when the Worker stores
// rows from the bank APIs, so live rows get the same keys as statement rows.

// Who a transfer went to or came from is the name; the direction word only splits one payee into several keys.
const DIRECTION = /^(?:transfer to|transfer from|payment from|payment to|to|from)\s+/;
// Card terminals and payment processors prefix the shop name: "VFI*Louhelan", "SumUp *Mak Cafes", "INT*JOBmeal".
const PROCESSOR = /^(?:vfi|sumup|int|zettle|izettle|sq)\s*\*\s*|^vfi\s+/;

export function merchantKey({ account, kind, counterparty }: { account: string; kind: string; counterparty: string }): string {
  const card = counterparty.trim().match(/^\d{4,6}\*+(\d{4})$/);
  if (card) return `card ${card[1]}`; // Monobank card-to-card transfer, known only by the card's last digits
  let s = counterparty;
  if ((account === "op" || account.startsWith("op_")) && kind === "CARD PAYMENT") s = s.replace(/\s+[A-Z]{3,}$/, ""); // trailing city
  s = s.replace(/[‐-―−]/g, "-").toLowerCase(); // typographic dashes are the same hyphen
  s = s.replace(PROCESSOR, "");
  s = s.replace(/\*[a-z0-9]{6,}/g, "");
  s = s.replace(/[\d#]+/g, " ");
  s = s.replace(/[^\p{L}\p{N}_&*.' -]/gu, " ");
  s = s.replace(/\s+/g, " ").trim();
  return s.replace(DIRECTION, "");
}

export function merchantChoices<T extends { flow: string; merchant: string; brand: string }>(txns: ReadonlyArray<T>) {
  const spending = txns.filter((t) => t.flow === "expense" && t.merchant && t.brand);
  const brands = new Map<string, Set<string>>();
  for (const t of spending) brands.set(t.merchant, (brands.get(t.merchant) ?? new Set()).add(t.brand));
  const byName = new Map<string, { name: string; value: string; transaction: T }>();
  for (const t of spending) {
    const name = t.brand;
    const shared = (brands.get(t.merchant)?.size ?? 0) > 1;
    const value = shared || merchantKey({ account: "", kind: "", counterparty: name }) === t.merchant ? name : t.merchant;
    byName.set(name.toLowerCase(), { name, value, transaction: t });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

type MerchantCategoryEvidence = {
  flow: string;
  brand: string;
  merchant: string;
  category: string;
  confidence: string;
  edited?: string | null;
};

export function merchantCategoryDefaults(txns: readonly MerchantCategoryEvidence[]) {
  const defaults = new Map<string, string | null>();
  for (const t of txns) {
    if (t.flow !== "expense" || !t.merchant || !t.brand || !t.category || t.category === "Other spending") continue;
    if (t.confidence !== "high" && !t.edited) continue;
    const key = t.brand.toLowerCase();
    const previous = defaults.get(key);
    defaults.set(key, previous === undefined || previous === t.category ? t.category : null);
  }
  return defaults;
}
