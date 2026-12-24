import { PRIMARY_ID, SECONDARY_ID, accountFor } from "../app/domain/Identity.ts";
// The JavaScript categorization must match the Python build on the statement history (build/parity.json,
// written by `uv run python -m pipeline.export`).
import { expect, test } from "bun:test";
import type { RawRow, Rules } from "../app/domain/contracts.ts";
import { transferPairs } from "../app/pages/payments/payments.ts";
import { merchantKey } from "./merchant.ts";
import { buildModel } from "./model.ts";

test("categorizes synthetic refunds, rebooking and ranged overrides", () => {
  const row = (seq: number, merchant: string, amount: number): RawRow => ({
    id: `t${String(seq).padStart(4, "0")}`,
    seq,
    date: `2026-03-0${seq}`,
    account: "op",
    owner: PRIMARY_ID,
    amount,
    amount_orig: amount,
    currency: "EUR",
    counterparty: merchant,
    kind: "CARD PAYMENT",
    details: "",
    party: "",
    iban: "",
    merchant,
    source: "fixture",
  });
  const history = [
    row(1, "shop", -35),
    row(2, "shop", 35),
    row(3, "shop", 10),
    { ...row(5, "housing", -500), date: "2026-03-04" },
    row(4, "housing", -500),
    row(6, "transit", -20),
    row(7, "transit", -30),
  ];
  const rules: Omit<Rules, "logos"> = {
    merchants: {
      shop: { category: "Shopping & household" },
      housing: { category: "Rent & housing" },
      transit: { category: "Transport" },
    },
    brands: { shop: { brand: "Example Shop", domain: "shop.example" } },
    offsets: [{ note: "Full refund", rows: [{ id: "t0001" }, { id: "t0002" }] }],
    rebook: [{ note: "Rent for prior months", row: { merchant: "housing" }, months: ["2026-01", "2026-02"] }],
    overrides: [
      {
        note: "Regional pass",
        match: { merchant: ["transit", "other transit"] },
        min: 20,
        max: 30,
        set: { category: "Travel & hotels" },
      },
    ],
    places: { online: ["Example Shop", "housing", "transit"], brand_city: {}, points: {} },
  };
  const model = buildModel(history, rules);
  expect(model.problems).toEqual([]);
  expect(model.txns.find((t) => t.id === "t0001")?.flow).toBe("offset");
  expect(model.txns.find((t) => t.id === "t0003")?.flow).toBe("expense");
  expect(
    model.txns
      .filter((t) => t.merchant === "housing")
      .map((t) => t.date.slice(0, 7))
      .sort(),
  ).toEqual(["2026-01", "2026-02"]);
  expect(model.txns.find((t) => t.id === "t0006")?.category).toBe("Travel & hotels");
});

test("a pending bank payment without a shop name is a Pending payment in Other spending, not a cash withdrawals", () => {
  const blank = (id: string, pending: boolean): RawRow => ({
    id,
    seq: 0,
    date: "2026-12-04",
    account: accountFor("nordea", SECONDARY_ID),
    owner: SECONDARY_ID,
    amount: -3.1,
    amount_orig: -3.1,
    currency: "EUR",
    counterparty: "",
    kind: "",
    details: "",
    party: "",
    iban: "",
    merchant: "",
    source: "api",
    ...(pending ? { pending: true as const } : {}),
  });
  const rules: Omit<Rules, "logos"> = {
    merchants: { "(blank)": { category: "Cash withdrawal", confidence: "high" } },
    brands: {},
    offsets: [],
    rebook: [],
    overrides: [],
    places: { online: [], brand_city: {}, points: {} },
  };
  const model = buildModel([blank("p", true), blank("b", false)], rules);
  expect(Object.fromEntries(model.txns.map((t) => [t.id, [t.category, t.confidence]]))).toEqual({
    p: ["Other spending", "unknown"],
    b: ["Cash withdrawal", "high"],
  });
  expect(model.txns.find((t) => t.id === "p")).toMatchObject({ flow: "expense", brand: "Pending payment" });
});

const transferRules: Omit<Rules, "logos"> = {
  transferAliases: { "mono*user b": SECONDARY_ID },
  merchants: {},
  brands: {},
  offsets: [],
  rebook: [],
  overrides: [],
  places: { online: [], brand_city: {}, points: {} },
};

function transferRow(id: string, account: string, counterparty: string, amount: number, extra: Partial<RawRow> = {}): RawRow {
  const kind = account.startsWith("monobank") ? "MCC 4829" : "";
  return {
    id,
    date: "2026-12-07",
    account,
    owner: SECONDARY_ID,
    amount,
    amount_orig: amount,
    currency: "EUR",
    counterparty,
    kind,
    details: "",
    party: "",
    iban: "",
    merchant: merchantKey({ account, counterparty, kind }),
    source: "api",
    ...extra,
  };
}

test("hides zero-value bank authorizations without removing pending or imported payments", () => {
  const account = accountFor("revolut", SECONDARY_ID);
  const authorization = transferRow("auth", account, "Card check", -0, { pending: true });
  const bookedZero = transferRow("booked-zero", account, "Booked check", 0);
  const pending = transferRow("pending", account, "Pending shop", -1.50, { pending: true });
  const nonzeroOriginal = transferRow("rounded", account, "Small purchase", 0, { amount_orig: -1, currency: "UAH" });
  const importedZero = transferRow("imported", account, "Imported correction", 0, { source: "fixture", date: "2026-12-06" });
  const deletedZero = transferRow("deleted-zero", account, "Deleted authorization", 0);
  const raw = [authorization, bookedZero, pending, nonzeroOriginal, importedZero, deletedZero];
  const model = buildModel(raw, transferRules, { deleted: [{ id: deletedZero.id, email: "fixture@example.test", at: "2026-12-07" }] });
  expect(model.txns.map((t) => t.id).sort()).toEqual(["imported", "pending", "rounded"]);
  expect(model.txns.find((t) => t.id === pending.id)?.pending).toBe(true);
  expect(model.deleted.map((t) => t.id)).toEqual([deletedZero.id]);
  expect(raw).toHaveLength(6);
  expect(buildModel([transferRow(authorization.id, account, authorization.counterparty, -12)], transferRules).txns.map((t) => t.id)).toEqual([authorization.id]);
});

test("matches a Revolut debit to its Monobank credit across conversion without counting income", () => {
  const out = transferRow("debit", accountFor("revolut", SECONDARY_ID), "Mono*User B", -29.58);
  const incoming = transferRow("credit", accountFor("monobank", SECONDARY_ID), "Від: MONOBANK", 28.6, {
    currency: "UAH",
    amount_orig: 1400,
  });
  const model = buildModel([out, incoming], transferRules);
  const byId = new Map(model.txns.map((t) => [t.id, t]));
  expect(byId.get("credit")).toMatchObject({ amount: 28.6, flow: "transfer", category: "Transfer", peer: "self" });
  expect(transferPairs(model.txns).get("debit")).toEqual({ out: byId.get("debit")!, in: byId.get("credit")! });
  expect(model.txns.filter((t) => t.flow === "income")).toEqual([]);
});

test("preserves Monobank income if the credit is ambiguous or the Revolut debit is not to the same owner", () => {
  const credit = transferRow("credit", accountFor("monobank", SECONDARY_ID), "Від: MONOBANK", 28.6, { currency: "UAH" });
  const debit = transferRow("debit", accountFor("revolut", SECONDARY_ID), "Mono*User B", -29.58);
  const sets: RawRow[][] = [
    [credit],
    [credit, debit, { ...debit, id: "another-debit" }],
    [credit, debit, { ...credit, id: "another-credit" }],
    [credit, { ...debit, amount: -35 }],
    [credit, { ...debit, date: "2026-12-03" }],
    [credit, { ...debit, account: accountFor("revolut", PRIMARY_ID), owner: PRIMARY_ID }],
  ];
  for (const rows of sets) {
    const m = buildModel(rows, transferRules);
    expect(m.txns.find((t) => t.id === "credit")?.flow).toBe("income");
    expect(transferPairs(m.txns).has("credit")).toBe(false);
  }
});

test("does not use a deleted debit as evidence for reclassifying a credit", () => {
  const debit = transferRow("debit", accountFor("revolut", SECONDARY_ID), "Mono*User B", -29.58);
  const credit = transferRow("credit", accountFor("monobank", SECONDARY_ID), "Від: MONOBANK", 28.6, { currency: "UAH" });
  const m = buildModel([debit, credit], transferRules, { deleted: [{ id: debit.id, at: "2026-12-07", email: "fixture@example.test" }] });
  expect(m.txns[0]).toMatchObject({ id: "credit", flow: "income" });
});

test("operator-local rules classify transfers and historical event income without hardcoded identities", () => {
  const debit = transferRow("custom-debit", "op", "Example Transfer", -25, { owner: PRIMARY_ID });
  const credit = transferRow("event-income", "op", "Example Payer", 50, { owner: PRIMARY_ID });
  const model = buildModel([debit, credit], {
    ...transferRules,
    transferPatterns: [{ pattern: "^example transfer$", peer: SECONDARY_ID }],
    incomeEvents: [{ date: credit.date, accounts: ["op"], category: "Wedding gifts" }],
  });
  expect(model.txns.find((t) => t.id === debit.id)).toMatchObject({ flow: "transfer", peer: SECONDARY_ID });
  expect(model.txns.find((t) => t.id === credit.id)).toMatchObject({ flow: "income", category: "Wedding gifts" });
});
