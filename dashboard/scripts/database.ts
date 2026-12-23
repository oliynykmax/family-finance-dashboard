import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile, mkdir, chmod, stat, copyFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { z } from "zod";
import { exportCsv, exportOfx, statementRows, type LedgerEntry } from "./statement.ts";
import { fileDigest, maxStatementRows, privateOutputPath, writePrivate } from "./portability-io.ts";

const accountId = z
  .string()
  .regex(/^[a-f0-9]{32}$/)
  .refine((id) => !/^0+$/.test(id));
const databaseId = z
  .string()
  .regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  .refine((id) => !/^0+(?:-0+)+$/.test(id));
const targetSchema = z.object({ accountId, databaseId });
export type Target = z.infer<typeof targetSchema>;
const schemaEntry = z.object({ type: z.string(), name: z.string() });
const countEntry = z.object({ name: z.string(), rows: z.number().int().nonnegative() });
const snapshotSchema = z.object({ schema: z.array(schemaEntry), tables: z.array(countEntry) });
export type Snapshot = z.infer<typeof snapshotSchema>;
const manifestSchema = z.strictObject({
  version: z.literal(1),
  createdAt: z.string().datetime(),
  source: targetSchema,
  dump: z.literal("database.sql"),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
  snapshot: snapshotSchema,
});
type Manifest = z.infer<typeof manifestSchema>;
const required = ["txns", "edits", "plans", "household_members", "household_settings", "merchant_logos"];

export function guardTarget(
  config: unknown,
  envAccount: string | undefined,
  args: { accountId?: string; databaseId?: string },
  source?: Target,
): Target {
  const configured = targetSchema.safeParse(config);
  const selected = targetSchema.safeParse(args);
  if (!configured.success || !selected.success)
    throw new Error("Set valid accountId/databaseId in instance.local.json and pass --account and --database explicitly");
  if (
    envAccount !== configured.data.accountId ||
    selected.data.accountId !== configured.data.accountId ||
    selected.data.databaseId !== configured.data.databaseId
  )
    throw new Error("Account and database must match instance.local.json and CLOUDFLARE_ACCOUNT_ID");
  if (source && source.databaseId === selected.data.databaseId)
    throw new Error("Refusing to restore to the source database. Configure a different, empty database");
  return selected.data;
}

const schemaQuery =
  "SELECT type,name FROM sqlite_schema WHERE type IN ('table','index','trigger','view') AND substr(name,1,7) <> 'sqlite_' AND substr(name,1,4) <> '_cf_' ORDER BY type,name";
const quoteIdent = (v: string) => '"' + v.replaceAll('"', '""') + '"';
const quote = (v: string) => "'" + v.replaceAll("'", "''") + "'";
function canonicalSnapshot(value: Snapshot): string {
  return JSON.stringify({
    schema: [...value.schema].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name)),
    tables: [...value.tables].sort((a, b) => a.name.localeCompare(b.name)),
  });
}
export function compareSnapshot(expected: Snapshot, observed: Snapshot) {
  if (canonicalSnapshot(expected) !== canonicalSnapshot(observed))
    throw new Error("Restored database differs from backup schema or table counts. Keep it detached and inspect before using");
}
export function assertEmpty(schema: Snapshot["schema"]) {
  if (schema.length) throw new Error("Refusing to restore to a non-empty D1 database. Use a new unattached database");
}

// The generated Wrangler config names only the requested database. Local rehearsals use a wholly
// separate temp directory and fake database UUID, never an existing project or credentials.
export function withD1<T>(target: Target | undefined, use: (runner: D1Runner) => T): T {
  const executable = Bun.which("wrangler");
  if (!executable) throw new Error("Install Wrangler on PATH to use D1 backup and restore");
  const root = mkdtempSync(join(tmpdir(), "finance-d1-"));
  const home = join(root, "home");
  try {
    mkdirSync(home, { mode: 0o700 });
    const config = join(root, "wrangler.json");
    const db = target?.databaseId ?? "11111111-1111-4111-8111-111111111111";
    writeFileSync(
      config,
      JSON.stringify({
        name: "finance-portability",
        compatibility_date: "2026-01-01",
        ...(target ? { account_id: target.accountId } : {}),
        d1_databases: [{ binding: "DB", database_name: "finance-portability", database_id: db }],
      }),
      { mode: 0o600 },
    );
    const env: Record<string, string | undefined> = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_TELEMETRY_DISABLE: "1" };
    if (!target) {
      // Eliminate Cloudflare auth and config discovery for an offline local replay.
      for (const key of Object.keys(env)) if (/^(CLOUDFLARE_|CF_|WRANGLER_)/i.test(key)) delete env[key];
      Object.assign(env, {
        HOME: home,
        XDG_CONFIG_HOME: home,
        XDG_CACHE_HOME: home,
        XDG_DATA_HOME: home,
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_TELEMETRY_DISABLE: "1",
        CI: "true",
      });
    }
    const invoke = (command: "execute" | "export", args: string[]) => {
      // No shell, no inherited project config. Do not echo Wrangler errors: imported statements can be private.
      const result = Bun.spawnSync(
        [executable, "d1", command, "finance-portability", target ? "--remote" : "--local", "--config", config, ...args],
        {
          cwd: root,
          env,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      if (!result.success)
        throw new Error("Wrangler D1 " + command + " failed in " + (target ? "remote" : "local") + " mode (exit " + result.exitCode + ")");
      return new TextDecoder().decode(result.stdout);
    };
    const response = z.array(z.object({ success: z.literal(true), results: z.array(z.unknown()).optional() }));
    const decode = (raw: string) => {
      try {
        return response.parse(JSON.parse(raw));
      } catch {
        throw new Error("Unexpected D1 result; no data was accepted as verified");
      }
    };
    const run: D1Runner = {
      query: (sql) => decode(invoke("execute", ["--command", sql, "--json"])).flatMap((r) => r.results ?? []),
      import: (file) => {
        decode(invoke("execute", ["--file", resolve(file), "--yes", "--json"]));
      },
      export: (file) => {
        invoke("export", ["--output", resolve(file), "--skip-confirmation"]);
      },
    };
    return use(run);
  } finally {
    // Only this function's newly created private scratch directory is removed.
    rmSync(root, { recursive: true, force: true });
  }
}
type D1Runner = {
  query(sql: string): unknown[];
  import(file: string): void;
  export(file: string): void;
};

function schema(runner: D1Runner) {
  return z.array(schemaEntry).parse(runner.query(schemaQuery));
}

export function inventory(runner: D1Runner): Snapshot {
  const entries = schema(runner);
  const tableNames = entries.filter((entry) => entry.type === "table").map((entry) => entry.name);
  if (required.some((name) => !tableNames.includes(name)))
    throw new Error("Backup does not contain the expected Finance Dashboard ledger tables");
  const tables = z
    .array(countEntry)
    .parse(
      runner.query(
        tableNames.map((name) => "SELECT " + quote(name) + " AS name, COUNT(*) AS rows FROM " + quoteIdent(name)).join("; "),
      ),
    );
  return { schema: entries, tables };
}

export function activeEntries(runner: D1Runner, account?: string) {
  const rows: LedgerEntry[] = [];
  let cursor: string | undefined;
  const entry = z.object({ id: z.string(), source: z.string(), row: z.string() });
  for (;;) {
    const conditions = [
      "t.pending=0",
      "NOT EXISTS (SELECT 1 FROM deleted WHERE deleted.id=t.id)",
      ...(account === undefined ? [] : ["t.account=" + quote(account)]),
      ...(cursor === undefined ? [] : ["t.id>" + quote(cursor)]),
    ];
    const page = z
      .array(entry)
      .parse(runner.query("SELECT t.id,t.source,t.row FROM txns t WHERE " + conditions.join(" AND ") + " ORDER BY t.id LIMIT 200"));
    rows.push(...page);
    if (rows.length > maxStatementRows) throw new Error("CSV/OFX export is limited to 100,000 transactions; filter by account");
    if (page.length < 200) return rows;
    cursor = page[page.length - 1].id;
  }
}

export async function readBackup(input: string) {
  const root = resolve(input);
  let manifest: Manifest;
  try {
    manifest = manifestSchema.parse(JSON.parse(await readFile(join(root, "manifest.json"), "utf8")));
  } catch {
    throw new Error("Backup is missing a valid Finance Dashboard manifest");
  }
  const dump = join(root, manifest.dump);
  if (!(await stat(dump)).isFile()) throw new Error("Backup SQL file is missing");
  const expected = await fileDigest(dump);
  if (expected.sha256 !== manifest.sha256 || expected.bytes !== manifest.bytes)
    throw new Error("Backup checksum or size differs; refusing to replay");
  return { dump, manifest };
}

export function rehearse(dump: string): Snapshot {
  return withD1(undefined, (runner) => {
    runner.import(dump);
    return inventory(runner);
  });
}

function printSnapshot(snapshot: Snapshot) {
  console.log("Verified " + snapshot.tables.length + " tables and " + snapshot.schema.length + " schema objects.");
}

async function configuredTarget(args: { account?: string; database?: string }, source?: Target) {
  let config: unknown;
  try {
    config = JSON.parse(await readFile(new URL("../instance.local.json", import.meta.url), "utf8"));
  } catch {
    throw new Error("Run bun run setup and configure instance.local.json first");
  }
  return guardTarget(
    config,
    process.env.CLOUDFLARE_ACCOUNT_ID,
    { ...(args.account ? { accountId: args.account } : {}), ...(args.database ? { databaseId: args.database } : {}) },
    source,
  );
}

async function main() {
  process.umask(0o077);
  const action = Bun.argv[2];
  const { values } = parseArgs({
    args: Bun.argv.slice(3),
    options: {
      account: { type: "string" },
      database: { type: "string" },
      input: { type: "string" },
      output: { type: "string" },
      execute: { type: "boolean" },
      format: { type: "string" },
      "ledger-account": { type: "string" },
      "raw-csv": { type: "boolean" },
      "closing-balance": { type: "string" },
      "closing-date": { type: "string" },
    },
  });
  if (!["backup", "rehearse", "restore", "export"].includes(action ?? ""))
    throw new Error("Usage: bun scripts/database.ts backup|rehearse|restore|export [options]");
  const remote = action === "backup" || action === "restore";
  if (!remote && (values.account || values.database || values.execute))
    throw new Error("Remote target options are only for backup/restore");
  if (
    action !== "export" &&
    (values.format || values["ledger-account"] || values["raw-csv"] || values["closing-balance"] || values["closing-date"])
  )
    throw new Error("Export-only options cannot be used on this command");
  if (action === "backup") {
    if (!values.output || values.input) throw new Error("Backup requires --output NEW_DIRECTORY");
    const target = await configuredTarget(values);
    const output = await privateOutputPath(values.output);
    if (!values.execute) {
      console.log("Dry run: configured account/database matched. Add --execute to create a private SQL backup and rehearse it locally.");
      return;
    }
    await mkdir(output, { mode: 0o700 }); // exclusive; does not replace an earlier backup
    const dump = join(output, "database.sql");
    withD1(target, (runner) => runner.export(dump));
    await chmod(dump, 0o600);
    const hash = await fileDigest(dump);
    const snapshot = rehearse(dump);
    const manifest: Manifest = { version: 1, createdAt: new Date().toISOString(), source: target, dump: "database.sql", ...hash, snapshot };
    await writePrivate(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    printSnapshot(snapshot);
    console.log("Backup created and replayed into isolated local D1; keep its contents private.");
    return;
  }
  if (!values.input) throw new Error("Provide --input BACKUP_DIRECTORY");
  if (action !== "export" && values.output) throw new Error("--output is only needed for backup or statement export");
  const { dump, manifest } = await readBackup(values.input);
  if (action === "rehearse") {
    const observed = rehearse(dump);
    compareSnapshot(manifest.snapshot, observed);
    printSnapshot(observed);
    console.log("Checksum, schema and table counts match the backup; local replay only.");
    return;
  }
  if (action === "restore") {
    const target = await configuredTarget(values, manifest.source);
    if (!values.execute) {
      console.log(
        "Dry run: backup checksum and distinct configured target validated. Add --execute to rehearse locally and import into the verified empty target.",
      );
      return;
    }
    const frozen = mkdtempSync(join(tmpdir(), "finance-restore-"));
    try {
      // Replay the same private, checked bytes locally and remotely, even if an input file is edited mid-run.
      const stableDump = join(frozen, "database.sql");
      await copyFile(dump, stableDump);
      await chmod(stableDump, 0o600);
      const hash = await fileDigest(stableDump);
      if (hash.sha256 !== manifest.sha256 || hash.bytes !== manifest.bytes) throw new Error("Backup changed during verification");
      compareSnapshot(manifest.snapshot, rehearse(stableDump));
      const observed = withD1(target, (runner) => {
        assertEmpty(schema(runner));
        runner.import(stableDump);
        return inventory(runner);
      });
      compareSnapshot(manifest.snapshot, observed);
      printSnapshot(observed);
      console.log(
        "Restored to the distinct empty target; existing source untouched. Verify dashboard access before switching any binding.",
      );
    } finally {
      rmSync(frozen, { recursive: true, force: true });
    }
    return;
  }
  if (!values.output || !["csv", "ofx"].includes(values.format ?? ""))
    throw new Error("Export requires --format csv|ofx and --output FILE");
  if (values["ledger-account"] && !/^[a-zA-Z0-9_-]{1,80}$/.test(values["ledger-account"])) throw new Error("Invalid ledger account");
  if (values.format === "csv" && (values["closing-balance"] || values["closing-date"]))
    throw new Error("Closing balance options are only for OFX");
  if (values.format === "ofx" && (!values["ledger-account"] || values["raw-csv"] || !values["closing-balance"] || !values["closing-date"]))
    throw new Error("OFX export needs --ledger-account, --closing-balance and --closing-date");
  if (values["closing-balance"] && !/^[+-]?\d+(?:\.\d+)?$/.test(values["closing-balance"])) throw new Error("Invalid closing balance");
  const rows = withD1(undefined, (runner) => {
    runner.import(dump);
    compareSnapshot(manifest.snapshot, inventory(runner));
    return statementRows(activeEntries(runner, values["ledger-account"]));
  });
  const contents =
    values.format === "csv"
      ? exportCsv(rows, values["raw-csv"] ?? false)
      : exportOfx(rows, Number(values["closing-balance"]), values["closing-date"]!);
  await writePrivate(values.output, contents);
  console.log("Exported " + rows.length + " booked, non-deleted transactions from verified backup.");
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Database operation failed");
    process.exitCode = 1;
  });
}
