# Validation: 001 — Notes app

Checked 2026-12-08 in a Linux cloud container.

## What was run

| Check | Command | Result |
| --- | --- | --- |
| Rust unit tests (front matter, library, links, search incl. a 5,000-note search under 400 ms in a debug build) | `cargo test` | 19 passed |
| Debug build of the Tauri app | `cargo build` | Builds on Ubuntu with the Tauri system libraries |
| MCP server against a throwaway library | `python3 scripts/mcp-smoke.py target/debug/tinynotes` | All tools pass: list/search/read/create/update/star, duplicate-title refusal |
| UI against a mocked Tauri bridge in Chromium | `node scripts/ui-smoke.cjs` | Passes; screenshots in `artifacts/ui-smoke/` |

The UI smoke test covers onboarding (Ask your agent / Use my folders / Start flat), the topic
tree with nested subtopics, grouping and ordering, ⌘K search, opening a note, rich-text editing
that writes back untouched blocks byte-for-byte, checklists, the floating toolbar, the raw
Markdown view, Show properties, renaming a title, adding a note to a topic, wikilinks and
backlinks, starring, and theme switching.

## Not yet verified

- Native windows on macOS and Windows: tray, overlay title bar, sticky-note windows, drag.
- A real large Obsidian vault (performance and odd front matter) on a user's machine.
- Signed release builds and installers; no release workflow exists yet.
