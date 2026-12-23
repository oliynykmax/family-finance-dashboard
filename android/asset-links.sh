#!/usr/bin/env bash
# Output the Digital Asset Links association for a signed APK. Redirect to a local file.
set -euo pipefail
if [[ $# != 1 || ! -f "$1" ]]; then echo "Usage: $0 signed.apk" >&2; exit 2; fi
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
tools="$sdk/build-tools/36.0.0"
identity="${FINANCE_ANDROID_PACKAGE:-org.familyfinance.app}"
verified="$("$tools/apksigner" verify --print-certs "$1")"
mapfile -t signers < <(printf '%s\n' "$verified" | sed -n 's/^Signer #[0-9][0-9]* certificate SHA-256 digest: //p')
badging="$("$tools/aapt2" dump badging "$1")"
package_line="${badging%%$'\n'*}"
[[ "$package_line" == "package: name='$identity' "* && "${#signers[@]}" == 1 && "${signers[0]}" =~ ^[0-9a-f]{64}$ ]] || { echo "Unexpected APK package or signer." >&2; exit 2; }
fingerprint="$(printf '%s' "${signers[0]}" | sed 's/../&:/g;s/:$//' | tr '[:lower:]' '[:upper:]')"
printf '[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"%s","sha256_cert_fingerprints":["%s"]}}]\n' "$identity" "$fingerprint"
