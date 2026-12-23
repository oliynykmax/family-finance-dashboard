import profile from "../members.local.toml";

export interface Reporting {
  readonly currency: string;
  readonly eurRate: number;
  readonly timeZone: string;
}
export const defaultReporting: Reporting = { currency: "EUR", eurRate: 1, timeZone: "Europe/Helsinki" };

export function resolveReporting(input: unknown = {}): Reporting {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((key) => !["currency", "eurRate", "timeZone"].includes(key))) throw new Error("Invalid reporting profile");
  const { currency = defaultReporting.currency, eurRate, timeZone = defaultReporting.timeZone } = input as Partial<Reporting>;
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) || !Intl.supportedValuesOf("currency").includes(currency))
    throw new Error("Reporting currency must be a supported ISO 4217 code");
  const rate = eurRate ?? (currency === "EUR" ? 1 : NaN);
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1e6 || (currency === "EUR" && rate !== 1))
    throw new Error("Set an explicit positive reporting.eurRate (units per EUR); EUR requires 1");
  if (typeof timeZone !== "string" || !/^(UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+)$/.test(timeZone))
    throw new Error("Reporting time zone must be an IANA zone");
  try { new Intl.DateTimeFormat("en", { timeZone }); } catch { throw new Error("Invalid reporting time zone"); }
  return { currency, eurRate: rate, timeZone };
}

export const reporting = resolveReporting((profile as { reporting?: unknown }).reporting);
export const reportedValue = (eur: number, config = reporting) => eur * config.eurRate;
export const reportingNotice = (config = reporting) => config.currency === "EUR" ? "" :
  `Estimates in ${config.currency} · Fixed rate: 1 EUR = ${config.eurRate} ${config.currency} · Plans entered in EUR`;
export const reportingDay = (now = new Date(), config = reporting) =>
  now.toLocaleDateString("sv-SE", { timeZone: config.timeZone });
export const reportingMonth = (now = new Date(), config = reporting) => reportingDay(now, config).slice(0, 7);
