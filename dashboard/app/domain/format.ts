import { reportedValue, reporting, reportingDay } from "../../core/reporting.ts";
// Making an Intl formatter costs far more than using one, so each option set gets one, made on first use.
// An invalid date reads "Invalid Date", as toLocaleString has it.
export function dateFormat(options: Intl.DateTimeFormatOptions, locale = "en-GB") {
  let format: Intl.DateTimeFormat | undefined;
  return (date: Date) =>
    Number.isNaN(date.getTime()) ? "Invalid Date" : (format ??= new Intl.DateTimeFormat(locale, options)).format(date);
}

function numberFormat(options?: Intl.NumberFormatOptions) {
  let format: Intl.NumberFormat | undefined;
  return (value: number) => (format ??= new Intl.NumberFormat("en-GB", options)).format(value);
}

export const PRIVATE_MODE_KEY = "ff-private-mode";

const EMOJIS = [
  "🍕",
  "🌮",
  "🍣",
  "🍩",
  "🍪",
  "🍉",
  "🍓",
  "🍍",
  "🥑",
  "🍿",
  "🐱",
  "🐶",
  "🦊",
  "🐼",
  "🐸",
  "🐙",
  "🦄",
  "🐝",
  "🦋",
  "🐢",
  "🦀",
  "🐳",
  "🌵",
  "🌻",
  "🌈",
  "⭐",
  "🌙",
  "🎈",
  "🎁",
  "🎲",
  "🎸",
  "🚀",
  "🪐",
  "🧸",
];

const seed = (Math.random() * 2 ** 32) >>> 0;
export function emojis(value: number) {
  // Keep the same replacement across rerenders, with a fresh mapping on each page load.
  let hash = seed;
  for (const digit of Math.round(value * 100).toString()) hash = Math.imul(hash ^ digit.charCodeAt(0), 16777619);
  const first = (hash >>> 0) % EMOJIS.length;
  const second = (Math.imul(hash ^ (hash >>> 15), 2246822507) >>> 0) % EMOJIS.length;
  return EMOJIS[first] + EMOJIS[second];
}

const euros = numberFormat({ minimumFractionDigits: 0, maximumFractionDigits: 0 });
const cents = numberFormat({ minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const rawEur = (value: number, digits: 0 | 2 = 0) => (value < 0 ? "−" : "") + "€" + (digits ? cents : euros)(Math.abs(value));
const reported = [0, 2].map((digits) => numberFormat({
  style: "currency", currency: reporting.currency, currencyDisplay: "code",
  minimumFractionDigits: digits, maximumFractionDigits: digits,
}));
export const eur = (value: number, digits: 0 | 2 = 0) =>
  reporting.currency === "EUR" ? rawEur(value, digits) : (value < 0 ? "−" : "") + reported[digits === 0 ? 0 : 1](Math.abs(reportedValue(value)));

// An amount's two readings: what it says, and what private mode shows instead. The page renders both and a CSS
// rule on <html data-private-mode> picks one, so toggling private mode re-renders nothing.
export type Amount = readonly [real: string, masked: string];
export const amount = (value: number, digits: 0 | 2 = 0): Amount => [eur(value, digits), emojis(value)];

// The same pair from an already-formatted real reading, like Payments' signed amounts.
export const amountOf = (real: string, value: number): Amount => [real, emojis(value)];

export function formatAmounts(masked: boolean) {
  return {
    eur: masked ? emojis : eur,
    short: (value: number) =>
      masked
        ? emojis(value)
        : Math.abs(reportedValue(value)) >= 10000
          ? (value < 0 ? "−" : "") + (reporting.currency === "EUR" ? "€" : reporting.currency + " ") + (Math.abs(reportedValue(value)) / 1000).toFixed(1).replace(/\.0$/, "") + "K"
          : eur(value),
    tick: (value: number) => (masked ? emojis(value) : reportedValue(value) >= 10000 ? eur(value / 1000) + "K" : eur(value)),
    mask: (value: number, text: string) => (masked ? emojis(value) : text),
  };
}

export const count = numberFormat();

const longMonthYear = dateFormat({ month: "long", year: "numeric" });
export const monthLabel = (month: string) => longMonthYear(new Date(month + "-01T00:00:00"));

const longMonth = dateFormat({ month: "long" });
export const monthName = (month: string) => longMonth(new Date(month + "-01T00:00:00"));

const dayMonth = dateFormat({ day: "numeric", month: "long" });
export const dayAndMonth = (date: string) => dayMonth(new Date(date + "T00:00:00"));

export const helsinkiToday = reportingDay;
