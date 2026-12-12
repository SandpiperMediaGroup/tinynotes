# Feature Specification: Present Marp slide decks

**Feature Branch**: `006-marp-slides`

**Created**: 2026-12-12

**Status**: Built (TinyNotes only; TinyTasks doesn't need it)

**Input**: Evan: "Support for MARP built in, so that if someone opens a MARP .md file, they get a play
button in the header bar next to the star and dots. Plus a right click context menu action." Then:
"that would be something exposed via MCP, so that an agent can see and create slideshows/presentations
for a user."

## User Scenarios & Testing

### User Story 1 - Present a deck (Priority: P1)

1. **Given** a note whose front matter has `marp: true`, **Then** a play button shows left of the star,
   and its row's right-click menu and All commands offer **Present slides**. Other notes show neither.
2. **When** the person presses it, **Then** a full-screen window shows the first slide, rendered by
   Marp (built-in themes, directives, `paginate`, background images, math). Unsaved typing is saved first.
3. Arrow keys, Page Up/Down, space, Enter and a click move between slides; Home and End jump; Esc (or
   ⌘W / Ctrl+W) closes the window. Moving the mouse shows small back, count, next and close controls
   that fade when it rests. These keys exist only in the slide window, so no app shortcut is added.
4. Pictures beside the note load as they do in notes. Links open in the browser. Web fonts in themes
   are skipped and emoji stay as text, so presenting loads nothing from the web except web images the
   deck itself names.
5. **Given** the note changes while presenting (here, elsewhere or by an agent), **Then** the slides
   update and stay on the same slide.
6. Presenting never writes to the note.

### User Story 2 - Agents make and present decks (Priority: P1)

1. `create_note` with `slides: true` writes `marp: true`; its description teaches Marp's syntax.
2. `update_note` with `slides` turns a note into a deck or back.
3. `list_notes` reports `slides` per note and filters with `slides: true`.
4. `present_slides` opens a deck in the running app (starting it quietly if needed), and refuses notes
   that aren't decks.

### User Story 3 - Edit a deck as Markdown (Priority: P1)

Evan picked this over locking decks to Markdown or keeping rich text.

1. **Given** a deck, **When** it opens, **Then** it uses the Markdown editing style, whatever style
   ordinary notes use. Picking a style while a deck is open sets it for decks only (`deckMode`), and
   picking one on another note sets it for ordinary notes only (`editMode`).
2. Each `---` between slides carries a faint "Slide N" at the right.
3. An HTML comment (`<!-- _class: lead -->`, speaker notes) ends at its `-->`, so a heading right below
   it stays a heading, and it shows as quiet monospace text without `<!-- -->`. List previews skip it.

## Out of scope for now

Custom theme CSS files, a presenter view with speaker notes and a timer, exporting to PDF or PowerPoint,
and choosing the display.
