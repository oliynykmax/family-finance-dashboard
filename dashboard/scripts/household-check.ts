// Run after setting members.local.toml. Exercise the exact roster used by the app and Worker.
import { MEMBER_IDS, OWNER_IDS, PRIMARY_ID, accountFor } from "../app/domain/Identity.ts";
import { Owner, type RawRow } from "../app/domain/contracts.ts";
import { Schema } from "effect";
import { buildModel } from "../core/model.ts";
import { importSql } from "../worker/seed.ts";
import { householdCategoryRows, householdTransfers } from "../app/components/charts/charts.ts";

const eq = (actual: unknown, expected: unknown) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`Unexpected value: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
};
const rejected = (call: () => unknown) => {
  try {
    call();
  } catch {
    return;
  }
  throw new Error("Invalid owner was accepted");
};
for (const id of OWNER_IDS) eq(Schema.decodeUnknownSync(Owner)(id), id);
rejected(() => Schema.decodeUnknownSync(Owner)("unknown_test_owner"));
const payments = MEMBER_IDS.map((owner, i) => ({
  id: `row-${i}`,
  owner,
  account: accountFor("revolut", owner),
  date: "2026-12-01",
  amount: -(i + 1),
  counterparty: `Example Shop ${i}`,
}));
const sql = importSql(payments);
for (const p of payments) if (!sql.includes(`"owner":"${p.owner}"`)) throw new Error("Owner lost on import");
rejected(() => importSql([{ ...payments[0], owner: "unknown_test_owner" }]));
const raw: RawRow[] = payments.map(({ id, owner, account, date, amount, counterparty }) => ({
  id,
  owner,
  account,
  date,
  amount,
  amount_orig: amount,
  currency: "EUR",
  counterparty,
  kind: "CARD PAYMENT",
  details: "",
  party: "",
  iban: "",
  merchant: "sample",
  source: "fixture",
}));
const rules = {
  merchants: { sample: { category: "Groceries" } },
  brands: {},
  overrides: [],
  offsets: [],
  rebook: [],
  places: { online: [], brand_city: {}, points: {} },
};
const model = buildModel(raw, rules, { today: "2026-12-02" });
eq(
  MEMBER_IDS.map((id) => model.txns.find((t) => t.owner === id)?.owner),
  MEMBER_IDS,
);
rejected(() => buildModel([{ ...raw[0], owner: "unknown_test_owner" }], rules));
const selection = {
  data: { model, checkedAt: null, feeds: [], logos: {} },
  member: "all",
  period: "all",
  theme: "dark" as const,
};
const byCategory = householdCategoryRows(selection);
eq(
  byCategory[0].parts.filter((p) => p.owner !== "joint").map((p) => p.value),
  MEMBER_IDS.map((_, i) => i + 1),
);
if (MEMBER_IDS.length > 2) {
  const last = MEMBER_IDS.at(-1)!;
  const modelWithTransfer = {
    ...model,
    txns: [
      ...model.txns,
      {
        ...model.txns[0],
        id: "transfer",
        flow: "transfer" as const,
        amount: -10,
        peer: last,
      },
    ],
  };
  eq(
    householdTransfers({
      ...selection,
      data: { ...selection.data, model: modelWithTransfer },
    }),
    [{ from: PRIMARY_ID, to: last, v: 10, n: 1 }],
  );
}
console.log(`Owner schema, imports, totals, transfers verified for ${MEMBER_IDS.length} members`);
