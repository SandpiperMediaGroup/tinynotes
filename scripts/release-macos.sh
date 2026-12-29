#!/bin/sh
# Build, sign, notarize and staple the universal Mac release, following docs/RELEASING.md.
#
#   SIGNING_IDENTITY="Developer ID Application: Name (TEAMID)" \
#   NOTARY_PROFILE=my-notary-profile \
#   scripts/release-macos.sh
#
# Run it on a Mac from a clean checkout of the commit you will tag. It writes everything to
# dist/$VERSION. If it stops while waiting for Apple, run it again: it reuses the saved
# submission IDs instead of submitting again.
set -eu

fail() { printf 'release-macos: %s\n' "$*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

[ "$(uname -s)" = Darwin ] || fail "run this on a Mac"
: "${SIGNING_IDENTITY:?set SIGNING_IDENTITY to your Developer ID Application identity}"
: "${NOTARY_PROFILE:?set NOTARY_PROFILE to your notarytool keychain profile}"

cd "$(git rev-parse --show-toplevel)"

VERSION=$(python3 -c 'import json; print(json.load(open("tauri.conf.json"))["version"])')
CARGO_VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -n 1)
LOCK_VERSION=$(awk '/^name = "tinynotes"$/ { getline; gsub(/version = |"/, ""); print; exit }' Cargo.lock)
echo "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail "tauri.conf.json version is not MAJOR.MINOR.PATCH: $VERSION"
[ "$VERSION" = "$CARGO_VERSION" ] && [ "$VERSION" = "$LOCK_VERSION" ] ||
  fail "versions differ: tauri.conf.json $VERSION, Cargo.toml $CARGO_VERSION, Cargo.lock $LOCK_VERSION"

[ -z "$(git status --porcelain)" ] || fail "the checkout has uncommitted or untracked files; commit or stash them first"
COMMIT=$(git rev-parse HEAD)

DIST="dist/$VERSION"
APP="$DIST/TinyNotes.app"
ZIP="TinyNotes-$VERSION-universal-macos.zip"
DMG="TinyNotes-$VERSION-universal-macos.dmg"
UPDATE="TinyNotes-$VERSION-universal-macos.app.tar.gz"

if [ -f "$DIST/source-commit.txt" ] && [ "$(cat "$DIST/source-commit.txt")" != "$COMMIT" ]; then
  fail "$DIST was built from $(cat "$DIST/source-commit.txt"), not $COMMIT. A changed build needs a new version."
fi

# In-app updates need the shared update key (docs/RELEASING.md, "Update key"). Check it now
# rather than after notarizing.
UPDATE_KEY="${TAURI_SIGNING_PRIVATE_KEY_PATH:-$HOME/.tauri/sandpiper-updates.key}"
python3 -c 'import json,sys; sys.exit(0 if json.load(open("tauri.conf.json"))["plugins"]["updater"]["pubkey"].strip() else 1)' ||
  fail "plugins.updater.pubkey in tauri.conf.json is empty; set up the update key first (docs/RELEASING.md)"
[ -f "$UPDATE_KEY" ] || fail "no update key at $UPDATE_KEY (docs/RELEASING.md, \"Update key\")"

security find-identity -v -p codesigning | grep -Fq "$SIGNING_IDENTITY" ||
  fail "no valid signing identity named \"$SIGNING_IDENTITY\" (see: security find-identity -v -p codesigning)"
xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null ||
  fail "notarytool profile \"$NOTARY_PROFILE\" does not work (create it with: xcrun notarytool store-credentials)"

# Waits for a submission whose receipt is $1, writes the result to $2, and requires Accepted.
notarize_wait() {
  id=$(plutil -extract id raw -o - "$1") || fail "no submission id in $1"
  echo "Waiting for Apple on submission $id"
  xcrun notarytool wait "$id" --keychain-profile "$NOTARY_PROFILE" --output-format json > "$2" || true
  status=$(plutil -extract status raw -o - "$2" 2>/dev/null || echo unknown)
  if [ "$status" != Accepted ]; then
    echo "Notarization status: $status. Apple's log:" >&2
    xcrun notarytool log "$id" --keychain-profile "$NOTARY_PROFILE" >&2 || true
    fail "notarization was not accepted. If it was only interrupted, run this script again to keep waiting."
  fi
}

if [ ! -d "$APP" ]; then
  step "Checks"
  cargo test --locked

  step "Building the universal app"
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  cargo tauri build --target universal-apple-darwin --bundles app --ci -- --locked

  step "Building the speech helper"
  cargo build --release --locked --manifest-path speech/Cargo.toml --target aarch64-apple-darwin

  step "Signing $APP"
  mkdir -p "$DIST"
  echo "$COMMIT" > "$DIST/source-commit.txt"
  ditto target/universal-apple-darwin/release/bundle/macos/TinyNotes.app "$APP"
  # The speech helper goes inside before the app is signed. Its engine has no Intel build, so on an
  # Intel Mac it doesn't start and TinyNotes offers no transcripts.
  cp speech/target/aarch64-apple-darwin/release/tinynotes-speech "$APP/Contents/MacOS/"
  codesign --force --options runtime --timestamp --sign "$SIGNING_IDENTITY" "$APP/Contents/MacOS/tinynotes-speech"
  codesign --force --options runtime --timestamp --entitlements entitlements.plist --sign "$SIGNING_IDENTITY" "$APP"
fi
codesign --verify --deep --strict "$APP"
codesign -dv --verbose=4 "$APP" 2>&1 | grep -E '^(Identifier|Authority|TeamIdentifier|Runtime Version|Timestamp)='
archs=$(lipo -archs "$APP/Contents/MacOS/tinynotes")
case "$archs" in *x86_64*arm64*|*arm64*x86_64*) echo "Architectures: $archs" ;; *) fail "expected a universal binary, got: $archs" ;; esac

for f in LICENSE.txt LICENSE-EXCEPTION.md THIRD-PARTY-NOTICES.txt; do
  [ -f "$APP/Contents/Resources/$f" ] || fail "$f is missing from the app"
done
"$APP/Contents/MacOS/tinynotes-speech" --check || [ "$(uname -m)" = x86_64 ] || fail "the speech helper does not start"

step "MCP check against the packaged binary"
python3 scripts/mcp-smoke.py "$APP/Contents/MacOS/tinynotes"

step "Notarizing the app"
if [ ! -f "$DIST/submission.json" ]; then
  rm -f "$DIST/notary-upload.zip"
  ditto -c -k --keepParent "$APP" "$DIST/notary-upload.zip"
  xcrun notarytool submit "$DIST/notary-upload.zip" --keychain-profile "$NOTARY_PROFILE" \
    --output-format json > "$DIST/submission.json"
fi
notarize_wait "$DIST/submission.json" "$DIST/result.json"
xcrun stapler staple "$APP"
xcrun stapler validate "$APP"
codesign --verify --deep --strict "$APP"
spctl --assess --type execute --verbose=2 "$APP"
rm -f "$DIST/$ZIP"
ditto -c -k --keepParent "$APP" "$DIST/$ZIP"

step "Building, signing and notarizing the DMG"
if [ ! -f "$DIST/dmg-submission.json" ]; then
  rm -rf "${DIST:?}/dmg-stage" "${DIST:?}/$DMG"
  mkdir "$DIST/dmg-stage"
  ditto "$APP" "$DIST/dmg-stage/TinyNotes.app"
  ln -s /Applications "$DIST/dmg-stage/Applications"
  hdiutil create -srcfolder "$DIST/dmg-stage" -volname TinyNotes -fs HFS+ -format UDZO "$DIST/$DMG"
  codesign --timestamp --sign "$SIGNING_IDENTITY" "$DIST/$DMG"
  xcrun notarytool submit "$DIST/$DMG" --keychain-profile "$NOTARY_PROFILE" \
    --output-format json > "$DIST/dmg-submission.json"
fi
notarize_wait "$DIST/dmg-submission.json" "$DIST/dmg-result.json"
xcrun stapler staple "$DIST/$DMG"
xcrun stapler validate "$DIST/$DMG"
codesign --verify --strict "$DIST/$DMG"
hdiutil verify "$DIST/$DMG"
spctl --assess --type open --context context:primary-signature --verbose=2 "$DIST/$DMG"

step "Checking the final downloads"
check=$(mktemp -d)
ditto -x -k "$DIST/$ZIP" "$check/zip"
codesign --verify --deep --strict "$check/zip/TinyNotes.app"
xcrun stapler validate "$check/zip/TinyNotes.app"
spctl --assess --type execute --verbose=2 "$check/zip/TinyNotes.app"
mkdir "$check/dmg"
hdiutil attach -readonly -nobrowse -mountpoint "$check/dmg" "$DIST/$DMG" >/dev/null
dmg_ok=1
codesign --verify --deep --strict "$check/dmg/TinyNotes.app" || dmg_ok=0
[ "$(readlink "$check/dmg/Applications")" = /Applications ] || dmg_ok=0
hdiutil detach "$check/dmg" >/dev/null
[ "$dmg_ok" = 1 ] || fail "the mounted DMG is missing a signed app or the Applications link"
rm -rf "$check"

step "Signing the in-app update"
# The updater replaces the app with this archive of the stapled app, after checking its signature.
rm -f "$DIST/$UPDATE" "$DIST/$UPDATE.sig" "$DIST/latest.json"
COPYFILE_DISABLE=1 tar -C "$DIST" -czf "$DIST/$UPDATE" TinyNotes.app
notes=""
[ -f "docs/releases/v$VERSION.md" ] && notes="--notes docs/releases/v$VERSION.md"
# shellcheck disable=SC2086
TAURI_SIGNING_PRIVATE_KEY_PATH="$UPDATE_KEY" python3 scripts/updater-manifest.py --sign --version "$VERSION" \
  --asset "$DIST/$UPDATE" --platforms darwin-aarch64,darwin-x86_64 --manifest "$DIST/latest.json" $notes

(cd "$DIST" && shasum -a 256 "$ZIP" "$DMG" "$UPDATE" > SHA256SUMS.txt)

step "Done"
cat <<EOF
Built from $COMMIT. Upload these from $DIST:
  $DMG
  $ZIP
  $UPDATE
  latest.json (the Windows build adds itself to this file; see docs/RELEASING.md)
  SHA256SUMS.txt (add the Windows lines from SHA256SUMS-windows.txt if you have them)

Open $APP once for a quick look before publishing. Keep the submission receipts; never upload
notary-upload.zip. Next: tag v$VERSION at $COMMIT and publish the release (docs/RELEASING.md).
EOF
