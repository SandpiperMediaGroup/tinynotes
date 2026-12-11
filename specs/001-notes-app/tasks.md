# Tasks: TinyNotes notes app

**Input**: Design documents from `/specs/001-notes-app/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Requested by the constitution (Principle V): storage round-trip tests, MCP smoke test, UI smoke test.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Create Cargo.toml, build.rs, tauri.conf.json, capabilities/default.json mirroring TinyTasks
- [x] T002 [P] Generate app and tray icons with scripts/make_icons.py into icons/
- [x] T003 [P] Copy ui/themes.js from TinyTasks unchanged; create ui/style.css from TinyTasks' header, menu, and popover rules
- [x] T004 [P] README.md, LICENSE, .gitignore, docs/agent-setup.md

## Phase 2: Foundational (Blocking Prerequisites)

- [x] T005 src/frontmatter.rs: split front matter, read properties (scalars, inline and block lists), set/remove a key in place; unit tests for byte-for-byte preservation
- [x] T006 src/library.rs: library location (`~/.tinynotes/library`, `TINYNOTES_LIBRARY`), scan, parse notes (title, topics, tags, star, agent, preview), safe path checks, atomic write under a lock; unit tests
- [x] T007 [P] src/links.rs: extract wikilinks and Markdown links, resolve to paths, compute backlinks; unit tests
- [x] T008 [P] src/search.rs: word-AND search, title-first ranking, snippet; unit tests
- [x] T009 src/main.rs dispatching `mcp` vs app

**Checkpoint**: `cargo test` passes for parsing, writing, links, search.

## Phase 3: User Story 1 - Open a library and find anything (P1) 🎯 MVP

- [x] T010 [US1] src/app.rs: window, tray, single instance, watcher thread emitting `notes-changed`, commands `library_state`, `pick_library`, `list_notes`, `read_note`, `search`, `resolve_link`, `reveal_note`, `open_link`
- [x] T011 [US1] ui/index.html + ui/app.js: one header bar, sidebar views (Recent, Starred, From agents), note list with preview/time/agent, ⌘K search with highlighted snippets, Linked mentions, "Open your notes" empty state
- [x] T012 [US1] scripts/ui-smoke.cjs with a mocked Tauri bridge and sample vault; checks layout, search, link following

## Phase 4: User Story 2 - Write like rich text (P1)

- [x] T013 [US2] ui/markdown.js: block splitter, inline Markdown → HTML, HTML → Markdown for editable blocks, opaque blocks
- [x] T014 [US2] ui/editor.js: contenteditable blocks with source memory, Markdown shortcuts, floating toolbar, ⌘B/⌘I/⌘E/⌘K, checklist toggles, wikilink autocomplete-free insertion via Link note, autosave
- [x] T015 [US2] Backend `create_note`, `save_note` (conflict copies), `set_title` (rename rule), `trash_note`; unit tests
- [x] T016 [US2] Raw Markdown view toggle; Show properties; UI smoke: edit a paragraph, table block unchanged

## Phase 5: User Story 3 - Topics (P2)

- [x] T017 [US3] library.rs: topic tree from notes + topics.json + folders mode; create/rename/remove with note rewrites; unit tests
- [x] T018 [US3] UI: Topics tree with hover chevron, topic actions menu, topic chips with add/remove on the note, counts; New note inherits the selected topic

## Phase 6: User Story 4 - Agents over MCP (P2)

- [x] T019 [US4] src/mcp.rs: initialize, tools/list, tools/call for the seven tools; agent property on writes
- [x] T020 [US4] scripts/mcp-smoke.py; Settings window MCP snippet (settings.html/js, `app_info`)

## Phase 7: User Story 5 - Bring a vault in (P3)

- [x] T021 [US5] `set_organize`, `agent_prompt`; import panel (Ask your agent / Use my folders / Start flat) shown once per library; header-menu entry to change it

## Phase 8: User Story 6 - Feels like TinyTasks (P3)

- [x] T022 [US6] Grouping and ordering popover (Updated/Topic/Agent/None; Updated/Title; reversible; remembered)
- [x] T023 [US6] Sticky-note windows (`open_sticky`, `close_note`, `drag_note`) using the note palette
- [x] T024 [US6] Settings window: themes and appearance, MCP config, About

## Phase 9: Polish & Cross-Cutting Concerns

- [x] T025 .github/workflows/ci.yml: cargo test on Linux, UI smoke
- [x] T026 validation.md recording what was tested and what remains native-only
- [x] T027 specs/README.md index like TinyTasks

## Dependencies & Execution Order

- Phase 2 blocks everything. US1 and US2 together form the usable MVP. US3 and US4 depend on Phase 2
  only. US5 depends on US3 (topics). US6 can follow any time after US1.

## Phase 10: Parity with TinyTasks

- [x] T028 src/launch.rs heartbeat; MCP writes start the app quietly in the tray
- [x] T029 src/notify.rs desktop notification when an agent adds a note (once per computer)
- [x] T030 src/updates.rs daily update check, Settings "Check for updates", TimeCal and TinyTasks About links
- [x] T031 ui/basics.html "TinyNotes basics" window from the title menu
- [x] T032 .github/workflows/windows-release.yml and docs/RELEASING.md
- [x] T033 scripts/docs-screenshots.cjs and README previews in docs/screenshots/
- [x] T034 Settings sections sidebar (ui/settings-nav.js, shared with TinyTasks later) and scripts/settings-smoke.cjs
