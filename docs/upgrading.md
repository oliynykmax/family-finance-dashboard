# Upgrade and rollback

## Before upgrading

Use the [latest reviewed release](https://github.com/oliynykmax/finance-dashboard/releases), not an unreviewed moving branch. Read its changelog and migration requirements. Check that the release manifest identifies the tag's exact commit and verify the published asset checksums before using it.

Keep a record of the current deployment: Git commit, Worker version, Cloudflare account and database IDs, KV namespaces, hostnames, enabled bank feeds, household member IDs, and Android package/version/certificate. Do not log secret values.

Back up your instance configuration, local overrides and signing files in a private encrypted location outside the checkout. Preserve:

- `dashboard/instance.local.json`, `dashboard/members.local.toml` and legacy `member-*.local.*` files.
- `rules.local/`, `dashboard/instance-assets.local/` and any deployment state tracked outside Git.
- The original Android signing key and its password, separately and securely.
- D1 data and schema, plus the required KV data and secret bindings. Export sensitive backups to a protected directory; never put them in a release or a CI artifact.

Record a current D1 [Time Travel bookmark](https://developers.cloudflare.com/d1/reference/time-travel/) and a separate database export. Time Travel is time-limited and applies to D1 only, not KV, secrets or Worker code. Use the [guarded backup and restore commands](data-portability.md#back-up-d1) to create a checksummed export and rehearse it on isolated local D1. Retain both independent recovery paths.

Rehearse the new release and migration on a separate, access-protected instance with disposable resources and fictional data. Test the previous version against the migrated schema too. Disable real bank feeds and webhooks on the test instance. If a migration is not reversible, plan recovery before touching production.

## Deploy the reviewed version

For an existing Git checkout with no uncommitted tracked changes, record the deployed commit and select the release tag:

```sh
git status --short
git rev-parse HEAD
git fetch origin --tags
git switch --detach "$RELEASE_TAG"
git rev-parse HEAD
```

Set `RELEASE_TAG` to the chosen published tag and verify the resulting SHA against its manifest. Never use a force checkout, `git clean`, or reset that removes local configuration. If starting from a release archive instead, copy the same private profile into the new unpacked source before setup. Compare `instance.example.json` for new required settings without replacing existing resource IDs.

From `dashboard/`:

```sh
bun install --frozen-lockfile
bun run setup
bun run check
bun test
bun run build
```

Verify the configured account, D1 UUID, Worker and domain against the deployment record. Authenticate `cf` and Alchemy to that same account. Inspect pending migrations:

```sh
CLOUDFLARE_ACCOUNT_ID="$EXPECTED_ACCOUNT_ID" bun run db:migrate --list
```

Only proceed if the IDs match and the test restore and migration passed. Schedule a maintenance window, stop bank refreshes and all other ledger writes, update the recovery bookmark/export, and record any transactions that cannot be paused. Then apply the approved migrations and deploy:

```sh
CLOUDFLARE_ACCOUNT_ID="$EXPECTED_ACCOUNT_ID" bun run db:migrate
CI=true CLOUDFLARE_ACCOUNT_ID="$EXPECTED_ACCOUNT_ID" FINANCE_CUTOVER_ACTIVE=true bun run deploy:self-host
```

Set `EXPECTED_ACCOUNT_ID` to the verified local instance account and provide the scoped deploy token through the environment or a secret manager. The scripts reject mismatched configured account IDs. Do not pass secrets as shell arguments or replace provider sessions unless the release requires it.

Use the [disposable deployment smoke guide](disposable-deployment-smoke.md) before verifying production. Verify anonymous `/api/data` denies access, allowed users can sign in and the correct household, recent transactions, balance, edits, budgets and MCP reads still work. Compare representative totals and row counts to the pre-upgrade baseline. Resume feeds and writes only after verifying the deployment.

For Android, [rebuild and test](../android/README.md) with the existing package ID and signing key, increment the app version, and check login, payments and offline relaunch before enabling the update. Do not publish CI's temporary signing key or APK. Keep the previous release metadata and signed APK privately for recovery; Android upgrades require monotonically increasing `versionCode`, so an app rollback needs a new, higher version signed with the same key.

### Upgrade from 1.0.x to 1.1.0

Apply migration `0017_analytics_exclusions.sql` before deploying the new Worker. It adds a separate table and invalidates the native read cache when exclusions change; no bank rows are rewritten. Older code safely ignores the added table, but exclusions will not affect its analytics until the new version is restored. Rebuild Android using your existing package and signing key.

## Recover from a failure

Keep writes and sync paused, and preserve a fresh post-failure backup and logs without exposing private data.

| Failure | Recovery |
|---|---|
| Code-only failure, schema compatible | Redeploy the recorded previous commit with its original instance profile and same target account. Verify protected access and ledger parity before resuming writes. |
| Migration failure or incompatible schema | Do not just redeploy the previous code. Inspect migrations, restore the pre-upgrade export into a separate D1 database and verify the previous release against it. Plan the recovery of all newer writes explicitly before restoring the live database or rebinding production. |
| OAuth or KV issue | Restore/reconcile the relevant KV namespace or reconnect clients through OAuth. Never disable Access or republish secret grants to fix login. |
| Android update regression | Stop offering the faulty build; rebuild a reviewed prior implementation with a higher version code and the same signing identity, then test before publishing. |

D1 Time Travel restoration rewinds the live database and removes later changes from the current state. Consult [Cloudflare's restore procedure](https://developers.cloudflare.com/d1/reference/time-travel/) and use it only after verifying the exact account, database and bookmark, conserving newer writes and explicitly approving the rollback. Do not automate restoration on a failed deploy.
