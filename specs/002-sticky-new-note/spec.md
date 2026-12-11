# Feature Specification: New note from a sticky note, and sticky notes that stay

**Feature Branch**: `claude/project-thread-h1xz9q`
**Created**: 2026-12-11
**Status**: Built
**Input**: The owner, Dec 11: "If we open an item as a sticky note, on the header bar where the X is, we also have a plus button that can create a new note. And when it creates a new note, it just puts it alongside the existing note that you created it from. And those can persist on your screen, just like Windows sticky notes."

## How Windows Sticky Notes does it (what we copied)

- Every note's strip has **+** at the left and **X** at the right. **+** makes a new note; **Ctrl+N** does too. The new note takes the color of the note it came from.
- **X** closes a note: it leaves the desktop but stays in the notes list. Deleting is a separate, deliberate action.
- Notes open when the app quits come back, where they were, when it starts again.

In TinyNotes, a note's "color" is its topics, so a new sticky note starts in the topics of the one it came from.
Arranging, resizing, minimizing, stacks and copying to OneNote are a separate feature (another spec).

## User Scenarios

### User Story 1 - Jot another note without opening the app (P1)

From a sticky note, the user clicks **+** (or presses ⌘N / Ctrl+N). A new, blank sticky note opens right beside it,
the same size, with the caret in the title, in the same topics. The main window does not open.

**Acceptance**:
1. Given a sticky note with room to its right, when the user clicks +, the new note opens to its right with a small gap, top edges lined up.
2. Given a sticky note near the right edge of the screen, the new note opens to its left.
3. Given notes already beside it, the new note goes past them rather than on top of them; if a row has no room, it opens a little below and to the right of the note it came from.
4. The new note is a real note in the notes folder (Untitled until it gets a title) with the same `topics`.

### User Story 2 - Sticky notes stay on the desktop (P1)

Sticky notes open when TinyNotes quits (or the computer restarts) open again, in the same place and size, when TinyNotes starts, even when it starts in the tray.

**Acceptance**:
1. Moving or resizing a sticky note is remembered.
2. Closing a sticky note (X, ⌘W/Ctrl+W, Alt+F4) means it won't come back; the note itself is kept.
3. A note that was trashed or deleted outside the app doesn't come back as a sticky note.
4. A renamed note's sticky note is still remembered under its new name.
5. A remembered spot that's no longer on any screen (a monitor was unplugged) opens where new windows open instead.
6. Each notes folder remembers its own sticky notes; switching folders closes the old ones and switching back brings them back.

## Requirements

- **FR-001** The sticky note strip shows + at the left end and X at the right end, faint until hovered, as the X is today.
- **FR-002** + and ⌘N/Ctrl+N in a sticky note create a note with the source note's own topics and open it as a sticky note beside it.
- **FR-003** Open sticky notes are remembered per computer in `~/.tinynotes/stickies.json`, per notes folder, never in the notes folder itself (positions only make sense on this computer's screens).
- **FR-004** No network on any of these paths.
- **FR-005** The window logic lives in `src/stickies.rs` with no dependency on note storage, so TinyTasks can take the same file.
