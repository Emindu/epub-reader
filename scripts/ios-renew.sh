#!/usr/bin/env bash
# Weekly iPhone renewal for a free Apple account (its signatures last 7 days).
# Re-signs the app you already built with a fresh profile and reinstalls it:
# no rebuild, ~30 s, and the app's data on the phone is kept.
#
#   scripts/ios-renew.sh            # re-sign the last build + install
#   scripts/ios-renew.sh --build    # full rebuild first (after code changes)
#
# Run it in your own Terminal (signing needs your login keychain).
# If the profile has expired, the script opens Xcode: pick your iPhone, press ⌘B
# once (the "PhaseScriptExecution failed" error there is expected), run again.
set -euo pipefail

BUNDLE_ID="com.emindu.read"
DEVICE="${READ_IPHONE_UDID:-00008101-000554D01E12001E}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IPA="$ROOT/src-tauri/gen/apple/build/arm64/Read.ipa"
XCODEPROJ="$ROOT/src-tauri/gen/apple/tauri-app.xcodeproj"
PROFILES="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"

if [ "${1:-}" = "--build" ]; then
  echo "==> Building (a few minutes)"
  (cd "$ROOT" && npm run tauri ios build -- --export-method debugging)
fi
[ -f "$IPA" ] || { echo "No build at $IPA — run: scripts/ios-renew.sh --build" >&2; exit 1; }

# The newest-expiring profile for this app.
best="" best_exp=0
for f in "$PROFILES"/*.mobileprovision; do
  [ -e "$f" ] || continue
  plist="$(security cms -D -i "$f" 2>/dev/null)" || continue
  id="$(plutil -extract Entitlements.application-identifier raw -o - - <<<"$plist" 2>/dev/null || true)"
  [ "${id#*.}" = "$BUNDLE_ID" ] || continue
  exp="$(plutil -extract ExpirationDate raw -o - - <<<"$plist")"
  exp_s="$(date -j -u -f "%Y-%m-%dT%H:%M:%SZ" "$exp" +%s)"
  if [ "$exp_s" -gt "$best_exp" ]; then best="$f"; best_exp="$exp_s"; fi
done

now="$(date +%s)"
if [ -z "$best" ] || [ $((best_exp - now)) -lt 43200 ]; then
  echo "The signing profile for $BUNDLE_ID has expired (or ends within 12 h)."
  echo "Xcode is opening: choose your iPhone at the top, press ⌘B once, then run this again."
  open "$XCODEPROJ"
  exit 2
fi
echo "==> Profile valid until $(date -r "$best_exp" '+%a %d %b %H:%M')"

# The certificate the profile was made for → the matching signing identity.
cert_sha1="$(security cms -D -i "$best" | plutil -extract DeveloperCertificates.0 raw -o - - \
  | base64 -d | shasum -a 1 | awk '{print toupper($1)}')"
security find-identity -v -p codesigning | grep -q "$cert_sha1" \
  || { echo "The profile's certificate isn't in your keychain. Press ⌘B in Xcode once, then run again." >&2; exit 1; }

work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
(cd "$work" && unzip -q "$IPA")
app="$work/Payload/Read.app"
codesign -d --entitlements - --xml "$app" > "$work/ent.plist" 2>/dev/null
cp "$best" "$app/embedded.mobileprovision"

echo "==> Re-signing"
codesign --force --sign "$cert_sha1" --entitlements "$work/ent.plist" --generate-entitlement-der "$app"
codesign --verify --strict "$app"

echo "==> Installing on the iPhone (keep it unlocked and connected)"
xcrun devicectl device install app --device "$DEVICE" "$app" | tail -1
echo "Done. Next renewal before $(date -r "$best_exp" '+%a %d %b')."
