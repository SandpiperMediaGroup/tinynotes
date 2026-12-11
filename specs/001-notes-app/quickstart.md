# Quickstart: validating TinyNotes

## Build and unit tests

```sh
cargo test                 # library, front matter, search, links, topics, MCP
cargo build                # Linux needs libwebkit2gtk-4.1-dev, libgtk-3-dev, libayatana-appindicator3-dev
```

## MCP smoke test

```sh
python3 scripts/mcp-smoke.py target/debug/tinynotes
```

Creates a temp library, runs `initialize`, `tools/list`, `create_note`, `search_notes`,
`update_note`, `read_note`, `list_topics`, `star_note`, and checks the files on disk.

## UI smoke test

```sh
npm install --prefix /tmp/tn-ui playwright@1.57.0   # once
PLAYWRIGHT_MODULE=/tmp/tn-ui/node_modules/playwright node scripts/ui-smoke.cjs
```

Loads `ui/index.html` with a mocked backend holding a small sample vault and checks: three columns
and one header bar; ⌘K search filters and highlights; topics and subtopics filter; hover chevron;
grouping popover; New note and typing Markdown shortcuts produce formatted blocks; raw view; Show
properties; editing a paragraph leaves a table block unchanged in the saved Markdown. Screenshots go
to `artifacts/ui-smoke/`.

## Manual check on a real vault (macOS / Windows)

1. Launch TinyNotes, choose a copy of an Obsidian vault.
2. Choose Use my folders; confirm folders show as topics and `git status` (or a diff tool) shows no
   changed files.
3. Search a body word with ⌘K; open a result; follow a wikilink; check Linked mentions.
4. Edit one paragraph; diff the file: only that paragraph changed.
5. Open the note as a sticky note; edit there; see the change in the main window.
6. Add the MCP config from Settings to an agent and ask it to create a note in a topic.
