import { validMemberId } from "../app/domain/Identity.ts";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { merchantKey } from "../core/merchant.ts";
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(v + "T00:00:00Z");
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
  });
const noControl = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}]+$/u);
export const importRow = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9._:-]{1,160}$/),
  date,
  account: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  owner: z.string().refine((id) => id === "joint" || validMemberId(id)),
  amount: z.number().finite(),
  counterparty: noControl,
  kind: z.string().max(80).optional(),
  amount_orig: z.number().finite().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  details: z.string().max(1000).optional(),
});
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
export function importSql(input: unknown) {
  const parsed = z.array(importRow).max(100000).parse(input);
  const seen = new Set<string>();
  const rows = parsed.map((item) => {
    const id = "import:" + item.id;
    if (seen.has(id)) throw new Error("Duplicate import ID");
    seen.add(id);
    const row = {
      ...item,
      id,
      amount_orig: item.amount_orig ?? item.amount,
      currency: item.currency ?? "EUR",
      kind: item.kind ?? "",
      details: item.details ?? "",
      party: "",
      iban: "",
      source: "statement-import",
      merchant: merchantKey({ account: item.account, kind: item.kind ?? "", counterparty: item.counterparty }),
    };
    return `(${q(id)},${q(row.account)},${q(row.date)},'statement-import',0,${q(JSON.stringify(row))})`;
  });
  const statements: string[] = [];
  for (let i = 0; i < rows.length; i += 50)
    statements.push(
      "INSERT INTO txns(id,account,date,source,pending,row) VALUES " +
        rows.slice(i, i + 50).join(",") +
        " ON CONFLICT(id) DO UPDATE SET account=CASE WHEN txns.account=excluded.account AND json_extract(txns.row,'$.owner')=json_extract(excluded.row,'$.owner') THEN excluded.account ELSE NULL END,date=excluded.date,row=excluded.row WHERE txns.source='statement-import';",
    );
  return statements.join("\n");
}
if (import.meta.main) {
  const path = Bun.argv[2];
  if (!path) throw new Error("Usage: bun worker/seed.ts path/to/transactions.json > private-import.sql");
  console.log(importSql(JSON.parse(await readFile(path, "utf8"))));
}
