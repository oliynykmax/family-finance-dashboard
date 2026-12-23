import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { importSql } from "../worker/seed.ts";
import { importCsv, parseCsv, importOfx, exportCsv, exportOfx, statementRows } from "./statement.ts";
import { guardTarget, assertEmpty, compareSnapshot, readBackup } from "./database.ts";
import { fileDigest, writePrivate } from "./portability-io.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const selection = { account: "synthetic-card", owner: "alex" };
const csv = 'id,date,amount,counterparty,details\r\nid1,2026-12-01,-12.30,"Shop, ""test""","Line 1\r\nLine 2"\r\n';
const sgml = [
  "OFXHEADER:100",
  "DATA:OFXSGML",
  "",
  "<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>",
  "<CURDEF>EUR",
  "<BANKTRANLIST><STMTTRN>",
  "<TRNTYPE>DEBIT",
  "<DTPOSTED>20261201120000.000[2:EET]",
  "<TRNAMT>-12.30",
  "<FITID>stable/id1",
  "<NAME>Shop &amp; Co",
  "<MEMO>Note",
  "</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>",
].join("\n");

test("CSV handles escaping, quoted CRLF, UTF-8 BOM and strict signed amounts", () => {
  const [row] = importCsv("\uFEFF" + csv, selection);
  expect(row).toMatchObject({
    id: "id1",
    ...selection,
    date: "2026-12-01",
    amount: -12.3,
    counterparty: 'Shop, "test"',
    details: "Line 1\r\nLine 2",
  });
  expect(() => parseCsv('a,b\r\n"x,y')).toThrow();
  expect(() => parseCsv('a,b\n"x"x,y')).toThrow();
  expect(() => importCsv(csv.replace("-12.30", "12,30"), selection)).toThrow();
  expect(() => importCsv(csv.replace("2026-12-01", "2026-02-31"), selection)).toThrow();
});

test("mapped European CSV and explicit original amounts", () => {
  const imported = importCsv("Reference;Date;EUR total;Original;Currency;Merchant\nX;01.12.2026;-12,3;-52,5;PLN;Fixture\n", {
    ...selection,
    namespace: "bank",
    delimiter: ";",
    decimalComma: true,
    dateFormat: "dmy-dot",
    columns: {
      id: "Reference",
      date: "Date",
      amount: "EUR total",
      amount_orig: "Original",
      currency: "Currency",
      counterparty: "Merchant",
    },
  });
  expect(imported[0]).toMatchObject({ amount: -12.3, amount_orig: -52.5, currency: "PLN", date: "2026-12-01" });
  expect(() => importCsv("id,date,amount,currency,counterparty\nx,2026-12-01,-10,USD,Fixture\n", selection)).toThrow();
});

test("derive IDs only with explicit opt-in; duplicate transactions are rejected instead of silently dropped", () => {
  const a = "date,amount,counterparty\n2026-12-01,-10.0,Fixture\n";
  const b = a.replace("-10.0", "-10.00");
  expect(() => importCsv(a, selection)).toThrow();
  const opts = { ...selection, deriveIds: true };
  expect(importCsv(a, opts)[0].id).toBe(importCsv(b, opts)[0].id);
  expect(() => importCsv(a + "2026-12-01,-10.00,Fixture\n", opts)).toThrow();
  expect(importCsv(csv, { ...selection, namespace: "bank" })[0].id).not.toBe(importCsv(csv, { ...selection, namespace: "other" })[0].id);
});

test("OFX 1 SGML statement, XML export and per-account namespace", () => {
  const [row] = importOfx(sgml, selection);
  expect(row).toMatchObject({ ...selection, date: "2026-12-01", amount: -12.3, counterparty: "Shop & Co", details: "Note" });
  expect(importOfx(sgml, { ...selection, account: "different-card" })[0].id).not.toBe(row.id);
  expect(() => importOfx(sgml.replace("EUR", "USD"), selection)).toThrow();
  expect(() => importOfx(sgml.replace("</STMTTRN>", ""), selection)).toThrow();
  expect(() => importOfx(sgml.replace("<OFX>", "<!DOCTYPE OFX><OFX>"), selection)).toThrow();
  expect(() => importOfx(sgml.replace("<FITID>stable/id1", ""), selection)).toThrow();
  const ofx = exportOfx([row], 100, "2026-12-01");
  expect(ofx).toContain("<BALAMT>100</BALAMT>");
  expect(importOfx(ofx, selection)[0]).toEqual(row);
  expect(() => exportOfx([row, { ...row, account: "other" }], 100, "2026-12-01")).toThrow();
  expect(() => exportOfx([row], 100, "2026-11-30")).toThrow();
});

test("canonical CSV export preserves IDs, amount and details; spreadsheet export defuses formulas", () => {
  const row = importCsv(csv, selection)[0];
  const entries = statementRows([{ id: "import:" + row.id, source: "statement-import", row: JSON.stringify(row) }]);
  const [restored] = importCsv(exportCsv(entries, true));
  expect(restored).toEqual(row);
  const dangerous = { ...row, counterparty: '=HYPERLINK("fixture")' };
  expect(exportCsv([dangerous])).toContain("'=HYPERLINK");
  expect(importCsv(exportCsv([dangerous], true))[0].counterparty).toBe(dangerous.counterparty);
});

test("repeated imports converge while account/owner collisions cannot overwrite an earlier statement", async () => {
  const rows = importCsv(csv, selection);
  const db = new Database(":memory:");
  try {
    db.exec(await Bun.file(new URL("../migrations/0001_init.sql", import.meta.url)).text());
    db.exec(importSql(rows));
    db.exec(importSql(rows));
    expect(db.query("SELECT count(*) n FROM txns").get()).toEqual({ n: 1 });
    expect(() => db.exec(importSql([{ ...rows[0], account: "other" }]))).toThrow();
    expect(() => db.exec(importSql([{ ...rows[0], owner: "blair" }]))).toThrow();
    expect(db.query("SELECT account FROM txns").get()).toEqual({ account: selection.account });
  } finally {
    db.close();
  }
});

const accountId = "1".repeat(32);
const databaseId = "11111111-1111-4111-8111-111111111111";
const target = { accountId, databaseId };
test("restore target explicit matching account, database, and different source are required", () => {
  expect(guardTarget(target, accountId, target)).toEqual(target);
  expect(() => guardTarget(target, "2".repeat(32), target)).toThrow();
  expect(() => guardTarget(target, accountId, { accountId })).toThrow();
  expect(() => guardTarget(target, accountId, { ...target, databaseId: "22222222-2222-4222-8222-222222222222" })).toThrow();
  expect(() => guardTarget(target, accountId, target, target)).toThrow();
  expect(() => assertEmpty([{ type: "table", name: "txns" }])).toThrow();
  expect(() => compareSnapshot({ schema: [], tables: [] }, { schema: [], tables: [{ name: "txns", rows: 1 }] })).toThrow();
});
test("backup integrity rejects altered SQL and private writes refuse to replace an existing artifact", async () => {
  const folder = await mkdtemp(join(tmpdir(), "finance-ports-fixture-"));
  try {
    const dump = join(folder, "database.sql");
    await writePrivate(dump, "CREATE TABLE fixture (id TEXT);");
    const hash = await fileDigest(dump);
    const manifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      source: target,
      dump: "database.sql",
      ...hash,
      snapshot: { schema: [], tables: [] },
    };
    await writePrivate(join(folder, "manifest.json"), JSON.stringify(manifest));
    expect((await readBackup(folder)).manifest.sha256).toBe(hash.sha256);
    expect(
      await writePrivate(dump, "overwrite").then(
        () => false,
        () => true,
      ),
    ).toBe(true);
    await Bun.write(dump, "altered");
    expect(
      await readBackup(folder).then(
        () => false,
        () => true,
      ),
    ).toBe(true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
