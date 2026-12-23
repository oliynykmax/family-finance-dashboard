#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="${JAVA_HOME:+$JAVA_HOME/bin:}$PATH"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
tools="$sdk/build-tools/36.0.0"
jar="$sdk/platforms/android-36/android.jar"
compiler="${KOTLINC:-kotlinc}"
if ! compiler="$(command -v "$compiler")"; then
    echo "Install Kotlin/JVM 2.2.20 or set KOTLINC to its kotlinc executable." >&2
    exit 1
fi
compiler="$(readlink -f "$compiler")"
kotlin_lib="$(dirname "$compiler")/../lib"
stdlib="$kotlin_lib/kotlin-stdlib.jar"
annotations="$kotlin_lib/annotations-13.0.jar"
if [[ ! -f "$stdlib" || ! -f "$annotations" ]]; then
    echo "Kotlin standard library not found; point KOTLINC to the standalone compiler." >&2
    exit 1
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/dex" dist
: "${FINANCE_ANDROID_HOST:?Set the deployed hostname (without https://)}"
identity="${FINANCE_ANDROID_PACKAGE:-org.familyfinance.app}"
if [[ ! "$FINANCE_ANDROID_HOST" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
   [[ ! "$identity" =~ ^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$ ]]; then
    echo "Invalid Android hostname or package ID." >&2
    exit 2
fi
sed -e "s/__HOSTNAME__/$FINANCE_ANDROID_HOST/g" -e "s/__APPLICATION_ID__/$identity/g" AndroidManifest.xml > "$work/AndroidManifest.xml"
cat > "$work/BuildProfile.kt" <<EOF
package org.familyfinance.app
internal object BuildProfile {
    const val ORIGIN = "https://$FINANCE_ANDROID_HOST"
    const val PACKAGE_NAME = "$identity"
}
EOF
"$tools/aapt2" compile --dir res -o "$work/resources.zip"
"$tools/aapt2" link -I "$jar" --manifest "$work/AndroidManifest.xml" -A licenses -o "$work/base.apk" "$work/resources.zip"
if [[ -n "$(find src -type f -name '*.java' -print -quit)" ]]; then
    echo "Android application sources must be Kotlin." >&2
    exit 1
fi
mapfile -d '' -t sources < <(find src -type f -name '*.kt' -print0 | sort -z)
"$compiler" -jvm-target 17 -no-stdlib -no-reflect -classpath "$jar:$stdlib" -d "$work/app.jar" "${sources[@]}" "$work/BuildProfile.kt"
java -cp "$tools/lib/d8.jar" com.android.tools.r8.R8 --release --no-data-resources \
    --min-api 26 --lib "$jar" --lib "$annotations" --pg-conf kotlin-runtime.pro --output "$work/dex" "$work/app.jar" "$stdlib"
(cd "$work/dex";zip -q "$work/base.apk" classes*.dex)
"$tools/zipalign" -f -p 4 "$work/base.apk" "$work/aligned.apk"
: "${FINANCE_ANDROID_KEYSTORE:?Set the signing keystore path}"
: "${FINANCE_ANDROID_PASSFILE:?Set the signing password file path}"
"$tools/apksigner" sign --ks "$FINANCE_ANDROID_KEYSTORE" --ks-pass "file:$FINANCE_ANDROID_PASSFILE" --out dist/FamilyFinance.apk "$work/aligned.apk"
"$tools/apksigner" verify --verbose --print-certs dist/FamilyFinance.apk
wc -c dist/FamilyFinance.apk
