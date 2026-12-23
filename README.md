# Family Finance

A private, self-hosted household finance dashboard. Track payments and merchants, budgets, income and expenses, net worth, and spending forecasts from a single web app. Built with Bun, Solid, Effect, Cloudflare Workers, D1 and KV.

This repository is the application, not a hosted service. It has no household records, personal deployment identifiers or live credentials. Each installation owns its database and secrets. The demo contains only fictional transactions. The native Android OAuth API is present, but a separately configurable public Android build is not included in this initial web edition.

## Try the demo

Install Bun 1.5.0, then:

```sh
cd dashboard
bun install --frozen-lockfile
bun run setup
bun run dev
```

Open <http://127.0.0.1:5173>. This development server listens on loopback and uses only synthetic fixtures; edits reset when it exits. **Do not expose it on the internet or use it for real data.**

## Self-host on Cloudflare

You need your own Cloudflare account with a domain in that account, Workers, D1, KV, Secrets Store, and an Access for SaaS OIDC integration. No third-party service account belonging to the project author is used. Review Cloudflare's plan and any bank provider's pricing before enabling services.

1. Run `bun install --frozen-lockfile` and `bun run setup` inside `dashboard/`.
2. In your own Cloudflare account, create an empty D1 database and two KV namespaces (OAuth grants and optional native app release assets). Set their IDs, your account ID, unique Worker name, actual hostname, allowed sign-in email addresses and initial date in `dashboard/instance.local.json`. The example cannot deploy. Do not put credential values in this file. `dashboard/member-labels.local.json` controls the two household member labels and the joint label; it does not change the stored member IDs. An existing installation can set its original persistent IDs in the ignored `dashboard/member-ids.local.ts` before building. Never change those IDs on a populated database.
3. Set up [Cloudflare Access for SaaS OIDC](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/saas-apps/) with your own identity provider and restrict membership to the household. Register `https://YOUR_HOST/auth/callback`. Create secrets in the account's [Secrets Store](https://developers.cloudflare.com/secrets-store/) named `FINANCE_ACCESS_CLIENT_ID`, `FINANCE_ACCESS_CLIENT_SECRET`, `FINANCE_ACCESS_ISSUER`, `FINANCE_SESSION_SECRET`. The issuer must be the Access OIDC issuer URL; generate a strong random session secret (at least 32 bytes). Do not use any sample credentials. Keep all secrets in your own account, not in Git.
4. From `dashboard/`, apply the checked-in D1 migrations to **your exact database ID** with Cloudflare's [D1 CLI](https://developers.cloudflare.com/d1/cli-commands/): `cf d1 migrations apply YOUR_D1_DATABASE_ID`. Confirm the CLI is authenticated to your intended account. Do not run these migrations against a different application database.
5. Export your own Cloudflare deployment credential through a secure local environment or secret manager, then run `CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID FINANCE_CUTOVER_ACTIVE=true bun run deploy:self-host` in `dashboard/`. The command checks for the configured account and rejects example IDs before deployment. For a new standalone installation Alchemy attaches the Worker to your chosen custom domain (`ingressMode: custom-domain`). Existing deployments can instead use `ingressMode: service-binding` to retain their existing same-account Pages or Worker ingress, with `hostAliases` for any existing redirect names. The origin remains hidden. No default workers.dev hostname or preview access is enabled. After deploy, confirm anonymous `/api/data` returns 401 and the permitted account can sign in; never use the demo server as an authentication substitute.

### Live bank integrations (optional)

All providers are disabled by default; an empty instance can use imports without touching bank APIs. Enable only the providers you own and have configured. These are the included adapters, not a promise that every bank/country is supported:

| `feeds` instance flag | Secrets Store entries |
|---|---|
| `enableBanking` | `FINANCE_ENABLE_BANKING_KEY`, `FINANCE_ENABLE_BANKING_APP_ID`, `FINANCE_ENABLE_BANKING_SESSIONS` |
| `monobankMember1` | `FINANCE_MONOBANK_TOKEN_MEMBER1` |
| `monobankMember2` | `FINANCE_MONOBANK_TOKEN_MEMBER2` |
| `trading212` | `FINANCE_T212_KEY_ID`, `FINANCE_T212_SECRET` |
| `bybit` | `FINANCE_BYBIT_API_KEY`, `FINANCE_BYBIT_API_SECRET` |

Use read-only provider credentials where supported. The Enable Banking adapter currently maps EUR OP, Nordea and Revolut accounts; configure session JSON using keys such as `OP/member1`, `Nordea/member2`, `Revolut/member1`, and the corresponding provider-issued session/account IDs. Provider-specific enrollment and renewal still require the provider's normal authorization flow. The UI supports two household members and a joint account, with EUR reporting and Finnish-local dates. Additional locales and arbitrary account owners are not yet supported.

### Import statements

Use `examples/import.example.json` as the shape of your own normalized transaction file (the demo file is a different internal format). `amount` is in EUR; spending is negative; for a different original currency provide `amount_orig` and `currency`. Use a stable unique ID per transaction. Keep imports outside the Git repository; the importer emits an idempotent SQL upsert and never deletes existing rows or starts a bank operation:

```sh
cd dashboard
bun run import:sql /path/to/private-transactions.json > /path/to/private-import.sql
```

Apply the generated SQL to your own database using your normal D1 SQL import workflow. Do not mix overlapping statement imports and live feeds unless you understand the overlap reconciliation; use matching account keys and consistent IDs. Do not check real imports or outputs into Git.

### Finnish starter catalog

Fresh installations include 36 common merchant chains and 54 exact normalized name aliases, with categories and website domains. Ten reusable logo assets are bundled locally, with source and rights notes in [rules/logos/NOTICE.md](rules/logos/NOTICE.md). Unmatched merchants and brands without a redistributable image keep their normal category icon. No requests to external logo services are needed. Each installation can supply its own authorized PNGs in `rules.local/logos/` (named by domain) to replace defaults; an existing `rules.local/merchants.json` or `rules.local/brands.json` replaces the corresponding starter file to preserve existing categorization. User-edited categories retain priority.

## Personalize rules

Optional overrides live in ignored `rules.local/`, with the same names as the example `rules/` JSON files. They include merchant/category rules, logo domains, exact transfer aliases, custom account labels, offsets, rebooking, and map points. Use an alias with the normalized merchant key and a target of your configured member ID, `joint`, `self` or `cash` for household transfers. Local `transferPatterns.json` supports bounded merchant-name patterns, and `incomeEvents.json` can assign income to a configured historical event. All of these files are instance data, not public source. No private rules or logo images should be committed. Category edits in the UI are stored in D1. Chart JS, CSS and fonts are bundled from pinned dependencies, rather than loaded as executable CDN scripts. If you add map locations and open a map, the map tile provider receives the requested tile area; do not add private locations if that is undesirable.

## Updates

Updates should preserve `instance.local.json`, `member-labels.local.json`, `member-ids.local.ts`, `rules.local/`, `instance-assets.local/`, secrets and database. The source and a private deployment profile are intentionally separate: a deployment repository can pin a reviewed source commit and apply its own ignored instance configuration before the build. Back up the database before applying new migrations, then pull a reviewed release, run `bun install --frozen-lockfile`, `bun run setup` (does not overwrite existing config), apply D1 migrations to the same exact database, and rebuild/deploy. Do not copy deployment credentials between installations.

## Verification

```sh
cd dashboard
bun run setup
bun run check
bun run lint
bun test
bun run build
```

The repository CI builds and tests with example configuration only. It never deploys to any account. The CI matrix covers default and alternate persistent IDs. Optional signed adapters use an operator-owned public key and expiry (`dotAdapter`, disabled by default); private signing keys do not belong in this repository. An instance may map the existing secret names and Secrets Store via `secretNames` and `secretsStoreName`. An existing Android deployment can add its own `instance-assets.local/.well-known/assetlinks.json`.

Cloudflare remote deployment and live bank enrollment must be verified by each operator against an isolated instance; passing local tests does not establish that their credentials or DNS are configured.

## License

MIT (see [LICENSE](LICENSE)). Third-party assets retain their own licenses. Brand names identify merchants, not product affiliation or endorsement. No personal-instance source history is included.
