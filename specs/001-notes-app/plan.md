# Implementation Plan: TinyNotes notes app

**Branch**: `001-notes-app` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-notes-app/spec.md`

## Summary

Build TinyNotes as a new desktop app with TinyTasks' architecture: a Rust/Tauri 2 binary that is
both the windowed app and a stdio MCP server, and a vanilla JavaScript UI. The app opens a folder of
Markdown files, holds a parsed copy in memory for instant search, organizes notes by Slab-style topics
stored in front matter, and edits notes in a block-preserving rich-text editor that writes back only
what changed. See [research.md](research.md) for the decisions behind this.

## Technical Context

**Language/Version**: Rust 2021 (stable 1.80+), JavaScript (ES2022, no build step)

**Primary Dependencies**: tauri 2 (tray-icon), tauri-plugin-single-instance 2, tauri-plugin-dialog 2,
serde/serde_json, dirs 6, open 5 (the TinyTasks set, minus notifications, updates, and Windows
shell crates)

**Storage**: The user's Markdown files; `<library>/.tinynotes/` for topics, organize mode, and
conflicts; `~/.tinynotes/` for the chosen library, the write lock, and the app heartbeat

**Testing**: `cargo test` (library parsing, front matter round-trip, topics, search, links, MCP);
`scripts/mcp-smoke.py` (stdio protocol against a temp library); `scripts/ui-smoke.cjs` (Playwright
with a mocked Tauri bridge, like TinyTasks' interaction scripts)

**Target Platform**: macOS 12+ and Windows 10+ desktop; builds on Linux for CI

**Project Type**: desktop-app

**Performance Goals**: 5,000 notes loaded in under 3 s; search under 100 ms per keystroke; switching
notes under 50 ms

**Constraints**: Never rewrite untouched bytes of a note; no network; works on cloud-synced folders

**Scale/Scope**: Libraries up to ~10,000 notes; one library at a time

## Constitution Check

| Principle | How the plan complies |
| --- | --- |
| I. User's files | Path ids, line-level front matter edits (R3), block-preserving editor (R4), `.trash`, conflicts in `.tinynotes/` (R9). |
| II. Topics, not folders | Topic tree only; folders feed topics only in `folders` mode (R7). |
| III. Fast and simple | In-memory search (R5); three columns, one header bar; autosave. |
| IV. Sibling | Same stack, `themes.js` copied, same header/menu/popover CSS, sticky notes, `mcp` subcommand, agent setup guide. No task links. |
| V. Evidence | Rust unit tests, MCP smoke, UI smoke; native macOS/Windows behavior recorded as untested in validation.md until checked. |

Gate: **PASS**. No exceptions.

## Project Structure

### Documentation (this feature)

```text
specs/001-notes-app/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── library-format.md
│   ├── mcp-tools.md
│   └── ui-commands.md
├── checklists/requirements.md
├── tasks.md
└── validation.md
```

### Source Code (repository root)

```text
src/
├── main.rs        # `tinynotes` → app, `tinynotes mcp` → MCP server
├── app.rs         # Tauri window, tray, watcher thread, commands
├── library.rs     # library location, scanning, note parsing, writes, topics, trash, conflicts
├── frontmatter.rs # line-based front matter read/edit
├── search.rs      # in-memory search and snippets
├── links.rs       # wikilink extraction and resolution, backlinks
├── mcp.rs         # stdio MCP server
ui/
├── index.html     # main window and sticky note
├── app.js         # sidebar, list, header, grouping, search, topics
├── editor.js      # Markdown ⇄ rich text blocks, toolbar, shortcuts
├── markdown.js    # block splitter, inline renderer, serializer (shared with tests)
├── themes.js      # copied from TinyTasks
├── style.css
├── settings.html / settings.js / settings-nav.js
scripts/
├── mcp-smoke.py
├── ui-smoke.cjs
└── make_icons.py
docs/agent-setup.md
```

**Structure Decision**: Single project, mirroring TinyTasks' layout so contributors and agents can
move between the two repos without relearning it.

## Complexity Tracking

No constitution violations to justify.
