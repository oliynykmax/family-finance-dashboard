# Self-hosting

Use your own Cloudflare account and domain. Enable Workers, D1, KV, Secrets Store and Access for SaaS OIDC. Check provider pricing before enabling bank sync.

## 1. Configure the instance

Authenticate the [Cloudflare CLI](https://developers.cloudflare.com/fundamentals/api/get-started/) to your intended account, then create a new D1 database and two KV namespaces. Save their IDs; reuse your existing resources when upgrading.

```sh
cf d1 create --name family-finance
cf kv namespaces create --title finance-oauth
cf kv namespaces create --title finance-android
```

From `dashboard/`:

```sh
bun install --frozen-lockfile
bun run setup --guide
bun run doctor
```

The local demo initializes automatically. The guided setup validates Cloudflare IDs, hostname, allowlisted emails and start date, and can initialize a new household roster. Plain `bun run setup` creates local example files without prompts. Run `bun run doctor` for an offline preflight before deployment; it does not contact Cloudflare or read secret values.

In `instance.local.json`, enter the D1 and KV IDs, account ID, worker name, hostname, allowed emails and start date. The KV namespaces hold OAuth grants and optional Android release assets. Example values cannot deploy.

Configure the household in `dashboard/members.local.toml` (created by setup):

```toml
joint = false

[[members]]
id = "alex"
label = "Alex"
```

Add more `[[members]]` blocks for any household size. `joint` defaults to enabled with multiple members; set it explicitly to override. `jointLabel` optionally changes the shared account label. Keep IDs stable and in the same order after importing transactions or connecting banks (the first two retain legacy provider roles). Names can change. TOML seeds D1 once, on the first dashboard request. Afterwards, reconnect MCP with the optional `finance:members` permission and use `finance.members()`, `finance.addMember({id: "alex", label: "Alex"})` or `finance.renameMember({id: "alex", label: "Alex Smith"})`. Refresh the dashboard to see changes. No redeployment is needed. IDs are immutable and members cannot be deleted. Access and bank credentials are separate. A single member without a joint account has no people filter.

An empty `members = []` preserves older `member-ids.local.ts` and `member-labels.local.json` profiles, including stored account IDs. The roster includes display names only; set all authorized sign-in addresses separately in `instance.local.json`. Everyone authorized for an instance sees the same household ledger; this is not multi-tenant isolation.

[Configure reporting currency, time zone and per-member bank connections](reporting-and-connections.md) before deploying. EUR remains the ledger and budget unit.

## 2. Protect access

In Cloudflare Zero Trust, configure an identity provider, then go to **Access controls > Applications > Create new application > SaaS**. Create a generic [OIDC application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/saas-apps/generic-oidc-saas/) with callback `https://YOUR_HOST/auth/callback` and scopes `openid email`. Add an Allow policy for your household's email addresses; use the same addresses in `instance.local.json`.

Copy the generated client ID, client secret and issuer URL from the OIDC application. Use the issuer base URL, not the discovery document URL.

Under your Cloudflare account's [Secrets Store](https://developers.cloudflare.com/secrets-store/integrations/workers/), create the following secrets with Workers access. Use the default store unless `secretsStoreName` specifies another one:

| Secret | Value |
|---|---|
| `FINANCE_ACCESS_CLIENT_ID` | OIDC client ID |
| `FINANCE_ACCESS_CLIENT_SECRET` | OIDC client secret |
| `FINANCE_ACCESS_ISSUER` | Access OIDC issuer URL |
| `FINANCE_SESSION_SECRET` | Generate locally with `openssl rand -hex 32` |

Keep credentials out of Git. The demo server has no production authentication; never expose it or use it with real data.

## 3. Deploy

Authenticate the [D1 CLI](https://developers.cloudflare.com/d1/cli-commands/) to the intended Cloudflare account. Apply migrations to **your database ID only**:

```sh
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID bun run db:migrate --list
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID bun run db:migrate
```

Create a [Cloudflare API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) in **My Profile > API Tokens > Create Token**. Start with the Edit Cloudflare Workers template and restrict its resources to your deployment account and hostname's zone. Add the permissions required to manage your KV namespaces, D1 database and Secrets Store bindings; see [Alchemy's account/token setup](https://alchemy.run/cloudflare/accounts-and-tokens/). Do not use your Global API Key.

Set `CLOUDFLARE_API_TOKEN` in your local environment or CI secret manager (do not paste it into the command or commit it). `CI=true` tells Alchemy to use these environment credentials instead of interactive login:

```sh
CI=true CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID FINANCE_CUTOVER_ACTIVE=true bun run deploy:self-host
```

Alchemy attaches the Worker to your custom domain (`ingressMode: custom-domain`). Existing deployments can use `service-binding` ingress and `hostAliases` to retain same-account Pages or Worker routing. The origin has no workers.dev hostname or preview access.

Confirm anonymous `/api/data` returns 401 and allowed users can sign in. Use the [disposable deployment smoke guide](disposable-deployment-smoke.md) before connecting real banks.

## Connect an agent (MCP)

Your deployed Worker includes a Streamable HTTP MCP server at `https://YOUR_HOST/mcp`. No separate server, API key or signed adapter is required.

For example, with [Codex](https://developers.openai.com/learn/docs-mcp):

```sh
codex mcp add finance --url https://YOUR_HOST/mcp
codex mcp list
```

Complete the browser sign-in with an email allowed by your instance, check the client and redirect host, and approve the permissions you need. Other OAuth-capable MCP clients can use the same URL.

| Permission | Access |
|---|---|
| `finance:read` (required) | Household payments, including deleted payments, plans and balances |
| `finance:members` | Add or rename ledger members |
| `finance:logos:write` | Upload or replace merchant logos |
| `finance:write` | Edit plans and budgets, delete/restore payments, change merchant names and categories, refresh feeds |

Start with read-only consent. Only authorize a trusted client; read access exposes the entire household ledger, not just one member.

The `code` tool accepts an async JavaScript function that runs in a sandbox without network access. Test on a disposable instance first. This example returns category names without changing any data:

```json
{
  "code": "async () => await finance.categories()"
}
```

The tool description includes the available `finance.*` functions and their arguments.

## Import transactions

For CSV/OFX statements and verified backup, restore or export commands, see [Data portability](data-portability.md).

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

Create the secrets from the following instructions, set the matching flag(s) in `instance.local.json`, then redeploy and refresh the dashboard. Keep all tokens, keys, bank session details and account identifiers out of Git and shared logs.

### Enable Banking (OP, Nordea and Revolut)

1. Sign up at [Enable Banking](https://enablebanking.com/sign-in/). In the [Control Panel](https://enablebanking.com/docs/api/control-panel/), create a production application and register `https://YOUR_HOST/bank/callback`. Generate an RSA key and download the private PEM file. Set `FINANCE_ENABLE_BANKING_APP_ID` to the application UUID and `FINANCE_ENABLE_BANKING_KEY` to the complete private key in unencrypted PKCS#8 PEM format (including its BEGIN/END lines). If the key starts with `BEGIN RSA PRIVATE KEY`, convert it locally using `openssl pkcs8 -topk8 -nocrypt -in original.pem -out key-pkcs8.pem`.
2. For personal use, follow the provider's [restricted account linking](https://enablebanking.com/docs/api/linked-accounts/) process to activate the application for eligible accounts. For accounts beyond those permitted under restricted activation, check the provider's production approval requirements. Each account owner must authorize access.
3. Register `https://YOUR_HOST/bank/callback` and sign into your deployed dashboard in the browser. The local CLI signs requests, asks you to complete consent in the browser, verifies the callback address and state, and exchanges the one-time code. Set `ENABLE_BANKING_APP_ID` and `ENABLE_BANKING_KEY_FILE` (the path to your private application PEM) in your local environment. Do not include the key or a callback address in command arguments or Git.

   ```sh
   # Only for a new installation with no existing bank sessions:
   bun run bank init
   bun run bank connect Nordea alex
   bun run bank status
   ```

   Replace `Nordea` and `alex` with the supported bank (`OP`, `Nordea`, `Revolut`) and your actual stable member ID. The default bank country is FI; specify another supported country as the final argument if necessary. Follow the displayed authorization URL and paste the complete returned address into the waiting prompt. The account owner must authorize this themselves. The CLI stores the session in ignored, mode-0600 `dashboard/bank-sessions.local.json`, with no session identifiers printed.

4. Create the sessions secret (`FINANCE_ENABLE_BANKING_SESSIONS`) with value `{}` when first setting up. For an existing instance, securely restore the **complete** prior sessions JSON to `bank-sessions.local.json` with file permissions 0600 instead of initializing an empty file. The Secrets Store API cannot read previous secret values. Keep the local private copy up to date and backed up securely; publication replaces the entire secret.

   With your scoped Cloudflare Secrets Store token in `CLOUDFLARE_API_TOKEN` and matching account in `CLOUDFLARE_ACCOUNT_ID`, use the store and existing secret IDs (find them with `cf secrets-store stores list` and `cf secrets-store secrets list --store-id STORE_ID`):

   ```sh
   bun run bank publish STORE_ID SECRET_ID
   ```

   The CLI verifies the store and secret names against the instance configuration before changing only the secret value. It asks for the hostname as confirmation. If Cloudflare reports pending, verify the secret becomes active before refreshing rather than repeating the write. Enable the bank feed and redeploy if this is its first activation.

For renewal, run `bun run bank status` to find sessions approaching expiry (use `--remote` to also check provider state). Repeat `bank connect` for the same bank/member, then publish the complete file. Renewing requires fresh user consent; the CLI preserves other sessions, checks that existing EUR accounts are still authorized, and requires no deployment for an updated session secret. The feed maps only supported EUR accounts; the first eligible account is used and each shared Revolut account requires joint mode. See the [Enable Banking API reference](https://enablebanking.com/docs/api/reference/) for provider details.

Advanced fallback: use the [API quick start](https://enablebanking.com/docs/api/quick-start/) or [official samples](https://github.com/enablebanking/enablebanking-api-samples) in a private local environment: sign a JWT, request available ASPSPs, initiate `POST /auth` with a random state, registered callback and `psu_type: "personal"`, check the returned state, then exchange the code via `POST /sessions`. Map the response to the format below (example values only). Keep all entries together; use the CLI to publish or set the existing session secret through the Secrets Store dashboard.

```json
{
  "Nordea/alex": {
    "id": "SESSION_UUID",
    "valid_until": "2027-03-01T12:00:00Z",
    "accounts": [
      { "uid": "ACCOUNT_UUID", "iban": "REPLACE_WITH_IBAN", "currency": "EUR" }
    ]
  }
}
```


### Monobank

Sign into the official [personal API portal](https://api.monobank.ua/) and generate a personal API token for each participating member. Leave payment API access disabled. See the [personal API documentation](https://api.monobank.ua/docs/index.html).

For the first two configured members, enable the corresponding legacy flags and create the secrets listed above. Alternatively, `monobankSecrets` maps configured member IDs to Secrets Store entry names (not tokens), e.g. `{ "alex": "FINANCE_MONOBANK_ALEX" }`. Include those members in the deployment roster.

The feed imports the Black UAH card statement and reads supported Black card balances. The sync registers a personal webhook; using the same token with another application may replace its webhook.

### Trading 212

Use a real EUR Invest account (not demo). In Trading 212, open **Settings > API (Beta) > Generate API key** and grant read access to account data and history only. See [Trading 212's key setup](https://helpcentre.trading212.com/hc/en-us/articles/14584770928157-Trading-212-API-key). Do not enable order execution or portfolio modification. Save the generated key to `FINANCE_T212_KEY_ID` and the secret to `FINANCE_T212_SECRET`.

The adapter reads the [account summary](https://docs.trading212.com/api/accounts/getaccountsummary) and [transaction history](https://docs.trading212.com/api/historical-events/transactions); it does not place orders. If restricting by source IP, use a trusted, stable egress IP known to work with your Worker.

### Bybit EU

Follow [Bybit EU's API key setup](https://www.bybit.eu/en-EU/learn/bybit-guide/what-is-api-trading-and-how-to-set-it-up-on-bybit-eu): open **Profile > API > Create New Key**, select a system-generated HMAC key for API transactions and choose **Read-Only**. Allow balance and funding transaction-history reads only. Never grant trading, transfer or withdrawal privileges. Save the API key to `FINANCE_BYBIT_API_KEY` and the secret to `FINANCE_BYBIT_API_SECRET`.

The adapter uses the EU API host to read Funding and Unified balances and EUR card purchases/refunds from [funding transaction history](https://bybit-exchange.github.io/docs/v5/asset/fund-history). If the provider cannot grant the required reads without write access, leave this feed disabled. Use IP restrictions only with known stable egress; check your key's expiry and renew it as needed.

Trading 212 and Bybit support one connection per member; the original feed flags retain their legacy primary-member behavior. See [per-member secret bindings](reporting-and-connections.md#personal-connections).

Optional signed adapters require an operator-owned public key and expiry (`dotAdapter`, off by default). Existing installations can use `secretNames` and `secretsStoreName` to map secret bindings. [Build the Android client](../android/README.md) and generate its App Links association for your own hostname and signing certificate.

## Update safely

Follow the [upgrade and rollback guide](upgrading.md). Pin a reviewed source commit. Preserve `members.local.toml`, the ignored instance files, `rules.local/`, `instance-assets.local/`, secrets, and database. Back up D1 before applying new migrations. Reinstall dependencies with `bun install --frozen-lockfile`, run `bun run setup` (preserves existing files), run `bun run db:migrate` with your configured account, and redeploy.

Verify remote deployment and live bank enrollment against your own isolated instance. Local tests do not verify your DNS or credentials.
