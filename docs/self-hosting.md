# Self-hosting

Use your own Cloudflare account and domain. Enable Workers, D1, KV, Secrets Store and Access for SaaS OIDC. Check provider pricing before enabling bank sync.

## 1. Configure the instance

From `dashboard/`:

```sh
bun install --frozen-lockfile
bun run setup
```

Create a D1 database and two KV namespaces (OAuth grants and optional Android release assets). In `instance.local.json`, enter their IDs, your account ID, worker name, hostname, allowed emails and start date. Example values cannot deploy.

Use `member-labels.local.json` to name the members. For an existing database, preserve its member IDs in `member-ids.local.ts`; changing IDs would break ownership associations.

## 2. Protect access

Set up [Access for SaaS OIDC](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/saas-apps/) with your identity provider, limited to your household. Register `https://YOUR_HOST/auth/callback`.

Create these entries in your [Secrets Store](https://developers.cloudflare.com/secrets-store/):

| Secret | Value |
|---|---|
| `FINANCE_ACCESS_CLIENT_ID` | OIDC client ID |
| `FINANCE_ACCESS_CLIENT_SECRET` | OIDC client secret |
| `FINANCE_ACCESS_ISSUER` | Access OIDC issuer URL |
| `FINANCE_SESSION_SECRET` | Random secret, at least 32 bytes |

Keep credentials out of Git. The demo server has no production authentication; never expose it or use it with real data.

## 3. Deploy

Authenticate the [D1 CLI](https://developers.cloudflare.com/d1/cli-commands/) to the intended Cloudflare account. Apply migrations to **your database ID only**:

```sh
cf d1 migrations apply YOUR_D1_DATABASE_ID
```

Supply your scoped Cloudflare deployment credential through your secret manager or local environment:

```sh
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID FINANCE_CUTOVER_ACTIVE=true bun run deploy:self-host
```

Alchemy attaches the Worker to your custom domain (`ingressMode: custom-domain`). Existing deployments can use `service-binding` ingress and `hostAliases` to retain same-account Pages or Worker routing. The origin has no workers.dev hostname or preview access.

Confirm anonymous `/api/data` returns 401 and allowed users can sign in.

## Import transactions

Use [the example format](../examples/import.example.json). Supply stable unique transaction IDs, negative amounts for spending, and `amount_orig` and `currency` for foreign-currency transactions. The importer emits idempotent SQL upserts; it does not delete rows or initiate bank operations.

```sh
bun run import:sql /path/to/private-transactions.json > /path/to/private-import.sql
```

Apply the SQL to your D1 database. Keep input and output files outside Git. Avoid overlapping imports and live feeds unless you understand their reconciliation, and preserve account keys and IDs.

## Bank sync

All integrations are disabled by default. Enable only the accounts you own and have configured. Use read-only credentials where supported.

| `feeds` flag | Secrets Store entries |
|---|---|
| `enableBanking` | `FINANCE_ENABLE_BANKING_KEY`, `FINANCE_ENABLE_BANKING_APP_ID`, `FINANCE_ENABLE_BANKING_SESSIONS` |
| `monobankMember1` | `FINANCE_MONOBANK_TOKEN_MEMBER1` |
| `monobankMember2` | `FINANCE_MONOBANK_TOKEN_MEMBER2` |
| `trading212` | `FINANCE_T212_KEY_ID`, `FINANCE_T212_SECRET` |
| `bybit` | `FINANCE_BYBIT_API_KEY`, `FINANCE_BYBIT_API_SECRET` |

Enable Banking currently maps EUR OP, Nordea and Revolut accounts. Configure session JSON with keys such as `OP/member1`, `Nordea/member2` and `Revolut/member1`, using the provider's session/account IDs. Enrollment and renewal require the provider's normal authorization flow.

Optional signed adapters require an operator-owned public key and expiry (`dotAdapter`, off by default). Existing installations can use `secretNames` and `secretsStoreName` to map secret bindings and add `instance-assets.local/.well-known/assetlinks.json` for Android.

## Update safely

Pin a reviewed source commit. Preserve the ignored instance files, `rules.local/`, `instance-assets.local/`, secrets, and database. Back up D1 before applying new migrations. Reinstall dependencies with `bun install --frozen-lockfile`, run `bun run setup` (preserves existing files), apply migrations to the same database, and redeploy.

Verify remote deployment and live bank enrollment against your own isolated instance. Local tests do not verify your DNS or credentials.
