# TinyNotes specifications

TinyNotes is the notes sibling of [TinyTasks](https://github.com/SandpiperMediaGroup/tinytasks).
It is specified and built with [Spec Kit v1.4.3](https://github.com/github/spec-kit/releases/tag/v1.4.3),
the same version and layout TinyTasks uses (`.specify/`, `.agents/skills/speckit-*`).

## Baseline

- Reference app: TinyTasks `main` at `e0f8b10` (themes, header menu, sticky-note windows,
  settings window, MCP over stdio, Markdown storage in a user-chosen folder).
- Design reference: the TinyNotes design canvas (main window and sticky note), with Evan's
  decisions: Slab's object model (flat notes in several nested topics), Outline's speed
  (⌘K, instant search), Apple Notes' simplicity (three columns), one header bar, no links
  to TinyTasks tasks, full support for existing Markdown libraries such as Obsidian vaults.
- [Project constitution](../.specify/memory/constitution.md) version 1.0.0.

## Specifications

| Order | Specification | Plan | Tasks | Status |
| --- | --- | --- | --- | --- |
| 1 | [001 — Notes app](001-notes-app/spec.md) | [Plan](001-notes-app/plan.md) | [Tasks](001-notes-app/tasks.md) | Implemented; see [validation](001-notes-app/validation.md) |
| 2 | [002 — Touches borrowed from Obsidian](002-obsidian-touches/spec.md) | In the spec | [Tasks](002-obsidian-touches/tasks.md) | Implemented; `scripts/touches-smoke.cjs` |
| 3 | [007 — Going from note to note](007-note-flow/spec.md) | In the spec | [Tasks](007-note-flow/tasks.md) | Built; `scripts/flow-smoke.cjs`, needs a manual pass |
| 4 | [008 — Voice notes](008-voice-notes/spec.md) | [Plan](008-voice-notes/plan.md) | [Tasks](008-voice-notes/tasks.md) | Planned; step 1 in progress |
