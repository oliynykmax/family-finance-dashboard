import { SECONDARY_ID, accountFor } from "../app/domain/Identity.ts";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { reconcileNordea } from "./nordea.ts";

test("a uniquely matched booked Nordea row keeps the pending date and gains the booked details", () => {
  using db = new Database(":memory:");
  db.exec(`
    CREATE TABLE txns (id TEXT PRIMARY KEY, account TEXT, date TEXT, source TEXT, pending INTEGER, scanned_at TEXT, row TEXT);
    INSERT INTO txns VALUES
      ('pending', '${accountFor("nordea", SECONDARY_ID)}', '2026-11-30', 'api', 1, 'first', '{"amount":-44.3}'),
      ('booked', '${accountFor("nordea", SECONDARY_ID)}', '2026-12-01', 'api', 0, 'second', '{"amount":-44.3,"counterparty":"HSL"}'),
      ('ambiguous-pending', '${accountFor("nordea", SECONDARY_ID)}', '2026-11-30', 'api', 1, 'first', '{"amount":-8}'),
      ('ambiguous-booked-a', '${accountFor("nordea", SECONDARY_ID)}', '2026-12-01', 'api', 0, 'second', '{"amount":-8}'),
      ('ambiguous-booked-b', '${accountFor("nordea", SECONDARY_ID)}', '2026-12-01', 'api', 0, 'second', '{"amount":-8}');
  `);
  db.query(reconcileNordea).run(
    accountFor("nordea", SECONDARY_ID),
    "second",
    JSON.stringify(["booked", "ambiguous-booked-a", "ambiguous-booked-b"]),
  );
  const booked = db.query<{ date: string; scanned_at: string; row: string }, [string]>(
    "SELECT date, scanned_at, row FROM txns WHERE id = ?",
  );
  const result = booked.get("booked")!;
  expect(result.date).toBe("2026-11-30");
  expect(result.scanned_at).toBe("first");
  expect(JSON.parse(result.row)).toEqual({ date: "2026-11-30", scanned_at: "first", amount: -44.3, counterparty: "HSL" });
  expect(booked.get("ambiguous-booked-a")?.date).toBe("2026-12-01");
  expect(booked.get("ambiguous-booked-b")?.date).toBe("2026-12-01");
});
