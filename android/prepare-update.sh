#!/usr/bin/env bash
# Prepare release assets locally only. Never accesses a private signing key or uploads.
set -euo pipefail
export LC_ALL=C
if [[ $# != 2 || ! -f "$1" ]]; then
  echo "Usage: $0 signed.apk release-output-directory" >&2
  exit 2
fi
apk="$1"
output="$2"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
tools="$sdk/build-tools/36.0.0"
identity="${FINANCE_ANDROID_PACKAGE:-org.familyfinance.app}"
certificate="${FINANCE_ANDROID_CERTIFICATE:?Set the expected signing certificate SHA-256 digest}"
certificate="${certificate//:/}"
certificate="${certificate,,}"
[[ "$certificate" =~ ^[0-9a-f]{64}$ ]] || { echo "Invalid signing certificate digest." >&2; exit 2; }
badging="$("$tools/aapt2" dump badging "$apk")"
package_line="${badging%%$'\n'*}"
if [[ ! "$package_line" =~ ^package:\ name=\'([a-z0-9.]+)\'\ versionCode=\'([1-9][0-9]{0,9})\'\ versionName=\'([0-9]+(\.[0-9]+){1,3})\' ]]; then
  echo "Could not read the APK release version." >&2
  exit 1
fi
package="${BASH_REMATCH[1]}"
code="${BASH_REMATCH[2]}"
name="${BASH_REMATCH[3]}"
if [[ "$package" != "$identity" || "${#name}" -gt 24 ]] || (( code > 2100000000 )); then
  echo "APK is not a valid Family Finance release." >&2
  exit 1
fi
verified="$("$tools/apksigner" verify --print-certs "$apk")"
mapfile -t signers < <(printf '%s\n' "$verified" | sed -n 's/^Signer #[0-9][0-9]* certificate SHA-256 digest: //p')
if [[ "${#signers[@]}" -ne 1 || "${signers[0]}" != "$certificate" ]]; then
  echo "APK does not match the installed Family Finance signing certificate." >&2
  exit 1
fi
hash="$(sha256sum < "$apk")"
hash="${hash%% *}"
prefix="$output/family-finance/android"
mkdir -p "$prefix/$code"
asset="$prefix/$code/FamilyFinance-$hash.apk"
cp -- "$apk" "$asset"
# Do not leave a manifest behind if the input changed while copying.
copied_hash="$(sha256sum < "$asset")"
if [[ "${copied_hash%% *}" != "$hash" ]]; then
  rm -- "$asset"
  echo "APK changed while preparing release assets." >&2
  exit 1
fi
printf '{"packageName":"%s","versionCode":%s,"versionName":"%s","sha256":"%s"}\n' \
  "$package" "$code" "$name" "$hash" > "$prefix/latest.json"
printf '%s\n%s\n' "$asset" "$prefix/latest.json"
