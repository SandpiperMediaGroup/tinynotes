# In-app updates and our other apps

Status: built (December 2026). Shared with TinyTasks, which has the same files.

## What people get

- **Settings → About → Check for updates.** When a newer version is out, **Download and restart**
  downloads it, saves every open note and sticky note, installs it and reopens the app. On Windows
  the installer runs in passive mode (a progress bar, no questions) and reopens the app itself.
- If the copy can't update itself (no update key in the build, Linux, or the install fails), the
  same button reads **View download ↗** and opens the release page, as before.
- If something typed can't be saved, nothing is installed and the app says so.
- **Our other apps** lists the other two of TinyTasks, TinyNotes and TimeCal with their icons. An
  installed app shows **Open**; any other shows **Download ↗**, which opens its website, where the
  download buttons are. TimeCal keeps its own updater (Sparkle) and isn't touched.

## How it works

- `tauri-plugin-updater` reads `latest.json` from the newest GitHub release and checks the
  download's signature against `plugins.updater.pubkey` in `tauri.conf.json`, with
  `requireSignedVersion` so an old signed build can't be passed off as a new version. The
  webview has no updater permissions; only the Rust command `install_update` uses it.
- One update key signs both apps. The private key stays on the release Mac and PC and in the
  password manager. Setup and release steps are in `docs/RELEASING.md`.
- `scripts/updater-manifest.py` signs a download and writes or extends `latest.json`, refusing a
  signature from another key or for another version.
- Installed apps are found in `/Applications` and `~/Applications` on macOS, and under Local
  AppData or Program Files on Windows.

## Checks

- `node scripts/settings-smoke.cjs`: Download and restart shows progress, a failed install falls
  back to View download, our other apps lists the right apps and switches to Open once installed.
- `cargo test`: the other apps list never includes this app and refuses unknown ids.
- Not covered by browser checks: the real download, install and restart on macOS and Windows.
  Test these by installing the first release with the updater, then publishing the next one.
