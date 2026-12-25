# Changelog

## Unreleased

## [1.1.2] - 2026-12-25

- Fix household TOML compilation in the Cloudflare Worker bundle and verify the actual Worker entry without credentials.

## [1.1.1] - 2026-12-25

- Apply analytics exclusion immediately in the editor and persist it together with other payment changes on Save; failed saves keep the draft.

## [1.1.0] - 2026-12-25

- Exclude individual payments from analytics, budgets and forecasts in the web or Android payment details; restore them at any time without changing bank history, balances or the payment category.
- Add one independent D1 migration for exclusions and Android cache invalidation.

## [1.0.1] - 2026-12-24

- Hide zero-value bank API authorizations from payments and reports without deleting bank records or hiding nonzero pending payments.

## [1.0.0] - 2026-12-23

- Initial public self-hostable source: web and Android clients, household budgeting, bank feeds, custom merchant rules, OAuth-protected MCP and dynamic solo/multi-member rosters.
- Cloudflare deployment, provider credential and MCP onboarding guides.
- Release candidate tooling, private vulnerability reporting guidance and upgrade/rollback procedure.
- Interactive setup, offline deployment doctor and guided Enable Banking consent renewal.
- CSV/OFX interchange and guarded, rehearsed D1 backup and recovery.
- Fixed-rate reporting currencies, time zones and per-member investment connections; canonical EUR accounting preserved.
- Fresh-database OAuth, MCP and Android round-trip verification; corrected session-cookie expiry.

Validation: fresh local database, OAuth and MCP integration, Android emulator login and payment editing, signed update download, and a standalone test build installed on a physical Pixel. A dedicated live Cloudflare deployment with real Access and the complete in-app upgrade with session retention have not yet been verified. This is a source release; self-hosters build and sign Android for their own instance.

Release notes use dated version headings.
