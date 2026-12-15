#!/usr/bin/env bash
# Sign a release without putting credentials in arguments, Git, or output.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
unsigned=${1:?"Pass the unsigned release APK"}
output=${2:?"Pass the signed output path"}
: "${LEDGER_KEYSTORE:?Path to the encrypted release keystore}"
: "${LEDGER_PASSWORD_FILE:?Path to a file with the keystore password}"
: "${ANDROID_HOME:?Path to the Android SDK}"
bt="$ANDROID_HOME/build-tools/35.0.0"
test -f "$unsigned" && test -f "$LEDGER_KEYSTORE" && test -f "$LEDGER_PASSWORD_FILE"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"$bt/zipalign" -f -P 16 4 "$unsigned" "$tmp/aligned.apk"
"$bt/apksigner" sign --ks-type PKCS12 --ks "$LEDGER_KEYSTORE" --ks-key-alias ledger-release \
  --ks-pass "file:$LEDGER_PASSWORD_FILE" --out "$tmp/signed.apk" "$tmp/aligned.apk"
"$bt/zipalign" -c -P 16 4 "$tmp/signed.apk"
"$bt/apksigner" verify --verbose --print-certs "$tmp/signed.apk" | tee "$tmp/cert.txt"
observed=$(awk '/Signer #1 certificate SHA-256 digest:/ {print $NF; exit}' "$tmp/cert.txt")
expected=$(tr -d '\r\n' < "$root/android/release-certificate.sha256")
[[ "$observed" == "$expected" ]] || { echo "Wrong signing certificate; this APK cannot update Ledger" >&2; exit 1; }
permissions=$("$bt/aapt" dump permissions "$tmp/signed.apk")
if grep -q 'android.permission.INTERNET' <<<"$permissions"; then echo "APK requests network access" >&2; exit 1; fi
mkdir -p "$(dirname "$output")"
install -m 0644 "$tmp/signed.apk" "$output"
