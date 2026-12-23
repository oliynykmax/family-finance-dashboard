# Finance Dashboard for Android

Native Kotlin client for your self-hosted dashboard, Android 8+. Analytics, payments, editing, merchant logos, budgets, net worth and offline summaries. Sign in through the browser; encrypted local storage keeps your session on-device.

## Build and install

Install JDK 21, [Kotlin/JVM 2.2.20](https://github.com/JetBrains/kotlin/releases/tag/v2.2.20), Android SDK platform 36 and Build Tools 36.0.0. Put Kotlin on PATH or set `KOTLINC`; set `ANDROID_HOME` if needed.

Create and retain your own signing keystore and local password file. Set environment variables before building:

```sh
export FINANCE_ANDROID_HOST=finance.example.com
export FINANCE_ANDROID_PACKAGE=org.familyfinance.app
export FINANCE_ANDROID_KEYSTORE=/path/to/private.keystore
export FINANCE_ANDROID_PASSFILE=/path/to/password-file
./build.sh
```

Set `hostname` and `androidPackage` to the same values in `dashboard/instance.local.json`. Generate the public HTTPS App Link association from the signed APK:

```sh
mkdir -p ../dashboard/instance-assets.local/.well-known
./asset-links.sh dist/FamilyFinance.apk > ../dashboard/instance-assets.local/.well-known/assetlinks.json
```

Deploy the dashboard following [the self-hosting guide](../docs/self-hosting.md), then install `dist/FamilyFinance.apk`. Complete browser sign-in and verify Android opens the app again. Ledger members come from the dashboard, not the APK.

Do not commit private keys, passwords, APKs or financial data. Keep the same package and signing key for app updates.

## Optional in-app updates

Use the instance's Android release KV namespace. Increment `versionCode` and `versionName` in the manifest, rebuild with the same signing key, and set:

- `FINANCE_ANDROID_CERTIFICATE`: expected SHA-256 signing certificate digest, from your original signed APK (`apksigner verify --print-certs`).
- `CLOUDFLARE_ACCOUNT_ID`, `FINANCE_ANDROID_RELEASES_NAMESPACE`: your account and namespace IDs.
- `FINANCE_CLOUDFLARE_API_TOKEN`: scoped credential for this KV namespace.

Run `./publish-update.sh dist/FamilyFinance.apk`. It validates package and certificate, verifies that anonymous requests cannot download APKs, uploads the content-addressed APK, then publishes metadata. The app verifies the download and asks before installing.

## Test

From the repository root with dashboard dependencies installed, run `bun test android/test/queries.test.mjs`. Build and sign a disposable instance for device testing; verify sign-in, member selection, payment editing, budgeting and offline relaunch using fictional data. [Projection benchmark](test/PaymentProjectionBench.md).

Fonts, Lucide and Material Symbols licenses are in `licenses/`. Account brand marks identify their respective banks; the OP emblem is from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:OP_Financial_Group.svg).
