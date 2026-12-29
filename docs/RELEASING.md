# Releases

Use semantic versions in `Cargo.toml`, the root `tinynotes` package in `Cargo.lock`, and
`tauri.conf.json`. Keep all three identical. Use a patch release for fixes, a minor release
for features, and a major release for breaking compatibility once the project reaches 1.0.
Before 1.0, document any compatibility changes explicitly in each minor release.

Create an annotated `vMAJOR.MINOR.PATCH` tag at the exact clean commit used to build the assets.
Never move a published tag or replace published binaries: changed builds need a new version.
A missing platform may be added to an existing release when built from its exact unchanged
tagged commit. Keep existing binaries intact, extend `SHA256SUMS.txt` with the new artifacts,
and update release notes and download links to reflect the added platform.
The update check compares semantic version precedence against GitHub's latest stable release;
build metadata alone does not count as a newer version. Drafts and prereleases are ignored.

Publish only the platforms actually built and verified. When a release omits a platform,
link to its last available build in the notes and keep README download links accurate.
Do not rename or reupload an older platform binary as a new version.

`THIRD-PARTY-NOTICES.txt` credits everyone whose code is in the downloads. Run `python3 scripts/credits.py`
after changing a dependency; CI fails when it's out of date. The Mac app and the Windows installer carry it
through `bundle.resources` in `tauri.conf.json`, and the portable ZIP gets its own copy.

## Cutting a release

1. Merge everything for the release into `main`, with the same version in `Cargo.toml`,
   `Cargo.lock` and `tauri.conf.json`, and release notes in `docs/releases/vVERSION.md`.
2. Build the Mac downloads on a Mac from a clean checkout of that `main` commit with
   `scripts/release-macos.sh` (below). It refuses a dirty checkout and records the commit.
3. Build the Windows downloads from the same commit, with the workflow or on a Windows PC (below).
4. Tag that commit and push the tag:
   `git tag -a vVERSION -m "TinyNotes VERSION" COMMIT && git push origin vVERSION`.
5. Make a draft GitHub Release from the tag, paste the release notes, attach the downloads,
   the Mac update archive and `latest.json`, and the combined `SHA256SUMS.txt`.
6. Sign the Windows update and add it to `latest.json` on the draft ("Signing the Windows update"
   below). Check GitHub's digests, then publish.

The repository must be public before the first release: the in-app update check and the download
links read the latest release without signing in.

## In-app updates

About → Check for updates → Download and restart installs a new version in place. The app reads
`latest.json` from its newest GitHub release (`plugins.updater.endpoints` in `tauri.conf.json`)
and installs a download only when it's signed with Sandpiper's update key, whose public half is
`plugins.updater.pubkey`. TinyTasks and TinyNotes share this key and these steps, and
`scripts/updater-manifest.py` is the same file in both repositories. Updates reach people from
the first release that includes the updater; anyone on an older version downloads once by hand.

Every release attaches, besides the usual downloads:

- `TinyNotes-VERSION-universal-macos.app.tar.gz`: the stapled Mac app, which the updater unpacks.
- The Windows `TinyNotes-VERSION-windows-x64-setup.exe`, which the updater runs in passive mode.
- `latest.json`: the version, release notes, and each platform's download URL and signature.

Never upload the `.sig` files or the private key; the signatures are inside `latest.json`.

### Update key (one time)

The private key signs every update. Anyone holding it can ship an update to every user, and if
it's lost, installed copies can never update themselves again (people would have to download a
build with a new public key by hand). Keep it in a password manager and on the release machines
only, never in a repository.

1. On the Mac, create the key with a password:
   `npx --yes @tauri-apps/cli@2.13.0 signer generate -w ~/.tauri/sandpiper-updates.key`
2. Save the password in the login keychain so `release-macos.sh` can sign without asking:
   `security add-generic-password -a "$USER" -s sandpiper-updates -w`
3. Save `~/.tauri/sandpiper-updates.key` and its password in the password manager.
4. On the Windows PC, put the same file at `%USERPROFILE%\.tauri\sandpiper-updates.key`. The
   script asks for the password, or reads `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
5. Put the public key (`~/.tauri/sandpiper-updates.key.pub`, one line) in `plugins.updater.pubkey`
   of `tauri.conf.json` in both TinyTasks and TinyNotes, and merge that before the next release.

Until the public key is set, Download opens the download page instead, and `release-macos.sh`
stops before building.

### Signing the Windows update

After building the NSIS installer (below), from the release commit's checkout, with the Mac
release's draft already on GitHub:

```powershell
$v = 'VERSION'
gh release download "v$v" -p latest.json -D dist --clobber
copy target\x86_64-pc-windows-msvc\release\bundle\nsis\*-setup.exe "dist\TinyNotes-$v-windows-x64-setup.exe"
python scripts\updater-manifest.py --sign --version $v --asset "dist\TinyNotes-$v-windows-x64-setup.exe" `
  --platforms windows-x86_64 --manifest dist\latest.json --notes "docs\releases\v$v.md"
gh release upload "v$v" "dist\TinyNotes-$v-windows-x64-setup.exe" dist\latest.json --clobber
```

Sign the exact installer you upload. Before publishing, open `latest.json` on the draft and check
it lists `darwin-aarch64`, `darwin-x86_64` and `windows-x86_64`, each pointing at this version.
After publishing, an older copy's About → Check for updates should offer it.

## Windows releases

The **Windows release artifacts** GitHub Actions workflow accepts an exact `source_ref`
commit or tag. It builds and checks the installer and portable ZIP on a hosted Windows runner,
then retains them as an Actions artifact with checksums and the resolved source commit.
It does not publish a release. Download the artifact, verify its source and digests, and
combine its Windows checksum entries with the final Mac entries before publishing both platforms.

When Actions can't run, build on a Windows PC instead.
Use a clean checkout on Windows with the Rust MSVC toolchain and Tauri prerequisites installed.
Run the checks described in the README. Build the committed version with the pinned Tauri CLI:

```powershell
$env:CARGO_BUILD_JOBS = '2'
$env:CARGO_TARGET_DIR = Join-Path $PWD 'target'
powershell -ExecutionPolicy Bypass -File scripts/windows-speech.ps1
npx --yes @tauri-apps/cli@2.12.4 build --ci --config tauri.speech.conf.json --bundles nsis --target x86_64-pc-windows-msvc -- --locked
```

`windows-speech.ps1` builds the speech helper and puts Microsoft's Visual C++ runtime files beside it.
Without them, transcripts don't work on a PC that lacks that runtime.

Use a separate target directory if the development app is running. The NSIS installer is under
`target/x86_64-pc-windows-msvc/release/bundle/nsis`. Also offer a portable ZIP containing the
release `tinynotes.exe`, `tinynotes-speech.exe` (transcripts; it must sit beside the app), the DLLs from `speech/bin`, `LICENSE` (as `LICENSE.txt`), `LICENSE-EXCEPTION.md`, `THIRD-PARTY-NOTICES.txt`, and brief installation/MCP instructions. The installer
downloads WebView2 when needed; portable users need the WebView2 runtime already installed.

Inspect executable architecture and version, exercise MCP against the exact packaged binary
with isolated state, and compare the executable extracted from the portable ZIP. Generate
`SHA256SUMS.txt` over the final installer and ZIP. Verify GitHub's uploaded asset digests match
before publishing the draft release. State whether binaries are signed and identify any native
desktop testing limitations. Never run the installer against the development installation as a test.

## Mac releases from a development Mac

`scripts/release-macos.sh` runs every step in this section, checks each result, and stops on the
first problem. Run it again after an interruption: it keeps waiting on the saved submission IDs.

```sh
SIGNING_IDENTITY="Developer ID Application: Name (TEAMID)" NOTARY_PROFILE=profile-name \
  scripts/release-macos.sh
```

The steps it follows:

Use a clean, committed checkout with matching versions in `Cargo.toml`, `Cargo.lock`, and
`tauri.conf.json`. Install Xcode, Rust, Tauri CLI 2, and both `aarch64-apple-darwin` and
`x86_64-apple-darwin` Rust targets. The login keychain must contain a Developer ID Application
certificate and an existing `notarytool` credential profile for the same developer team.
The profile name is local: it does not determine the app's identity.

Run the Rust, MCP, and UI checks described in the README before preparing a release.
Build from the commit that will be tagged:

```sh
cargo tauri build --target universal-apple-darwin --bundles app --ci -- --offline
```

Set `SIGNING_IDENTITY` to your Developer ID Application identity and `NOTARY_PROFILE` to
your existing Keychain profile. Never put passwords or private keys in the repository.
Set `VERSION` to the app version and use a new `dist/$VERSION` directory for each release:

```sh
mkdir -p "dist/$VERSION"
ditto target/universal-apple-darwin/release/bundle/macos/TinyNotes.app "dist/$VERSION/TinyNotes.app"
cargo build --release --locked --manifest-path speech/Cargo.toml --target aarch64-apple-darwin
cp speech/target/aarch64-apple-darwin/release/tinynotes-speech "dist/$VERSION/TinyNotes.app/Contents/MacOS/"
codesign --force --options runtime --timestamp --sign "$SIGNING_IDENTITY" "dist/$VERSION/TinyNotes.app/Contents/MacOS/tinynotes-speech"
codesign --force --options runtime --timestamp --entitlements entitlements.plist --sign "$SIGNING_IDENTITY" "dist/$VERSION/TinyNotes.app"
codesign --verify --deep --strict "dist/$VERSION/TinyNotes.app"
codesign -dv --verbose=4 "dist/$VERSION/TinyNotes.app"
lipo -archs "dist/$VERSION/TinyNotes.app/Contents/MacOS/tinynotes"
ditto -c -k --keepParent "dist/$VERSION/TinyNotes.app" "dist/$VERSION/notary-upload.zip"
xcrun notarytool submit "dist/$VERSION/notary-upload.zip" --keychain-profile "$NOTARY_PROFILE" \
  --output-format json > "dist/$VERSION/submission.json"
```

Keep the submission receipt. Read its `id` into `SUBMISSION_ID`, then wait for that submission;
if interrupted, resume waiting for the same ID rather than submitting again:

```sh
xcrun notarytool wait "$SUBMISSION_ID" --keychain-profile "$NOTARY_PROFILE" \
  --output-format json > "dist/$VERSION/result.json"
```

Proceed only when the status is **Accepted**. For a rejection, use `notarytool log` with
the submission ID to investigate. Staple Apple's ticket to the app, validate it, and create
the final download from that stapled app:

```sh
xcrun stapler staple "dist/$VERSION/TinyNotes.app"
xcrun stapler validate "dist/$VERSION/TinyNotes.app"
codesign --verify --deep --strict "dist/$VERSION/TinyNotes.app"
spctl --assess --type execute --verbose=2 "dist/$VERSION/TinyNotes.app"
ditto -c -k --keepParent "dist/$VERSION/TinyNotes.app" "dist/$VERSION/TinyNotes-$VERSION-universal-macos.zip"
```

Build the DMG from the **stapled app**, with a link to Applications. Sign and submit the DMG
separately, retaining its own submission receipt:

```sh
mkdir "dist/$VERSION/dmg-stage"
ditto "dist/$VERSION/TinyNotes.app" "dist/$VERSION/dmg-stage/TinyNotes.app"
ln -s /Applications "dist/$VERSION/dmg-stage/Applications"
hdiutil create -srcfolder "dist/$VERSION/dmg-stage" -volname TinyNotes -fs HFS+ -format UDZO \
  "dist/$VERSION/TinyNotes-$VERSION-universal-macos.dmg"
codesign --timestamp --sign "$SIGNING_IDENTITY" "dist/$VERSION/TinyNotes-$VERSION-universal-macos.dmg"
xcrun notarytool submit "dist/$VERSION/TinyNotes-$VERSION-universal-macos.dmg" \
  --keychain-profile "$NOTARY_PROFILE" --output-format json > "dist/$VERSION/dmg-submission.json"
```

Wait using the DMG submission ID, as above, and require **Accepted** before continuing:

```sh
xcrun stapler staple "dist/$VERSION/TinyNotes-$VERSION-universal-macos.dmg"
xcrun stapler validate "dist/$VERSION/TinyNotes-$VERSION-universal-macos.dmg"
codesign --verify --strict "dist/$VERSION/TinyNotes-$VERSION-universal-macos.dmg"
hdiutil verify "dist/$VERSION/TinyNotes-$VERSION-universal-macos.dmg"
spctl --assess --type open --context context:primary-signature --verbose=2 \
  "dist/$VERSION/TinyNotes-$VERSION-universal-macos.dmg"
(cd "dist/$VERSION" && shasum -a 256 "TinyNotes-$VERSION-universal-macos.zip" \
  "TinyNotes-$VERSION-universal-macos.dmg" > SHA256SUMS.txt)
```

Extract the final ZIP to a fresh directory, repeat signature, ticket, and Gatekeeper checks,
mount the DMG read-only to verify its app and Applications link, and launch the app for a visual smoke check. Intel compatibility is built into the universal
binary; report separately whether an Intel Mac was available for runtime testing.

For in-app updates, it then archives the stapled app as `TinyNotes-$VERSION-universal-macos.app.tar.gz`,
signs it with the update key and writes `latest.json` with `scripts/updater-manifest.py`
(see "In-app updates"). The archive goes in `SHA256SUMS.txt`; `latest.json` does not, because
the Windows build adds itself to it.

Publish a GitHub Release tagged `v$VERSION` at the exact source commit, attaching only the
final DMG, ZIP, update archive, `latest.json` and `SHA256SUMS.txt`. Include installation instructions and any testing limitations
in its notes. Keep submission receipts locally; do not publish credentials or the upload ZIP.
