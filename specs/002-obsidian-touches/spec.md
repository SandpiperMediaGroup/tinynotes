# Feature Specification: Touches borrowed from Obsidian

**Feature Branch**: `claude/project-thread-4gj0kb`
**Created**: 2026-12-09
**Status**: Built
**Input**: The owner compared TinyNotes with Obsidian 1.15.1 on Windows
(`/mnt/project-files/tinynotes/obsidian-comparison.md`) and approved the mockups on the
"TinyNotes Obsidian touches" design canvas, with one change: no new keyboard shortcuts, and no
shortcut labels, for now. The frameless Windows title bar is built separately on `claude/project-thread-ol3dhz`.

## User Scenarios

### US1 – Link while typing (P1)
Typing `[[` in a note opens a list of notes whose titles match what follows. Arrow keys move, Enter
or Tab inserts `[[Title]]` (swallowing a `]]` already after the caret), Escape closes it and it stays
closed for that link. When no note has that exact title, the last row offers to link to it anyway.

### US2 – Find and replace in a note (P1)
"Find in note" in the ⋯ menu (and the menu bar's Edit menu) opens a small bar at the top right. Matches are
marked, the current one stronger, with "N of M". Arrows step, Aa matches case, Replace changes the
current match and All changes every match. Only the edited text changes; the rest of the file is
saved byte for byte. Escape or × closes it. Not offered in the Code editing style.

### US3 – Counts in the corner (P2)
The bottom right of an open note shows backlinks (only when there are any), words and characters,
in small muted text. Counts ignore Markdown symbols and follow typing.

### US4 – All commands (P2)
"All Commands…" in the Edit menu (the ☰ menu on Windows and Linux) opens a searchable list of every
action the menus offer. Arrow keys move, Enter runs, Escape closes. No shortcut labels.

### US5 – Create a note from search (P2)
While searching, if no note has exactly that title, a "Create “query”" row follows the results.
Clicking it creates the note with that title (in the current topic) and puts the caret in its text.

## Requirements
- FR-001 No new keyboard shortcuts and no shortcut labels in any new interface.
- FR-002 Saving keeps every untouched byte (constitution).
- FR-003 No network on any of these paths.
- FR-004 Colors come from the theme variables, so every TinyTasks theme works in light and dark.

## Success Criteria
- `node scripts/touches-smoke.cjs` passes, along with the existing UI smoke tests.
