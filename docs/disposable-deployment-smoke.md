# Disposable deployment smoke test

Run this on a newly provisioned test instance, never a household ledger or production hostname. This is the release gate for real Cloudflare deployment, browser sign-in, MCP and the native app. Local unit tests and the fictional web demo do not prove live Access, D1, KV, TLS or App Links configuration.

## Create a test instance

1. Use an isolated Cloudflare test account and a dedicated HTTPS custom hostname beginning with `finance-e2e-`. Check current [Workers](https://developers.cloudflare.com/workers/platform/pricing/) and [D1](https://developers.cloudflare.com/d1/platform/pricing/) pricing and quotas before provisioning. Do not enable paid products just to run this test.
2. Follow the [self-hosting guide](self-hosting.md) with newly created D1 and OAuth/release KV namespaces, a unique Worker name, a separate Access SaaS application and test identity, and distinct Secrets Store entries. All bank feed flags, automatic bank connectors and signed adapters must remain off. Keep the test account, API token, OIDC credentials and key material separate from any production deployment.
3. Configure only this fictional household in `dashboard/members.local.toml`:

   ```toml
   joint = false

   [[members]]
   id = "smoke"
   label = "Smoke test"
   ```

4. Use the same new test hostname and a unique package ID beginning `org.familyfinance.smoke.` in the deployment profile and [Android build environment](../android/README.md). Create a new disposable signing key. Build the initial APK, generate its App Links association, deploy the Worker, then sign in as the test identity to initialize the household. Do not reuse a real app package or signing key.
5. Apply the SQL from the following command only to the newly created test D1 database:

   ```sh
   cd dashboard
   bun run import:sql ../examples/smoke-transaction.json > /tmp/finance-smoke-import.sql
   ```

   Verify that the ledger contains exactly one payment of €12.34 to Finance smoke fixture, and no bank feeds, edits or deleted payments.
6. Build a newer APK with an incremented version code, same disposable key and package. Publish it using the Android guide exclusively to the new test release KV namespace. Keep the previous APK to exercise an update.

## Run the browser and protocol smoke

Use a computer with a visible Chromium browser installed, dependencies installed, and the disposable instance's TLS certificate trusted normally. In `dashboard/`:

```sh
FINANCE_SMOKE_ORIGIN=https://finance-e2e-unique.YOUR_TEST_DOMAIN \
FINANCE_SMOKE_CONFIRM=https://finance-e2e-unique.YOUR_TEST_DOMAIN \
bun scripts/smoke-deployment.ts
```

Set `CHROMIUM_PATH` if Playwright cannot locate Chromium. Complete test identity login and the two OAuth consent screens in the browser. The script checks anonymous access, OAuth discovery, client registration and PKCE exchange, a real web Payments render, MCP discovery and QuickJS tool execution, Android API read and scope denial, then changes the one synthetic category and verifies it on both MCP and web. It restores the original category in a finally block. It also checks an authenticated APK download against the manifest hash. Before write consent, it refuses to continue unless the original ledger is exactly the seeded one-row fixture.

If interrupted during a write, inspect the isolated test instance and remove the one category override before running again. Never point the script at an existing household.

## Verify on Android

Use a disposable emulator or test device, not a personal phone. Install the original signed APK. Record Android version, package, APK SHA-256 and source commit.

- Open the app and use its normal browser sign-in. Confirm the verified HTTPS App Link returns to the app and does not need a manually constructed callback. Check the initial payment and member displays; background and reopen the app to check session persistence.
- Edit the fixture category in Android, refresh the signed-in web dashboard, and read it with an independently authorized MCP client. Confirm the category matches. Restore the original category and verify both clients.
- Trigger the in-app update, verify the publisher certificate matches, accept Android's own installation prompt, confirm the installed version increased and the app remains signed in with the same ledger on cold launch.
- Check that a mismatched or unavailable release is rejected by the client; do not publish a real user's incorrect release to test this.

Report which checks actually passed, which were skipped and why. No real Access consent, bank connection, device update or live deployment is implied by the SQLite and protocol integration test.

For CI, `cd dashboard && bun test worker/auth.test.ts worker/oauth-roundtrip.test.ts` exercises all current database migrations with one fictional transaction, real OIDC callback validation (external IdP simulated), dynamic client registration, consent, PKCE, MCP and Android API read/edit/release paths. It does not authenticate to Cloudflare or install an APK.

After verifying, remove the named disposable resources with the test account's normal cleanup procedure. Keep any evidence free of credentials, OAuth tokens, personal information or production data.
