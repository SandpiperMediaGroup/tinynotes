# TinyNotes

A small notes app for the Markdown you already have, and a sibling of
[TinyTasks](https://github.com/SandpiperMediaGroup/tinytasks).

- **Topics, not folders.** Like Slab, a note can sit in several topics, and topics nest. Topics are a
  plain `topics:` property in each file, so they travel with your notes.
- **Fast.** ⌘K searches every note as you type. Everything is in memory, so thousands of notes are
  instant.
- **Simple.** Three columns, one header bar, and you just write. Formatting looks like rich text while
  you type; the file stays clean Markdown. A raw Markdown view is one click away.
- **Your files stay yours.** Open an existing Obsidian vault as it is. TinyNotes never moves or
  renames your files, and saving only changes the parts you edited.
- **Agents welcome.** Your AI agents can search, read, create and update notes over MCP; notes they
  wrote are labeled.

Built with Rust + [Tauri](https://tauri.app), like TinyTasks, with the same five themes in light and
dark, sticky-note windows, and the same agent setup style.

## Set it up with your agent

> Set up TinyNotes for me: https://github.com/SandpiperMediaGroup/tinynotes
> Follow its agent setup guide, ask where my notes are, and connect the agents I use.

**Agents: start with the [agent setup guide](docs/agent-setup.md).**

## How notes are stored

Every `.md` file in the folder you choose is a note (hidden folders like `.obsidian` and `.trash` are
skipped). TinyNotes writes only these properties, and only when you change them:

```markdown
---
topics: [Projects/Website refresh, Launches]
starred: true
agent: claude-code
---
```

Empty topics and app state live in `<folder>/.tinynotes/`. Deleted notes go to `<folder>/.trash/`.
See [the library format](specs/001-notes-app/contracts/library-format.md).

## Build

Prerequisites are the same as TinyTasks: Rust stable and the
[Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) for your OS (on Linux:
`libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev`).

```sh
cargo test                                   # library, front matter, links, search
python3 scripts/mcp-smoke.py target/debug/tinynotes
node scripts/ui-smoke.cjs                    # needs Playwright
cargo tauri dev                              # run the app
```

## Specs

TinyNotes is specified with [Spec Kit](https://github.com/github/spec-kit), like TinyTasks. Start at
[specs/README.md](specs/README.md).

## License

Copyright (c) 2026 Sandpiper Media Group.

TinyNotes is licensed under the [GNU Affero General Public License v3.0](LICENSE)
(AGPL-3.0-only). If you distribute TinyNotes, or a modified version, or run a modified version
as a network service, you must make your source available under the same license.
