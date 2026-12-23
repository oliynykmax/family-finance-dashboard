#!/usr/bin/env bash
# Run locally for your own instance. The KV namespace is not public.
set -euo pipefail
if [[ $# != 1 || ! -f "$1" ]]; then
  echo "Usage: $0 signed.apk" >&2
  exit 2
fi
: "${FINANCE_ANDROID_RELEASES_NAMESPACE:?Set the Android release namespace ID}"
: "${FINANCE_ANDROID_HOST:?Set the deployed hostname}"
: "${CLOUDFLARE_ACCOUNT_ID:?Set the Cloudflare account ID}"
: "${FINANCE_CLOUDFLARE_API_TOKEN:?Supply your scoped Cloudflare credential}"
if [[ ! "$CLOUDFLARE_ACCOUNT_ID" =~ ^[0-9a-f]{32}$ || ! "$FINANCE_ANDROID_RELEASES_NAMESPACE" =~ ^[0-9a-f]{32}$ ]]; then
  echo "Invalid account or namespace ID." >&2
  exit 2
fi
umask 077
state="${XDG_STATE_HOME:-$HOME/.local/state}/family-finance-android"
mkdir -p "$state"
exec 9>"$state/publish.lock"
flock -n 9 || { echo "A release is already running on this machine." >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
bash "$(dirname "$0")/prepare-update.sh" "$1" "$work" >/dev/null
python3 - "$work" <<'PYTHON'
import json
import os
import pathlib
import sys
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

work = pathlib.Path(sys.argv[1])
latest = "family-finance/android/latest.json"
manifest = (work / latest).read_bytes()
version = json.loads(manifest)
code, sha = version["versionCode"], version["sha256"]
key = f"family-finance/android/{code}/FamilyFinance-{sha}.apk"
apk = (work / key).read_bytes()
if not 0 < len(apk) <= 2 * 1024 * 1024:
    sys.exit("APK exceeds the update endpoint limit.")
host = os.environ["FINANCE_ANDROID_HOST"]
if not __import__("re").fullmatch(r"[a-z0-9]+(?:[.-][a-z0-9]+)+", host):
    sys.exit("Invalid dashboard hostname.")
origin = "https://" + host
api = "https://api.cloudflare.com/client/v4/accounts/{}/storage/kv/namespaces/{}/values/".format(
    os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["FINANCE_ANDROID_RELEASES_NAMESPACE"]
)
auth = {"Authorization": "Bearer " + os.environ["FINANCE_CLOUDFLARE_API_TOKEN"]}

def kv(name, data=None):
    req = urllib.request.Request(api + urllib.parse.quote(name, safe=""), data, headers=auth.copy(), method="GET" if data is None else "PUT")
    if data is not None:
        req.add_header("Content-Type", "application/octet-stream")
    try:
        with urllib.request.urlopen(req, timeout=25) as response:
            result = response.read()
            if data is not None and not json.loads(result).get("success"):
                sys.exit("Storage write was rejected.")
            return result
    except urllib.error.HTTPError as error:
        if data is None and error.code == 404:
            return None
        sys.exit(f"Storage request failed: HTTP {error.code}.")

download = origin + "/android/releases/" + key.removeprefix("family-finance/android/")
check = subprocess.run(
    ["curl", "-sS", "--max-time", "15", "-o", "/dev/null", "-w", "%{http_code} %{redirect_url}", download],
    check=True, capture_output=True, text=True,
)
status, _, location = check.stdout.partition(" ")
redirect = urllib.parse.urlsplit(location)
if status != "302" or redirect.scheme != "https" or redirect.netloc != host or redirect.path != "/auth/login":
    sys.exit("APK route did not redirect to dashboard sign-in.")

previous = kv(latest)
if previous is not None:
    old = json.loads(previous)["versionCode"]
    if type(old) is not int or old > code or (old == code and previous != manifest):
        sys.exit("Use a higher version code; cannot replace a different release at the same version.")
stored = kv(key)
if stored is None:
    kv(key, apk)
    for attempt in range(14):
        stored = kv(key)
        if stored is not None:
            break
        if attempt != 13:
            time.sleep(5)
if stored != apk:
    sys.exit("Could not verify the stored APK; latest release was not changed.")
if previous != manifest:
    if kv(latest) != previous:
        sys.exit("Another release changed the manifest; retry from the designated release machine.")
    kv(latest, manifest)
for attempt in range(14):
    response = subprocess.run(
        ["curl", "-fsS", "--max-time", "10", "--max-filesize", "4096", origin + "/android/releases/latest.json"],
        capture_output=True,
    )
    if response.returncode == 0 and response.stdout == manifest:
        print(f"Published Android {version['versionName']}. APK requires dashboard sign-in: {download}")
        break
    if attempt != 13:
        time.sleep(5)
else:
    sys.exit("Stored release has not reached the live endpoint. Verify before announcing.")
PYTHON
