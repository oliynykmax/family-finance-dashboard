import { PRIMARY_ID, LEGACY_SECONDARY_ID, accountFor } from "../app/domain/Identity.ts";
// Bank API rows -> the statement row shape (build/history.json), so live rows get the same merchant keys, kinds and
// details the categorization rules were written against. The Worker stores what these return.
import { merchantKey } from "./merchant.ts";

/** A row in the statement shape, before the model categorizes it. */
export interface FeedRow {
  id: string;
  date: string;
  account: string;
  owner: string;
  amount: number;
  amount_orig: number;
  currency: string;
  counterparty: string;
  kind: string;
  details: string;
  party: string;
  iban: string;
  merchant: string;
  source: "api";
  pending?: true;
  /** Seconds since midnight in the bank's local time; only feeds that report a time of day set it. */
  time?: number;
}

/** The fields of an Enable Banking transaction this reads. */
export interface EbTransaction {
  entry_reference: string | null;
  credit_debit_indicator: "DBIT" | "CRDT";
  transaction_amount: { amount: string | number; currency?: string };
  status?: string;
  booking_date?: string | null;
  value_date?: string | null;
  transaction_date?: string | null;
  bank_transaction_code?: {
    description?: string | null;
    code?: string | null;
  } | null;
  creditor?: { name?: string | null } | null;
  debtor?: { name?: string | null } | null;
  creditor_account?: { iban?: string | null } | null;
  debtor_account?: { iban?: string | null } | null;
  remittance_information?: string[] | null;
}

export interface MonoItem {
  readonly id: string;
  readonly time: number;
  readonly amount: number;
  readonly description: string;
  readonly mcc: number;
  readonly hold?: boolean;
}
export interface T212Item {
  type: string;
  amount: number;
  currency: string;
  reference: string;
  dateTime: string;
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const round2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;

// Enable Banking bank_transaction_code -> the statement's kind column, per bank.
const KINDS: Record<string, Record<string, string>> = {
  op: {
    PKORTTIMAKSU: "CARD PAYMENT",
    TILISIIRTO: "BANK TRANSFER",
    KÄTEISPANO: "CASH DEPOSIT",
    KÄTEISNOSTO: "ATM WITHDRAWAL",
    AUTOMAATTINOSTO: "ATM WITHDRAWAL",
  },
  nordea: { Korttiosto: "Card purchase", Palkka: "Salary", Pano: "Deposit" },
  revolut: {
    CARD_PAYMENT: "Merchant",
    CARD_REFUND: "Refund",
    TOPUP: "Top up",
    TRANSFER: "Others",
    REV_PAYMENT: "Others",
    ATM: "ATM",
    EXCHANGE: "Exchange",
  },
};

type Fields = Omit<FeedRow, "party" | "iban" | "details" | "source" | "merchant"> & Partial<Pick<FeedRow, "iban" | "details">>;

function row(fields: Fields): FeedRow {
  const r = { party: "", iban: "", details: "", source: "api" as const, ...fields };
  return { ...r, merchant: merchantKey(r) };
}

/** One Enable Banking transaction of an EUR account. `account` is op, nordea_member2, revolut_member1, revolut_member2 or revolut_joint. */
export function fromEnableBanking(account: string, owner: string, t: EbTransaction): FeedRow {
  const out = t.credit_debit_indicator === "DBIT";
  const amount = round2((out ? -1 : 1) * Number(t.transaction_amount.amount));
  const code = t.bank_transaction_code?.description ?? t.bank_transaction_code?.code ?? "";
  const name = clean(out ? t.creditor?.name : t.debtor?.name);
  const info = (t.remittance_information ?? [])
    .flatMap((s: string) => s.split("\n"))
    .map(clean)
    .filter(Boolean);
  const base = {
    id: `eb:${account}:${t.entry_reference}`,
    // Money out counts on the day the payment started (a card purchase, not its booking); money in on the day it
    // arrived (a salary sent on Friday counts on Monday), as the bank statements date it.
    date: (out ? (t.transaction_date ?? t.booking_date ?? t.value_date) : (t.value_date ?? t.booking_date ?? t.transaction_date)) ?? "",
    account,
    owner,
    amount,
    amount_orig: amount,
    currency: "EUR",
    iban: (out ? t.creditor_account?.iban : t.debtor_account?.iban) ?? "",
    ...(t.status === "PDNG" ? { pending: true as const } : {}),
  };
  if (account === "op" || account.startsWith("op_"))
    return row({
      ...base,
      kind: KINDS.op[code] ?? code,
      counterparty: name,
      details: info.join(" | "),
    });
  if (account.startsWith("nordea_")) {
    const kind = KINDS.nordea[code] ?? (code === "Itsepalvelu" ? base.iban : code); // self-service payments: the statement shows the payee's IBAN
    return row({
      ...base,
      kind,
      counterparty: name,
      details: info.join(" | "),
    });
  }
  // Revolut: card payments name the shop as creditor; top-ups and pocket moves only in the remittance lines.
  const kind = KINDS.revolut[code] ?? code;
  let counterparty = name || info.at(-1) || code;
  if (code === "CARD_REFUND") counterparty = (info[0] ?? name).replace(/^Refund from /i, "");
  if (account === accountFor("revolut", LEGACY_SECONDARY_ID)) {
    const details = code === "CARD_PAYMENT" ? `To: ${counterparty} | Card` : info.length ? `Reference: ${info[0]}` : "";
    return row({ ...base, kind: "", counterparty, details });
  }
  return row({ ...base, kind, counterparty });
}

/** One Monobank statement item; amounts are in kopiyky of the UAH account. `uahPerEur` converts to EUR. */
export function fromMonobank(account: string, owner: string, item: MonoItem, uahPerEur: number): FeedRow {
  const amount_orig = item.amount / 100;
  const date = new Date((item.time + 2 * 3600) * 1000).toISOString().slice(0, 10); // Kyiv time, close enough for a day
  return row({
    id: `mono:${account}:${item.id}`,
    date,
    account,
    owner,
    amount: round2(amount_orig / uahPerEur),
    amount_orig,
    currency: "UAH",
    counterparty: clean(item.description),
    kind: `MCC ${item.mcc}`,
    time: (item.time + 2 * 3600) % 86400, // Kyiv is UTC+2 year-round, like the day above
    ...(item.hold ? { pending: true as const } : {}),
  });
}

// Trading 212's API says WITHDRAW for card purchases and gives no shop name; those rows land in the review list.
const T212: Record<string, [string, string]> = {
  INTEREST_ON_FREE_CASH: ["Interest on cash", "Interest on cash"],
  WITHDRAW: ["Card purchase", "Trading 212 card"],
  DEPOSIT: ["Adyen", "Adyen"],
  FEE: ["Fee", "Trading 212 fee"],
  REFUND: ["Card refund", "Trading 212 card refund"],
};

const helsinki = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Helsinki", dateStyle: "short", timeStyle: "short" });
const helsinkiClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Helsinki",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** The Finnish day a Trading 212 item happened. Its API has only the settlement time, and card payments made in the
 * evening settle in a batch around 04:00-06:00 the next morning, so those count on the day before. */
export function t212Day(item: Pick<T212Item, "type" | "dateTime">): string {
  const [day, time] = helsinki.format(new Date(item.dateTime)).split(" ") as [string, string];
  if (!(item.type === "WITHDRAW" || item.type === "REFUND") || time >= "08:00") return day;
  return new Date(Date.parse(`${day}T12:00:00Z`) - 864e5).toISOString().slice(0, 10);
}

export function fromT212(item: T212Item, account = "t212", owner = PRIMARY_ID): FeedRow {
  if (item.currency !== "EUR") throw new Error("Trading 212 transaction must have an EUR amount");
  const [kind, counterparty] = T212[item.type] ?? [item.type, item.type];
  const [hour, minute, second] = helsinkiClock.format(new Date(item.dateTime)).split(":").map(Number);
  return row({
    id: `${account}:${item.reference}`,
    date: t212Day(item),
    account,
    owner,
    amount: round2(item.amount),
    amount_orig: round2(item.amount),
    currency: item.currency,
    counterparty,
    kind,
    time: hour * 3600 + minute * 60 + second,
    details: kind === "Interest on cash" ? "Interest on cash" : "",
  });
}

export function fromBybitCard(entry: { reference: string; timestamp: number; amount: number }, account = "bybit", owner = PRIMARY_ID): FeedRow {
  const at = new Date(entry.timestamp * 1000);
  const [hour, minute, second] = helsinkiClock.format(at).split(":").map(Number);
  const amount = round2(entry.amount);
  return row({
    id: `${account}:funding:${entry.reference}`,
    date: helsinki.format(at).slice(0, 10),
    account,
    owner,
    amount,
    amount_orig: amount,
    currency: "EUR",
    counterparty: "Bybit Card",
    details: "",
    kind: amount < 0 ? "Card purchase" : "Card refund",
    time: hour * 3600 + minute * 60 + second,
  });
}
