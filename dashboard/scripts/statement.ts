import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { z } from "zod";
import { importRow, importSql } from "../worker/seed.ts";
import { maxStatementRows, readStatement, writePrivate } from "./portability-io.ts";

export type StatementRow = z.infer<typeof importRow>;

const fields = ["id", "date", "account", "owner", "amount", "counterparty", "kind", "amount_orig", "currency", "details"] as const;
type Field = (typeof fields)[number];
type DateFormat = "iso" | "dmy-dot" | "dmy-slash";
type Delimiter = "," | ";" | "\t";
type StatementOptions = {
  account?: string;
  owner?: string;
  namespace?: string;
  deriveIds?: boolean;
  delimiter?: Delimiter;
  decimalComma?: boolean;
  dateFormat?: DateFormat;
  columns?: Partial<Record<Field, string>>;
};

function digest(...values: string[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function validated(row: unknown, n: number): StatementRow {
  const result = importRow.safeParse(row);
  if (!result.success) {
    const invalid = [...new Set(result.error.issues.map((issue) => issue.path.join(".") || "row"))];
    throw new Error("Invalid statement row " + n + ": " + invalid.join(", "));
  }
  if (result.data.currency && result.data.currency !== "EUR" && result.data.amount_orig === undefined)
    throw new Error("Row " + n + " needs both EUR amount and original foreign-currency amount");
  if (result.data.currency === "EUR" && result.data.amount_orig !== undefined && result.data.amount_orig !== result.data.amount)
    throw new Error("Row " + n + " has inconsistent EUR amounts");
  if (!result.data.currency && result.data.amount_orig !== undefined && result.data.amount_orig !== result.data.amount)
    throw new Error("Row " + n + " needs an original currency");
  return result.data;
}

function validateCollection(rows: StatementRow[]) {
  if (!rows.length) throw new Error("No transactions found");
  if (rows.length > maxStatementRows) throw new Error("Too many transactions");
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) throw new Error("Duplicate statement ID. Use a unique external ID for each transaction");
    seen.add(row.id);
  }
  return rows;
}

// RFC 4180-style quoting, including quoted CR/LF and escaped double quotes.
// A malformed record is rejected before any SQL is generated.
export function parseCsv(input: string, delimiter: Delimiter = ","): string[][] {
  if (![",", ";", "\t"].includes(delimiter)) throw new Error("Unsupported delimiter");
  const source = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let state: "start" | "bare" | "quoted" | "closed" = "start";
  const cell = () => {
    row.push(field);
    field = "";
    state = "start";
  };
  const record = () => {
    cell();
    if (row.some((value) => value !== "")) rows.push(row);
    row = [];
    if (rows.length > maxStatementRows + 1) throw new Error("Too many CSV records");
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (state === "quoted") {
      if (ch === '"' && source[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') state = "closed";
      else field += ch;
      continue;
    }
    if (ch === delimiter) {
      cell();
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      record();
      continue;
    }
    if (ch === '"' && state === "start") {
      state = "quoted";
      continue;
    }
    if (ch === '"' || state === "closed") throw new Error("Malformed CSV record " + (rows.length + 1));
    field += ch;
    state = "bare";
  }
  if (state === "quoted") throw new Error("Unterminated CSV quote");
  if (state !== "start" || row.length || field.length) record();
  return rows;
}

function money(text: string, decimalComma: boolean, n: number, field: string) {
  const v = text.trim();
  const format = decimalComma ? /^[+-]?\d+(?:,\d{1,32})?$/ : /^[+-]?\d+(?:\.\d{1,32})?$/;
  if (!format.test(v)) throw new Error("Invalid " + field + " in statement row " + n);
  const parsed = Number(decimalComma ? v.replace(",", ".") : v);
  if (!Number.isFinite(parsed) || Math.abs(parsed) > 1e12) throw new Error("Amount outside allowed range in row " + n);
  return Object.is(parsed, -0) ? 0 : parsed;
}

function statementDate(raw: string, format: DateFormat) {
  const date = raw.trim();
  if (format === "iso") return date;
  const m = (format === "dmy-dot" ? /^(\d{2})\.(\d{2})\.(\d{4})$/ : /^(\d{2})\/(\d{2})\/(\d{4})$/).exec(date);
  if (!m) return "";
  return [m[3], m[2], m[1]].join("-");
}

function matchSelection(value: string, given: string | undefined, field: string, n: number) {
  if (value && given && value !== given) throw new Error("Conflicting " + field + " in statement row " + n);
  return value || given || "";
}

export function importCsv(input: string, options: StatementOptions = {}) {
  const [headers, ...records] = parseCsv(input, options.delimiter);
  if (!headers || headers.some((column) => !column.trim())) throw new Error("CSV needs a header");
  const names = headers.map((column) => column.trim());
  if (new Set(names).size !== names.length) throw new Error("Duplicate CSV column name");
  const columns = options.columns ?? {};
  for (const [target, source] of Object.entries(columns)) {
    if (!fields.includes(target as Field) || typeof source !== "string" || !names.includes(source))
      throw new Error("Invalid CSV column mapping: use known target fields and existing headings");
  }
  const indices = Object.fromEntries(fields.map((field) => [field, names.indexOf(columns[field] ?? field)])) as Record<Field, number>;
  const used = Object.values(indices).filter((index) => index >= 0);
  if (new Set(used).size !== used.length) throw new Error("One CSV column cannot map to two fields");
  const required = ["date", "amount", "counterparty"] as const;
  if (required.some((field) => indices[field] < 0)) throw new Error("CSV requires date, amount and counterparty columns");
  if (indices.id < 0 && !options.deriveIds) throw new Error("CSV needs stable transaction IDs (or explicit --derive-ids)");
  if ((indices.account < 0 && !options.account) || (indices.owner < 0 && !options.owner))
    throw new Error("CSV requires account and owner columns or explicit options");
  const rows = records.map((record, index) => {
    const n = index + 2;
    if (record.length !== names.length) throw new Error("CSV record " + n + " has the wrong number of columns");
    const get = (field: Field) => record[indices[field]] ?? "";
    const account = matchSelection(get("account").trim(), options.account, "account", n);
    const owner = matchSelection(get("owner").trim(), options.owner, "owner", n);
    const date = statementDate(get("date"), options.dateFormat ?? "iso");
    const amount = money(get("amount"), options.decimalComma ?? false, n, "EUR amount");
    const currency = get("currency").trim() || "EUR";
    const amountOrig = get("amount_orig").trim();
    const original = amountOrig ? money(amountOrig, options.decimalComma ?? false, n, "original amount") : undefined;
    const counterparty = get("counterparty");
    const kind = get("kind");
    const details = get("details");
    const externalId = get("id").trim();
    if (!externalId && !options.deriveIds) throw new Error("Missing transaction ID in row " + n);
    // Never derive from file position or the import date: repeated or reordered statements converge.
    // Identical no-ID transactions are ambiguous, so the duplicate-ID guard rejects them.
    const id = externalId
      ? options.namespace
        ? "csv:" + digest(options.namespace, account, owner, externalId)
        : externalId
      : "csv-derived:" +
        digest(
          options.namespace ?? "",
          account,
          owner,
          date,
          String(amount),
          currency,
          original === undefined ? "" : String(original),
          counterparty,
          kind,
          details,
        );
    return validated(
      {
        id,
        date,
        account,
        owner,
        amount,
        counterparty,
        ...(kind ? { kind } : {}),
        ...(details ? { details } : {}),
        currency,
        ...(original === undefined ? {} : { amount_orig: original }),
      },
      n,
    );
  });
  return validateCollection(rows);
}

// Support OFX 1.x SGML leaves without closing tags and OFX 2.x XML leaves.
// Containers themselves must be closed, one statement/account per import.
function blocks(text: string, tag: string): string[] {
  const re = new RegExp("<" + tag + "\\s*>([\\s\\S]*?)</" + tag + "\\s*>", "gi");
  return Array.from(text.matchAll(re), (m) => m[1]);
}
function leaf(text: string, tag: string): string | undefined {
  const re = new RegExp("<" + tag + "\\s*>([^<]*)", "gi");
  const matches = Array.from(text.matchAll(re), (m) => m[1].trim());
  if (matches.length > 1) throw new Error("Duplicate OFX field: " + tag);
  return matches[0] === undefined ? undefined : decodeEntities(matches[0]);
}
function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, entity: string) => {
    const standard: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (entity in standard) return standard[entity];
    const point = Number(entity.startsWith("#x") ? "0x" + entity.slice(2) : entity.slice(1));
    if (!Number.isInteger(point) || point < 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff))
      throw new Error("Invalid OFX character reference");
    return String.fromCodePoint(point);
  });
}
export function importOfx(input: string, options: Pick<StatementOptions, "account" | "owner">) {
  if (/<\s*!(DOCTYPE|ENTITY)\b/i.test(input)) throw new Error("OFX external entity declarations are not supported");
  if (!options.account || !options.owner) throw new Error("OFX requires an explicit ledger account and owner");
  const account = options.account;
  const owner = options.owner;
  const statements = [...blocks(input, "STMTRS"), ...blocks(input, "CCSTMTRS")];
  if (statements.length !== 1) throw new Error("OFX needs exactly one bank or credit-card statement");
  const statement = statements[0];
  if (leaf(statement, "CURDEF") !== "EUR")
    throw new Error("OFX import supports EUR statements. Supply exact EUR amounts through CSV for other currencies");
  const lists = blocks(statement, "BANKTRANLIST");
  if (lists.length !== 1) throw new Error("Missing or multiple OFX transaction lists");
  const transactions = blocks(lists[0], "STMTTRN");
  const openings = Array.from(lists[0].matchAll(/<STMTTRN\s*>/gi)).length;
  if (openings !== transactions.length || transactions.some((transaction) => /<STMTTRN\s*>/i.test(transaction)))
    throw new Error("Unclosed or nested OFX transaction");
  return validateCollection(
    transactions.map((transaction, index) => {
      const n = index + 1;
      const fitid = leaf(transaction, "FITID");
      if (!fitid) throw new Error("OFX transaction " + n + " has no FITID");
      const posted = leaf(transaction, "DTPOSTED") ?? "";
      const match = /^(\d{4})(\d{2})(\d{2})(?:\d{6}(?:\.\d+)?(?:\[[^\]\r\n]+\])?)?$/.exec(posted);
      if (!match) throw new Error("Invalid OFX posting date in row " + n);
      const name = leaf(transaction, "NAME");
      // An SGML memo can contain many lines; retain it as details, and use a normalized name when the bank omits NAME.
      const memo = leaf(transaction, "MEMO") ?? "";
      const counterparty = (name || memo).replace(/\s+/g, " ").trim();
      const ownId = /^finance-dashboard:([a-zA-Z0-9._:-]{1,160})$/.exec(fitid);
      return validated(
        {
          id: ownId ? ownId[1] : "ofx:" + digest(account, owner, fitid),
          date: [match[1], match[2], match[3]].join("-"),
          owner,
          account,
          amount: money(leaf(transaction, "TRNAMT") ?? "", false, n, "amount"),
          counterparty,
          kind: leaf(transaction, "TRNTYPE") ?? "",
          details: memo,
          currency: "EUR",
        },
        n,
      );
    }),
  );
}

export type LedgerEntry = { id: string; source: string; row: string };
export function statementRows(entries: LedgerEntry[]) {
  return validateCollection(
    entries.map((entry, i) => {
      let value: Record<string, unknown>;
      try {
        const parsed = JSON.parse(entry.row) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
        value = parsed as Record<string, unknown>;
      } catch {
        throw new Error("Malformed ledger row " + (i + 1));
      }
      const id = entry.source === "statement-import" && entry.id.startsWith("import:") ? entry.id.slice(7) : "export:" + digest(entry.id);
      const row = Object.fromEntries(
        fields.filter((field) => field !== "id" && value[field] !== undefined).map((field) => [field, value[field]]),
      );
      return validated({ ...row, id }, i + 1);
    }),
  );
}

// Number.toString uses scientific notation for small values; emit an equivalent decimal for the import parser.
function decimal(value: number) {
  const s = String(value);
  const [mantissa, exponent] = s.split("e");
  if (exponent === undefined) return s;
  const sign = mantissa.startsWith("-") ? "-" : "";
  const [whole, fraction = ""] = mantissa.replace(/^-/, "").split(".");
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  return (
    sign +
    (point <= 0
      ? "0." + "0".repeat(-point) + digits
      : point >= digits.length
        ? digits + "0".repeat(point - digits.length)
        : digits.slice(0, point) + "." + digits.slice(point))
  );
}
const quoteCsv = (value: string) => '"' + value.replaceAll('"', '""') + '"';
export function exportCsv(rows: StatementRow[], raw = false) {
  const header = fields.join(",");
  const encode = (field: Field, row: StatementRow) => {
    const value = row[field];
    if (typeof value === "number") return decimal(value);
    const text = value ?? "";
    // Prevent formula execution on opening an untrusted merchant name in a spreadsheet.
    return quoteCsv(!raw && /^[\s]*[=+\-@]/u.test(text) ? "'" + text : text);
  };
  return [header, ...rows.map((row) => fields.map((field) => encode(field, row)).join(","))].join("\r\n") + "\r\n";
}
const xml = (v: string) =>
  v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
export function exportOfx(rows: StatementRow[], closingBalance: number, closingDate: string) {
  if (!rows.length) throw new Error("No transactions to export");
  if (!Number.isFinite(closingBalance) || Math.abs(closingBalance) > 1e12) throw new Error("OFX requires the actual closing balance");
  if (!importRow.shape.date.safeParse(closingDate).success) throw new Error("OFX requires a closing balance date (YYYY-MM-DD)");
  if (new Set(rows.map((row) => row.account)).size !== 1 || new Set(rows.map((row) => row.owner)).size !== 1)
    throw new Error("OFX export requires one account and owner");
  if (rows.some((row) => row.currency && row.currency !== "EUR"))
    throw new Error("OFX export is EUR only; use CSV to preserve exact original amounts");
  if (
    rows.some((row) =>
      Array.from((row.details ?? "") + (row.kind ?? "")).some((ch) => ch.charCodeAt(0) < 32 && !["\t", "\r", "\n"].includes(ch)),
    )
  )
    throw new Error("OFX cannot represent control characters in a transaction");
  const chronological = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  if (closingDate < chronological[chronological.length - 1].date) throw new Error("Closing balance date precedes the last transaction");
  const dt = (d: string) => d.replaceAll("-", "");
  const output = chronological.map((row) =>
    [
      "<STMTTRN>",
      "<TRNTYPE>" + (row.amount < 0 ? "DEBIT" : "CREDIT") + "</TRNTYPE>",
      "<DTPOSTED>" + dt(row.date) + "</DTPOSTED>",
      "<TRNAMT>" + decimal(row.amount) + "</TRNAMT>",
      "<FITID>finance-dashboard:" + xml(row.id) + "</FITID>",
      "<NAME>" + xml(row.counterparty) + "</NAME>",
      ...(row.details ? ["<MEMO>" + xml(row.details) + "</MEMO>"] : []),
      "</STMTTRN>",
    ].join("\n"),
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?OFX OFXHEADER="200" VERSION="220" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>',
    "<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><DTSERVER>" +
      dt(new Date().toISOString().slice(0, 10)) +
      "</DTSERVER><LANGUAGE>ENG</LANGUAGE></SONRS></SIGNONMSGSRSV1>",
    "<BANKMSGSRSV1><STMTTRNRS><TRNUID>finance-dashboard</TRNUID>",
    "<STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><STMTRS><CURDEF>EUR</CURDEF>",
    "<BANKACCTFROM><BANKID>000000000</BANKID><ACCTID>" +
      digest(rows[0].account).slice(0, 20) +
      "</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>",
    "<BANKTRANLIST><DTSTART>" +
      dt(chronological[0].date) +
      "</DTSTART><DTEND>" +
      dt(chronological[chronological.length - 1].date) +
      "</DTEND>",
    ...output,
    "</BANKTRANLIST><LEDGERBAL><BALAMT>" +
      decimal(closingBalance) +
      "</BALAMT><DTASOF>" +
      dt(closingDate) +
      "</DTASOF></LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n",
  ].join("\n");
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      args: Bun.argv.slice(2),
      options: {
        input: { type: "string" },
        output: { type: "string" },
        format: { type: "string" },
        account: { type: "string" },
        owner: { type: "string" },
        namespace: { type: "string" },
        "derive-ids": { type: "boolean" },
        delimiter: { type: "string" },
        "decimal-comma": { type: "boolean" },
        "date-format": { type: "string" },
        columns: { type: "string" },
      },
    });
    if (!values.input || !["csv", "ofx"].includes(values.format ?? ""))
      throw new Error("Usage: bun scripts/statement.ts --format csv|ofx --input FILE [--output SQL]");
    const options: StatementOptions = {
      ...(values.account ? { account: values.account } : {}),
      ...(values.owner ? { owner: values.owner } : {}),
      ...(values.namespace ? { namespace: values.namespace } : {}),
      deriveIds: values["derive-ids"] ?? false,
      decimalComma: values["decimal-comma"] ?? false,
    };
    if (values.delimiter) {
      const delimiter = { comma: ",", semicolon: ";", tab: "\t" }[values.delimiter];
      if (!delimiter) throw new Error("Delimiter must be comma, semicolon or tab");
      options.delimiter = delimiter as Delimiter;
    }
    if (values["date-format"]) {
      if (!["iso", "dmy-dot", "dmy-slash"].includes(values["date-format"])) throw new Error("Invalid date format");
      options.dateFormat = values["date-format"] as DateFormat;
    }
    if (values.columns) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await Bun.file(values.columns).text());
      } catch {
        throw new Error("Could not read CSV column mapping");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid CSV column mapping");
      options.columns = parsed;
    }
    if (
      values.format === "ofx" &&
      (values.namespace || values["derive-ids"] || values.delimiter || values["decimal-comma"] || values["date-format"] || values.columns)
    )
      throw new Error("CSV-only options cannot be used with OFX");
    const input = await readStatement(values.input);
    const rows = values.format === "csv" ? importCsv(input, options) : importOfx(input, options);
    const sql = importSql(rows);
    console.log("Validated " + rows.length + " transactions; no database was contacted.");
    if (values.output) {
      await writePrivate(values.output, sql + "\n");
      console.log("Created SQL file; review and apply to your intended database separately.");
    } else console.log("Dry run: add --output to write SQL.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Statement processing failed");
    process.exitCode = 1;
  }
}
