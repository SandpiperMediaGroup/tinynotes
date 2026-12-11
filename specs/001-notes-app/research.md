# Research: TinyNotes notes app

## Baseline

- Reference app: TinyTasks `main` at `e0f8b10a96823c6dfed354b2ab8a44238a51006e` (v0.4.1).
- Spec Kit 1.4.3 (`980b3d0`), initialized with the Codex skills integration, the same as TinyTasks.
- Design reference: TinyNotes mockup canvas (main window, vault import, sticky note), with the owner's
  comments recorded in project memory on 2026-12-08.

## Decisions

### R1. Stack: copy TinyTasks' shape

- **Decision**: Rust 2021 + Tauri 2, vanilla JavaScript UI in `ui/` with no bundler, one binary that is
  both the app and `tinynotes mcp`.
- **Rationale**: Constitution IV. Agents already know how to set up TinyTasks this way; the setup guide
  and Settings MCP snippet can be mirrored.
- **Alternatives**: A web framework UI (React, Svelte) was rejected; TinyTasks ships no build step and
  the owner asked for siblings.

### R2. Note identity is the relative path

- **Decision**: A note's id is its path relative to the library, with `/` separators
  (`Projects/Website refresh/Launch day notes.md`).
- **Rationale**: No hidden ids are written into the user's files, so a vault opened read-only stays
  untouched (Principle I). Paths are stable unless another tool renames the file.
- **Alternatives**: A `id:` front matter property (like TinyTasks' `@id`) would survive renames but
  would modify every file on import. Rejected.

### R3. Front matter without a YAML library

- **Decision**: Parse front matter with a small line-based reader for the property shapes Obsidian
  writes (scalars, inline lists `[a, b]`, block lists `- a`, quoted strings). Writes replace only the
  lines of the keys TinyNotes owns (`title`, `topics`, `starred`, `agent`), appending new keys at the
  end of the block, and leave every other line byte-for-byte.
- **Rationale**: Round-tripping through a YAML library would reorder keys, change quoting, and drop
  comments, violating FR-003. `serde_yaml` is also unmaintained.
- **Alternatives**: `serde_yaml`/`yaml-rust2` round-trip; rejected for the reasons above. Nested
  YAML maps are displayed as raw text in Show properties.

### R4. Lossless editing by blocks

- **Decision**: The editor splits Markdown into top-level blocks (paragraph, heading, list run, quote,
  code fence, rule, and opaque blocks). Each rendered block remembers its source and its rendered HTML.
  On save, a block whose HTML is unchanged writes its original source; only edited blocks are
  re-serialized. Opaque blocks (tables, callouts, HTML, math, embeds) render read-only.
- **Rationale**: Rich-text feel (the owner's requirement) plus FR-005. Re-serializing the whole note from
  the DOM would normalize spacing, list markers, and emphasis styles in notes the user only touched.
- **Alternatives**: ProseMirror/TipTap/Milkdown would add a large dependency and a bundler, and still
  normalize Markdown. CodeMirror live preview (Obsidian's model) shows syntax while typing, which the owner
  rejected.

### R5. Search in memory

- **Decision**: The app holds every note's title, lowercased text, tags, topics, and links in memory.
  A query is split into words; a note matches when it contains all words; title hits rank first, then
  most recent. The UI asks the backend on each keystroke (debounced 60 ms).
- **Rationale**: 5,000 notes of a few KB each is tens of MB at most; a linear scan is well under
  100 ms (SC-001) without an index dependency (Outline's speed, Principle III).
- **Alternatives**: `tantivy` full-text index: faster at 100k notes but a heavy dependency and a disk
  index to keep in sync. Revisit if libraries far beyond 10k notes are common.

### R6. Watching by polling

- **Decision**: Like TinyTasks, a background thread re-scans file metadata (path, modified time,
  size) every 1.5 s, reloads only changed files, and emits `notes-changed`.
- **Rationale**: Works on synced and network drives where change notifications are unreliable,
  matching TinyTasks' proven approach.

### R7. Topics come from three places

- **Decision**: A topic exists if a note's `topics` names it, if it is saved in
  `.tinynotes/topics.json` (empty topics and colors), or, in Use my folders mode, from folder paths.
  Subtopics are written `Parent/Child`. Matching ignores case; the first spelling seen is displayed.
- **Rationale**: Slab's model on top of plain files; the agent import path only needs to add a
  property.

### R8. Writes and agents

- **Decision**: App and MCP server write through the same `library` module: write to a temp file in
  the same folder, then rename. A lock file in `~/.tinynotes` serializes writers on one computer.
  Agent writes set `agent: <client name>`.
- **Rationale**: Same guarantees as TinyTasks' store; the MCP server works without the app running.

### R9. Conflicts

- **Decision**: The UI sends the file's last known modified time with each save. If the file changed
  on disk since, the backend saves the user's text and copies the other version to
  `.tinynotes/conflicts/<name> <timestamp>.md`, returning a notice.
- **Rationale**: Never lose typing, never silently drop a synced change, never add files beside the
  user's notes.

### R10. Deferred

- Signed installers, release workflow, and update checks: follow TinyTasks' release guide in a later
  version. Tray icon is a static icon (no count badge, as notes have no "open" state).

## R11 — Open-source references for under-the-hood behavior

Obsidian itself is closed source, so its documented behavior (properties, internal links, aliases,
tags) is the compatibility target, and these open projects are the references for how to do it:

| Concern | Reference | What to borrow |
| --- | --- | --- |
| Wikilink, alias, tag and backlink resolution in Obsidian vaults | [markdown-oxide](https://github.com/Feel-ix-343/markdown-oxide) (Rust) | Link resolution rules and vault indexing, in the same language as our backend |
| Rich-text feel over plain Markdown | [SilverBullet](https://github.com/silverbulletmd/silverbullet) Live Preview, CodeMirror 6 (also what Obsidian uses) | Hiding syntax around the cursor while the document stays Markdown text; a likely replacement for our contenteditable editor if round-trip edge cases pile up |
| Speed and editor feel | Outline (ProseMirror) | ⌘K and instant navigation patterns |
| Large folders, file watching, conflicts | Zettlr, Joplin | Debounced watching, external-edit reloads, conflict copies |
| Parsing and search at scale | pulldown-cmark / comrak, notify, tantivy, nucleo (Rust crates) | Spec-accurate parsing, OS file events with a polling fallback, indexed search past ~50k notes, fuzzy title matching |

## R12 — A second editor engine on CodeMirror 6 (experiment)

Decision (Dec 8, the owner): try CodeMirror on a branch while the visible design stays the same, with a
Settings switch to compare. `ui/cm-editor.js` implements the same API as `NoteEditor`: the
document is the Markdown text, so untouched bytes are preserved by construction; syntax (`#`, `**`,
`[[ ]]`, list and task markers, quote marks, fences) is hidden except on lines the caret is on
while the editor has focus; tables, callouts, embeds, math and HTML use the classic renderer as
read-only blocks until clicked. Lists continue on Enter via CodeMirror's Markdown keymap.
