# TinyNotes Constitution

## Core Principles

### I. The User's Files Stay the User's Files

TinyNotes MUST work on a folder of plain Markdown files the user chooses, including large existing
libraries such as Obsidian vaults. It MUST NOT move, rename, or reformat a note the user did not
change. Saving a note MUST preserve every part of the file the edit did not touch: unknown
front matter keys, wikilinks, embeds, tables, callouts, HTML, and whitespace in untouched blocks.
Organization (topics, stars) is stored as ordinary front matter properties so it survives outside
the app. App-only state lives in a `.tinynotes/` folder inside the library or in `~/.tinynotes`.

### II. Topics, Not Folders

The object model follows Slab: notes are flat, and Topics organize them. A note may belong to
several topics, topics may nest, and a topic shows its own notes plus its subtopics' notes. The
interface MUST NOT present a folder tree. Folders on disk may be read as a source of topics when
the user asks for that, without moving files.

### III. Fast and Simple

Search MUST feel instant on a library of thousands of notes. Opening the app, switching notes, and
creating a note MUST never wait on the network. Writing MUST feel like rich text (no visible
Markdown syntax while typing), with a raw Markdown view available. Interface scope stays small:
three columns, one header bar, quiet icon tools, and no feature that needs an account.

### IV. True Sibling of TinyTasks

TinyNotes MUST share TinyTasks' architecture (Rust, Tauri 2, vanilla JavaScript, stdio MCP), its
themes (Parchment, Solarized, Paper, Forest, Midnight; each Auto/Light/Dark), its header-menu and
grouping-popover patterns, its sticky-note windows, and its agent setup style. Agents add and edit
notes over MCP, and their writes are labeled with the agent's name. It does NOT link to TinyTasks
tasks.

### V. Focused Changes with Evidence

Each feature MUST have testable user outcomes, bounded scope, and recorded assumptions. Validation
MUST match the change: storage round-trip tests for file behavior, protocol checks for MCP, and
rendered UI checks for interaction. A browser simulation MUST NOT be claimed to verify native
macOS or Windows behavior. Specifications MUST distinguish requirements from implemented and
tested functionality.

## Product Constraints

A library is one folder. Notes are `.md` files anywhere beneath it, except hidden folders. Topic
membership is the `topics` front matter list, with `/` separating a subtopic from its parent.
Use the existing Rust/Tauri and vanilla JavaScript architecture unless a separately justified plan
requires a change. Runtime dependencies stay few and pinned. New agent contracts MUST state their
compatibility behavior for existing clients.

## Development Workflow

Record the reference baseline (TinyTasks commit and Spec Kit version) before creating
specifications. Describe user outcomes in each spec; keep implementation choices in plans and
research. Review requirement coverage and failure cases before implementation. Run the checks
appropriate to actual changes and report untested platform behavior.

## Governance

Explicit user direction takes precedence. Amendments MUST record the reason and affected
specifications, with a major version for incompatible principle changes, minor for new
principles, and patch for clarifications. This document creates no approval gates beyond the
user's requested scope.

**Version**: 1.0.1 | **Ratified**: 2026-12-08 | **Last Amended**: 2026-12-11

1.0.1 (2026-12-11): Principle IV names the shared theme catalog instead of five themes, after Evan approved new themes (specs/004-theme-refresh). TinyTasks should take the same catalog.
