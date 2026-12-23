# Move and protect your data

The ledger records EUR amounts. Non-EUR statement rows also carry the original signed amount and currency; the importer never guesses an exchange rate.

All commands below run from `dashboard/` after `bun install --frozen-lockfile` and `bun run setup`. Keep artifacts outside the checkout. SQL and backup files contain private financial data; encrypt them at rest and do not upload them to public repositories, CI artifacts or shared AI conversations. The tools refuse to overwrite existing outputs and create private files on Unix.

## Import CSV

Prepare UTF-8 CSV with these columns. The first six are required unless the account and owner are supplied as flags; the last four are optional:

```csv
id,date,account,owner,amount,counterparty,kind,amount_orig,currency,details
example-001,2026-12-01,card,alex,-32.11,"Synthetic grocery",DEBIT,,,Groceries
example-002,2026-12-02,card,alex,-10.50,"Synthetic cafe",DEBIT,-45.00,PLN,Card payment
```

Dates must be ISO YYYY-MM-DD; spending is negative. For another currency, supply the **actual booked EUR amount** in amount and original signed amount in amount_orig. Do not use the original amount as the EUR amount unless they are equal. CSV cells can contain quoted commas, quotes and newlines.

```sh
# Dry run: validate the entire file without producing SQL or connecting to any database.
bun scripts/statement.ts --format csv --input /private/statement.csv
# Create a new file; still no database access.
bun scripts/statement.ts --format csv --input /private/statement.csv --output /private/statement.sql
```

Stable transaction IDs make repeated imports converge. For bank-specific external references, pass a stable `--namespace my-bank`; account and owner are included in the generated IDs. If the file lacks IDs entirely, opt in to `--derive-ids`: identical normalized records are rejected because two real identical charges cannot be distinguished reliably. Avoid overlapping ID-less files unless they have stable contents; repeated amounts, changed descriptions, and bank feeds with different IDs can otherwise duplicate payments.

Bank CSVs often have other header names. Map them in an external JSON file by canonical field:

```json
{
  "id": "Transaction ID",
  "date": "Booking date",
  "amount": "Amount EUR",
  "counterparty": "Description"
}
```

Example for a semicolon-separated Finnish CSV with decimal commas and dotted day/month/year dates:

```sh
bun scripts/statement.ts --format csv --input /private/bank.csv \
  --columns /private/columns.json --account card --owner alex \
  --namespace my-bank --delimiter semicolon --decimal-comma --date-format dmy-dot \
  --output /private/bank.sql
```

Other options: `--delimiter comma|semicolon|tab`, `--date-format iso|dmy-dot|dmy-slash`. Ambiguous dates, thousands separators, malformed quotes and missing mandatory fields are rejected. No bank-specific locale or currency conversion is inferred.

## Import OFX

Supports UTF-8 bank and credit-card statement OFX (1.x SGML or 2.x XML). Supply the existing ledger account and member ID; an individual OFX file must contain one EUR statement with stable FITIDs.

```sh
bun scripts/statement.ts --format ofx --input /private/bank.ofx \
  --account card --owner alex --output /private/bank.sql
```

Foreign-currency OFX statements are rejected: use CSV with the actual EUR and original amounts. Investment/QFX transaction structures outside single bank/card account statements are not supported.

## Apply reviewed SQL

Initialize your household by signing into your dashboard once; ensure the specified member exists. The statement tool only writes SQL. Confirm the target account and database IDs in your instance config and use a Wrangler config scoped to that exact D1 database, with your own account ID and D1 UUID. Review the SQL privately:

```sh
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID wrangler d1 execute YOUR_DATABASE_UUID \
  --remote --config /private/your-wrangler.json --file /private/bank.sql
```

Do not apply unknown SQL. The importer upserts matching statement records and rejects a conflicting account or owner rather than moving a transaction. It never alters bank-API records with a colliding ID. It doesn't reconcile an imported payment against a live bank feed with a different transaction ID. Avoid overlapping imports and live feeds. The original JSON import command is still available.

## Back up D1

Install [Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/) on PATH and authenticate to your intended account. The script uses the official D1 SQL export/import interface, not a generic SQLite dump. Account and database must match `instance.local.json` and the environment account; no implicit target is accepted. Stop writes if possible; Cloudflare may temporarily lock D1 while creating a consistent SQL export.

```sh
export CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID
# Dry run by default; checks explicit configured target.
bun scripts/database.ts backup --account YOUR_ACCOUNT_ID \
  --database YOUR_DATABASE_UUID --output /private/finance-2026-12-23
# Actual backup (output directory must not exist).
bun scripts/database.ts backup --account YOUR_ACCOUNT_ID \
  --database YOUR_DATABASE_UUID --output /private/finance-2026-12-23 --execute
```

The new directory holds `database.sql` and `manifest.json` with source IDs, SHA-256, size, schema inventory and table counts. The backup command replays the dump into disposable local D1 before writing its manifest. An incomplete directory without a valid manifest is not a verified backup. The export can be large; ensure sufficient disk space for replay. Wrangler must support local D1 on your machine.

D1 includes historical transactions, hidden/deleted markers, plans, members, merchant enrichment and logos, balances, sync state and migration metadata if present. It does **not** include Access, Workers Secrets Store, OAuth grants, Android release KV, external files, provider credentials or Cloudflare bindings: preserve the private instance profile, local rules/assets, separately backed-up secrets and any required KV/configuration. Keep live integrations disabled during a rehearsal; never use real bank credentials for a test restore.

## Rehearse and recover

```sh
bun scripts/database.ts rehearse --input /private/finance-2026-12-23
```

Rehearsal needs no Cloudflare authentication. It verifies the dump's SHA-256 and size, imports it into a temporary local D1 database using Wrangler, then checks ledger schema and table counts. The manifest detects corruption, not malicious replacement of both files: replay only trusted backups.

To recover a real deployment, **create a different empty D1 database**, keep it unattached, and configure its target account and UUID in a private instance profile with `CLOUDFLARE_ACCOUNT_ID` set accordingly. Stop any clients of the target. The command refuses to restore to the source UUID or a nonempty database:

```sh
bun scripts/database.ts restore --account YOUR_ACCOUNT_ID \
  --database NEW_EMPTY_DATABASE_UUID --input /private/finance-2026-12-23
bun scripts/database.ts restore --account YOUR_ACCOUNT_ID \
  --database NEW_EMPTY_DATABASE_UUID --input /private/finance-2026-12-23 --execute
```

The first command is a dry run: it checks the backup and explicit target, without remote access. The second replays checked bytes locally, checks the real target is empty, imports the full SQL, then compares schema inventory and counts. If verification fails, leave the target detached. The tool never deletes data and does not modify Worker bindings or the original database.

Counts are not a byte-for-byte row audit. Compare representative transaction IDs, amounts, balances, roster and plans against the source before attaching the restored D1.

Before switching the Worker to this new database, review the migration metadata (do not rerun already-applied schema migrations), verify the authenticated web/MCP ledger, test write/read behavior with a disposable fixture, and confirm bank feeds and Android access. Keep the old database and source commit for rollback.

## Export transactions

Export booked, non-deleted transactions from a verified backup, not the live database. The export is a statement interchange format, not a full backup: categories, plans, edits, and deleted/pending markers belong in D1 backups.

```sh
bun scripts/database.ts export --input /private/finance-2026-12-23 \
  --format csv --output /private/transactions.csv
```

CSV protects spreadsheet cells that could be interpreted as formulas by prefixing an apostrophe; use `--raw-csv` for exact statement text and IDs, and do not open raw exports as a spreadsheet without treating text as data. Imported rows preserve their IDs. Bank-API rows get deterministic export IDs suitable for import into a fresh ledger. Do not reimport exported bank rows into a ledger with the same live feeds.

OFX export requires one ledger account in EUR and its actual closing account balance and balance date (not a guessed opening/closing amount). Bank/account identifiers in the OFX are synthetic, not routing details.

```sh
bun scripts/database.ts export --input /private/finance-2026-12-23 \
  --format ofx --ledger-account card --closing-balance 1234.56 \
  --closing-date 2026-12-31 --output /private/transactions.ofx
```

The statement export limit is 100,000 rows; filter with `--ledger-account` for larger ledgers. Use the SQL backup for a complete database.

## Test with disposable data

```sh
bun test scripts/portability.test.ts worker/public-import.test.ts
# Requires Wrangler (local D1 only).
bun scripts/portability-smoke.ts
```

The smoke test creates a fresh local D1 schema, exports a synthetic ledger and replays it into another disposable D1. It checks exact transaction values, roster, plans, and cash, exercises CSV and OFX export, and applies generated import SQL twice without duplication.

