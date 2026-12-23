# Self-hosting

Use your own Cloudflare account and domain. Enable Workers, D1, KV, Secrets Store and Access for SaaS OIDC. Check provider pricing before enabling bank sync.

## 1. Configure the instance

From `dashboard/`:

```sh
bun install --frozen-lockfile
bun run setup
```

The local demo initializes automatically; production setup creates configuration files for you to customize.

Create a D1 database (`cf d1 create --name family-finance`) and two KV namespaces (OAuth grants and optional Android release assets). In `instance.local.json`, enter their IDs, your account ID, worker name, hostname, allowed emails and start date. Example values cannot deploy.

Configure the household in `dashboard/members.local.toml` (created by setup):

```toml
joint = false

[[members]]
id = "alex"
label = "Alex"
```

Add more `[[members]]` blocks for any household size. `joint` defaults to enabled with multiple members; set it explicitly to override. `jointLabel` optionally changes the shared account label. Keep IDs stable and in the same order after importing transactions or connecting banks (the first two retain legacy provider roles). Names can change. TOML seeds D1 once, on the first dashboard request. Afterwards, reconnect MCP with the optional `finance:members` permission and use `finance.members()`, `finance.addMember({id: "alex", label: "Alex"})` or `finance.renameMember({id: "alex", label: "Alex Smith"})`. Refresh the dashboard to see changes. No redeployment is needed. IDs are immutable and members cannot be deleted. Access and bank credentials are separate. A single member without a joint account has no people filter.

An empty `members = []` preserves older `member-ids.local.ts` and `member-labels.local.json` profiles, including stored account IDs. The roster includes display names only; set all authorized sign-in addresses separately in `instance.local.json`. Everyone authorized for an instance sees the same household ledger; this is not multi-tenant isolation.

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
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID bun run db:migrate --list
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID bun run db:migrate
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

Open the deployed dashboard once to initialize its household, then apply the SQL to your D1 database. Add new owner IDs through MCP before importing their payments. Keep input and output files outside Git. Avoid overlapping imports and live feeds unless you understand their reconciliation, and preserve account keys and IDs.

## Bank sync

All integrations are disabled by default. Enable only the accounts you own and have configured. Use read-only credentials where supported.

| `feeds` flag | Secrets Store entries |
|---|---|
| `enableBanking` | `FINANCE_ENABLE_BANKING_KEY`, `FINANCE_ENABLE_BANKING_APP_ID`, `FINANCE_ENABLE_BANKING_SESSIONS` |
| `monobankMember1` | `FINANCE_MONOBANK_TOKEN_MEMBER1` |
| `monobankMember2` | `FINANCE_MONOBANK_TOKEN_MEMBER2` |
| `trading212` | `FINANCE_T212_KEY_ID`, `FINANCE_T212_SECRET` |
| `bybit` | `FINANCE_BYBIT_API_KEY`, `FINANCE_BYBIT_API_SECRET` |

Enable Banking currently maps EUR OP, Nordea and Revolut accounts. Configure session JSON with keys such as `OP/member1`, `Nordea/member2` and `Revolut/member1`, using the provider's session/account IDs. Enrollment and renewal require the provider's normal authorization flow. Use `OP/<id>`, `Nordea/<id>` or `Revolut/<id>` for additional members. The primary OP account retains its original ID, other member accounts use `op_<id>`. Shared Revolut accounts use `joint` when enabled.

For Monobank, `monobankSecrets` maps any configured member ID to a Secrets Store entry name (not the token), e.g. `{ "alex": "FINANCE_MONOBANK_ALEX" }`. The existing two legacy Monobank switches still work. Trading 212 and Bybit each have one connection per instance, attributed to the first member.

Optional signed adapters require an operator-owned public key and expiry (`dotAdapter`, off by default). Existing installations can use `secretNames` and `secretsStoreName` to map secret bindings. [Build the Android client](../android/README.md) and generate its App Links association for your own hostname and signing certificate.

## Update safely

Pin a reviewed source commit. Preserve `members.local.toml`, the ignored instance files, `rules.local/`, `instance-assets.local/`, secrets, and database. Back up D1 before applying new migrations. Reinstall dependencies with `bun install --frozen-lockfile`, run `bun run setup` (preserves existing files), run `bun run db:migrate` with your configured account, and redeploy.

Verify remote deployment and live bank enrollment against your own isolated instance. Local tests do not verify your DNS or credentials.
