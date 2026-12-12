# Feature Specification: Sticky notes on the desk, then into OneNote

**Feature Branch**: `003-sticky-desk`

**Created**: 2026-12-11

**Status**: Draft (P1 to P3 built; P4 proposed)

**Input**: Evan, from a conversation with a prospective user: "Someone's user flow is that they create a
bunch of sticky notes, have a whole bunch of things on their desktop, and then eventually they save
them to their OneNote. What would make it easier for them? Not a OneNote integration, but making sure
that when they copy things, it's not copying the bare Markdown, but copying what OneNote accepts. And
probably some ways to arrange sticky notes in a more ordered way, ability to resize, ability to quickly
minimize sticky notes, maybe sticky note stacks. Whatever we do here we later bring to TinyTasks, so
someone can have both apps' sticky notes on their desktop, tell them apart, and have the same
functionality."

The + button on a sticky note, placing new notes beside it, and reopening sticky notes after a restart
are `specs/002-sticky-new-note` (PR 4). This spec builds on it: `src/stickies.rs` owns sticky windows
and `stickies.json`; this feature adds a `collapsed` flag to each remembered entry.

## User Scenarios & Testing

### User Story 1 - Copy that pastes as formatted text (Priority: P1)

A person writes on sticky notes all week. On Friday they select a note's text, copy, and paste into
OneNote. Headings, bold, lists, checklists, tables and links arrive formatted, not as `#`, `**` and
`- [ ]`.

**Acceptance Scenarios**:

1. **Given** text selected in any editing style, **When** the person copies or cuts, **Then** the
   clipboard holds HTML (formatted) and the Markdown (plain text) together.
2. **Given** a note, **When** the person picks Copy note (⋯ menu, row menu, the copy button on a
   sticky note, or ⇧⌘C / Ctrl+Shift+C), **Then** the whole note is copied with its title as a heading;
   front matter is left out, and a first line that only repeats the title isn't repeated.
3. Checklist items paste as ☐ and ☑ (done items struck through), since pasted checkboxes aren't kept.
   Wikilinks and #tags paste as their text. Callouts paste as a quote with a bold title. Tables get
   visible borders. Images from the notes folder are embedded (up to 8 MB each); others paste as their
   file name.
4. Pasting inside TinyNotes or into a plain-text app still gets the Markdown.

### User Story 2 - Clear the desk in one paste (Priority: P1)

**Given** several sticky notes open, **When** the person picks Copy All Sticky Notes (File › Sticky
Notes, or the tray icon), **Then** every open, visible sticky note is copied in reading order (top to
bottom, left to right), each under its own title, ready to paste into one OneNote page.

### User Story 3 - Keep a crowded desk tidy (Priority: P2)

1. **Collapse**: a double-click on a sticky note's strip rolls the note up
   to a 28 px strip showing its title. The same again opens it to its earlier height. A collapsed note
   can't be resized.
2. **Arrange**: Arrange Sticky Notes lines every sticky note up in rows from the top right of the
   screen most of them are on (desktop icons usually sit on the left), keeping sizes and reading
   order, each row ending at the right edge, inside the work area (not under the taskbar or Dock).
   When the screen is full, the next pass starts again a little down and left.
3. **Hide or show all**: one item hides every sticky note, or shows them all if none are showing.
4. **Resize**: sticky notes resize from their edges (minimum 240 × 180), and the sibling feature
   remembers the size. Double-clicking the bottom-right corner sets the default size (340 × 360, plus
   30 px per stacked strip).

### User Story 4 - Stacks (Priority: P3, built after Evan approved the mockups)

Mockups: https://claude.ai/artifact/2ArB3ULifaR15sZ7NnRSVz (Evan asked that every title show, not a count).


Drag a sticky note by its strip and let go with the middle of its strip over another sticky note: the
target gets an outline while it would stack, and on release the dragged note (and any stack it
carried) goes in front, in the target's window. The notes behind the front one show as 30 px title
strips above it, furthest first, so every title is readable; the window grows one strip per note.
Click a strip to bring that note to the front (the old front goes nearest behind, the others keep
their order); the new front note slides up into place. Resting on a strip for one second
fades in a preview of that note's text over the front note, until the pointer leaves. Dragging any strip moves the whole stack; there is no drag-out. X (or Cmd+W) on a stack closes
only the front note, and the nearest note behind comes forward. Right-click a strip for Unstack
(that note opens as its own sticky note beside the stack), Copy stack (every note, top to bottom, each under its title) and
Unstack all (each note behind opens as its own sticky note beside the stack). Rolling up keeps the
strips. Close closes the whole stack. Arrange, Hide or show, Copy all and restarting treat a stack
as one window. Stacks are saved in `stickies.json` (`stack`: paths behind the front note), never in
the notes. Trashing a stacked note takes it out of its stack (the nearest note comes forward if it
was in front). Sticky notes move by the app's own drag (`drag_start`, `drag_to`, `drag_end`) so the
drop can be seen; system snapping doesn't apply to them.

### User Story 5 - Both apps on one desk (Priority: P4, proposed)

TinyTasks gets the same sticky note tools. To tell them apart at a glance, each app's strip carries
its own small app mark at the left, and the strip's tint follows that app's theme accent. The pieces
are written to carry over: `ui/clipboard.js` (Markdown → portable HTML, no app state), `src/clipboard.rs`
(HTML and text on the clipboard) and `src/arrange.rs` (windows labeled `note-*` or the app's own prefix).
Arrange works per app; arranging both apps' notes together is out of scope.

## Requirements

- **FR-001** Copy and cut in the editor write `text/html` and `text/plain` (the Markdown).
- **FR-002** Copy Note writes both through the system clipboard natively (`copy_rich`), so it works from
  the menu bar, tray and buttons without a browser permission prompt.
- **FR-003** Copied HTML has no classes, `data-` attributes or app markup; only inline styles that
  OneNote and Word keep (code font, table borders, highlight color, quote bar). Fonts are not set, so
  the text takes the destination's font.
- **FR-004** No network on any copy path; images are read from the notes folder.
- **FR-005** Sticky note menu items work without bringing the main window forward.
- **FR-006** Nothing is written to notes by copying, collapsing, arranging, or hiding.

## Success criteria

- Pasting a note with a heading, checklist, table and link into OneNote for Windows and OneNote for
  Mac keeps all four formatted (manual check on Evan's machines).
- Ten sticky notes copy into one OneNote page with one menu pick and one paste.

## Open questions

1. Should Copy All also close or hide the sticky notes after copying (a "move to OneNote" feel), or is
   copying enough? Current answer: copying only; nothing is closed.
2. A rolled-up note is remembered rolled up (`collapsed` in its `stickies.json` entry, with its open
   height kept as `h`) and comes back that way after a restart.
3. Stacks: approved and built (see User Story 4).

### Sticky notes stay separate from the main window (added Dec 11)

Bringing the main window forward (clicking it, the Dock icon, Cmd+Tab or Show TinyNotes) brings only
the main window forward. Sticky notes stay where they were among other apps' windows. Clicking a
sticky note brings only that note forward. On macOS this needs `src/layers.rs`, because activating
an app raises all of its windows; Windows and Linux already raise only the clicked window.
Sticky notes have square corners everywhere, stacks and their strips included.

### Stickies view (added Dec 11)

A view under All Notes lists every note open as a sticky note, in front or stacked behind, hidden
or not. It shows only while at least one sticky note is open (or while it is the open view) and
updates as sticky notes open, close, stack and unstack. No keyboard shortcut.
