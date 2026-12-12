#!/usr/bin/env python3
"""Signs an update download and adds it to the release's latest.json for the in-app updater.

Shared word for word by TinyTasks and TinyNotes. Both apps read latest.json from their newest
GitHub release (plugins.updater.endpoints in tauri.conf.json) and install only downloads signed
with Sandpiper's update key (plugins.updater.pubkey). docs/RELEASING.md has the one-time setup.

Mac (release-macos.sh runs this):
  python3 scripts/updater-manifest.py --sign --version 1.2.0 \
    --asset dist/1.2.0/TinyNotes-1.2.0-universal-macos.app.tar.gz \
    --platforms darwin-aarch64,darwin-x86_64 --manifest dist/1.2.0/latest.json \
    --notes docs/releases/v1.2.0.md

Windows: the same with the NSIS setup .exe, --platforms windows-x86_64, and the latest.json
downloaded from the draft release, so both platforms end up in one file.

The private key is read from TAURI_SIGNING_PRIVATE_KEY_PATH, or ~/.tauri/sandpiper-updates.key.
Its password comes from TAURI_SIGNING_PRIVATE_KEY_PASSWORD, or on a Mac from the login keychain
item "sandpiper-updates", or is asked for.
"""
import argparse
import base64
import datetime
import getpass
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

TAURI_CLI = "@tauri-apps/cli@2.13.0"  # records the app version inside the signature
KEYCHAIN_ITEM = "sandpiper-updates"
PLATFORMS = {"darwin-aarch64", "darwin-x86_64", "windows-x86_64", "windows-aarch64", "linux-x86_64"}


def fail(message):
    sys.exit(f"updater-manifest: {message}")


def minisign_lines(text_b64, what):
    try:
        return base64.b64decode(text_b64.strip()).decode("utf-8").splitlines()
    except Exception:
        fail(f"{what} isn't a valid Tauri key or signature")


def key_id(line_b64, what):
    raw = base64.b64decode(line_b64.strip())
    if len(raw) < 10:
        fail(f"{what} is too short")
    return raw[2:10].hex()


def updater_config(root):
    conf = json.loads((root / "tauri.conf.json").read_text(encoding="utf-8"))
    updater = conf.get("plugins", {}).get("updater", {})
    pubkey = updater.get("pubkey", "").strip()
    endpoints = updater.get("endpoints", [])
    if not pubkey:
        fail("plugins.updater.pubkey in tauri.conf.json is empty. Set up the update key first (docs/RELEASING.md).")
    match = re.match(r"^https://github\.com/([^/]+/[^/]+)/releases/latest/download/latest\.json$", endpoints[0] if endpoints else "")
    if not match:
        fail("plugins.updater.endpoints[0] should be https://github.com/OWNER/REPO/releases/latest/download/latest.json")
    return conf["version"], pubkey, match.group(1)


def key_password():
    if "TAURI_SIGNING_PRIVATE_KEY_PASSWORD" in os.environ:
        return os.environ["TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]
    if sys.platform == "darwin":
        found = subprocess.run(["security", "find-generic-password", "-a", os.environ.get("USER", ""), "-s", KEYCHAIN_ITEM, "-w"],
                               capture_output=True, text=True)
        if found.returncode == 0:
            return found.stdout.rstrip("\n")
    return getpass.getpass("Update key password: ")


def sign(asset, version):
    key = Path(os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PATH", Path.home() / ".tauri" / "sandpiper-updates.key"))
    if not key.is_file():
        fail(f"no update key at {key}. Copy it from your password manager (docs/RELEASING.md).")
    npx = shutil.which("npx") or shutil.which("npx.cmd")
    if not npx:
        fail("npx is needed to sign (install Node.js)")
    env = {k: v for k, v in os.environ.items() if not k.startswith("TAURI_SIGNING_PRIVATE_KEY")}
    env["TAURI_SIGNING_PRIVATE_KEY_PATH"] = str(key)
    env["TAURI_SIGNING_PRIVATE_KEY_PASSWORD"] = key_password()
    result = subprocess.run([npx, "--yes", TAURI_CLI, "signer", "sign", "--app-version", version, str(asset)], env=env)
    if result.returncode != 0:
        fail("signing failed (wrong password or key?)")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--version", required=True)
    parser.add_argument("--asset", required=True, type=Path, help="the file people download to update, as uploaded to the release")
    parser.add_argument("--platforms", required=True, help="comma-separated, e.g. darwin-aarch64,darwin-x86_64")
    parser.add_argument("--manifest", required=True, type=Path, help="latest.json to create or add to")
    parser.add_argument("--notes", type=Path, help="release notes shown with the update")
    parser.add_argument("--sign", action="store_true", help="sign the asset first (writes ASSET.sig)")
    args = parser.parse_args()

    root = Path(__file__).resolve().parent.parent
    app_version, pubkey, repo = updater_config(root)
    if args.version != app_version:
        fail(f"--version {args.version} doesn't match tauri.conf.json {app_version}")
    platforms = [p.strip() for p in args.platforms.split(",") if p.strip()]
    unknown = [p for p in platforms if p not in PLATFORMS]
    if not platforms or unknown:
        fail(f"unknown platform(s): {', '.join(unknown) or '(none)'}")
    if not args.asset.is_file():
        fail(f"no file at {args.asset}")

    if args.sign:
        sign(args.asset, args.version)
    sig_path = Path(str(args.asset) + ".sig")
    if not sig_path.is_file():
        fail(f"no signature at {sig_path}; run again with --sign")
    signature = sig_path.read_text(encoding="utf-8").strip()

    # The signature must come from the key the apps trust, and name this version.
    pub_lines = minisign_lines(pubkey, "plugins.updater.pubkey")
    sig_lines = minisign_lines(signature, str(sig_path))
    if len(pub_lines) < 2 or len(sig_lines) < 4:
        fail("the key or signature is incomplete")
    if key_id(pub_lines[1], "the public key") != key_id(sig_lines[1], "the signature"):
        fail("the signature was made with a different key than plugins.updater.pubkey")
    trusted = sig_lines[2].removeprefix("trusted comment: ")
    if f"version:{args.version}" not in trusted.split("\t"):
        fail(f"the signature isn't bound to version {args.version}; sign with {TAURI_CLI} --app-version")

    manifest = {"version": args.version, "notes": "", "pub_date": "", "platforms": {}}
    if args.manifest.is_file():
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        if manifest.get("version") != args.version:
            fail(f"{args.manifest} is for version {manifest.get('version')}, not {args.version}")
    if args.notes:
        manifest["notes"] = args.notes.read_text(encoding="utf-8").strip()
    manifest["pub_date"] = manifest.get("pub_date") or datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    url = f"https://github.com/{repo}/releases/download/v{args.version}/{args.asset.name}"
    for platform in platforms:
        manifest.setdefault("platforms", {})[platform] = {"signature": signature, "url": url}

    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    temp = args.manifest.with_suffix(".tmp")
    temp.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    temp.replace(args.manifest)
    print(f"{args.manifest}: {', '.join(sorted(manifest['platforms']))} → v{args.version}")


if __name__ == "__main__":
    main()
