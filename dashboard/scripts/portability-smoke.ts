import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importSql } from "../worker/seed.ts";
import { activeEntries, compareSnapshot, inventory, withD1 } from "./database.ts";
import { importCsv, importOfx, statementRows } from "./statement.ts";
import { fileDigest, writePrivate } from "./portability-io.ts";

// A real, disposable local D1 export -> restore -> CSV/OFX -> repeat import.
// No Cloudflare auth, account, network database or real ledger is involved.
const root = await mkdtemp(join(tmpdir(), "finance-portability-smoke-"));
function check(ok: boolean, error: string) {
  if (!ok) throw new Error(error);
}
try {
  const dir = new URL("../migrations/", import.meta.url);
  const migrations = await Promise.all(
    (await readdir(dir))
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => Bun.file(new URL(name, dir)).text()),
  );
  const roster = [
    "INSERT INTO household_settings (id,joint,initialized) VALUES (1,0,0);",
    "INSERT INTO household_members (id,label,position,updated_by,updated_at) VALUES ('alex','Alex',0,'fixture@example.test','2026-12-01');",
    "UPDATE household_settings SET initialized=1 WHERE id=1;",
  ].join("\n");
  const fixtures = [
    {
      id: "fixture-1",
      date: "2026-12-01",
      account: "test-card",
      owner: "alex",
      amount: -32.11,
      counterparty: 'Synthetic, "Shop"',
      currency: "EUR",
    },
    {
      id: "fixture-2",
      date: "2026-12-02",
      account: "test-card",
      owner: "alex",
      amount: 1200,
      counterparty: "Synthetic salary",
      currency: "EUR",
    },
    {
      id: "fixture-3",
      date: "2026-12-03",
      account: "test-card",
      owner: "alex",
      amount: -8,
      counterparty: "Deleted fixture",
      currency: "EUR",
    },
  ];
  const initial = join(root, "initial.sql");
  await writePrivate(
    initial,
    [
      ...migrations,
      roster,
      importSql(fixtures),
      importSql(fixtures),
      "INSERT INTO plans VALUES ('2026-12','Groceries',45000,'fixture@example.test','2026-12-01');",
      "INSERT INTO edits VALUES ('row:import:fixture-1','Groceries','fixture@example.test','2026-12-01');",
      "INSERT INTO deleted VALUES ('import:fixture-3','fixture@example.test','2026-12-01');",
      "INSERT INTO opening_cash VALUES ('EUR',500,500,'2026-12-01','2026-12-01');",
    ].join("\n"),
  );
  const dump = join(root, "database.sql");
  const first = withD1(undefined, (runner) => {
    runner.import(initial);
    runner.export(dump);
    return { snapshot: inventory(runner), rows: runner.query("SELECT id,account,source,row FROM txns ORDER BY id") };
  });
  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    source: { accountId: "1".repeat(32), databaseId: "11111111-1111-4111-8111-111111111111" },
    dump: "database.sql",
    ...(await fileDigest(dump)),
    snapshot: first.snapshot,
  };
  await writePrivate(join(root, "manifest.json"), JSON.stringify(manifest));
  const expected = withD1(undefined, (runner) => {
    runner.import(dump);
    compareSnapshot(first.snapshot, inventory(runner));
    check(
      JSON.stringify(runner.query("SELECT id,account,source,row FROM txns ORDER BY id")) === JSON.stringify(first.rows),
      "Restored raw ledger values differ",
    );
    check(JSON.stringify(runner.query("SELECT cents FROM plans")) === JSON.stringify([{ cents: 45000 }]), "Plan differs");
    check(JSON.stringify(runner.query("SELECT id FROM household_members")) === JSON.stringify([{ id: "alex" }]), "Roster differs");
    check(
      JSON.stringify(runner.query("SELECT amount_cents FROM opening_cash")) === JSON.stringify([{ amount_cents: 500 }]),
      "Cash differs",
    );
    return statementRows(activeEntries(runner));
  });
  check(expected.length === 2, "Deleted payment appeared in export");
  const run = (script: string, args: string[]) => {
    const result = Bun.spawnSync([process.execPath, new URL(script, import.meta.url).pathname, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (!result.success) throw new Error("Portability CLI failed: " + new TextDecoder().decode(result.stderr));
  };
  run("database.ts", ["rehearse", "--input", root]);
  const csv = join(root, "out.csv");
  run("database.ts", ["export", "--input", root, "--format", "csv", "--raw-csv", "--output", csv]);
  const csvRows = importCsv(await Bun.file(csv).text());
  check(csvRows[0].counterparty === expected[0].counterparty && csvRows.length === 2, "CSV values differ");
  const ofx = join(root, "out.ofx");
  run("database.ts", [
    "export",
    "--input",
    root,
    "--format",
    "ofx",
    "--ledger-account",
    "test-card",
    "--closing-balance",
    "1234.56",
    "--closing-date",
    "2026-12-03",
    "--output",
    ofx,
  ]);
  check(
    importOfx(await Bun.file(ofx).text(), { account: "test-card", owner: "alex" })
      .map((row) => row.amount)
      .join(",") === "-32.11,1200",
    "OFX values differ",
  );
  const sql = join(root, "import.sql");
  run("statement.ts", ["--format", "csv", "--input", csv, "--output", sql]);
  const fresh = join(root, "fresh.sql");
  await writePrivate(fresh, [...migrations, roster].join("\n"));
  withD1(undefined, (runner) => {
    runner.import(fresh);
    runner.import(sql);
    runner.import(sql);
    check(
      JSON.stringify(runner.query("SELECT COUNT(*) AS n FROM txns")) === JSON.stringify([{ n: 2 }]),
      "Repeated SQL import duplicated transactions",
    );
  });
  console.log(
    "PASS: real local D1 backup/replay, exact 3 ledger rows, plan/roster/cash, CSV and OFX exports, 2 active rows, repeat import remains 2.",
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
