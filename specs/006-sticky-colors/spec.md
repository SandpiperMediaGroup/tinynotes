# Feature Specification: Sticky note colors

**Feature Branch**: `006-sticky-colors`

**Created**: 2026-12-12

**Status**: Built (same change in TinyTasks)

**Input**: Evan, with a screenshot of the Windows Sticky Notes ⋯ menu: "We can have this for both tasks
and notes opened as stickies. A color picker like windows color picker for the new stickies they have.
In the app view, we can add that to the right click context menu/dots under style." Then: "the notes in
app view wouldn't show any difference. It's a color property in the yaml frontmatter on a note", so
that a filter by color (or any property) stays possible later.

## User Scenarios & Testing

### User Story 1 - Color a sticky note (Priority: P1)

1. **Given** a sticky note, **When** the person clicks its ⋯, **Then** a row of seven colors opens below
   it: the theme's sticky color first, then yellow, green, pink, purple, blue and gray. The current one has
   a check mark.
2. **When** they pick one, **Then** the note takes that color right away and the menu closes.
3. The note's file gets `color: purple` in its front matter; nothing else in the file changes.
   Picking the theme's color removes the property.
4. Each color has a light and a dark tone, so text reads the same in light and dark appearance.

### User Story 2 - From the main window (Priority: P1)

1. **Given** a note in the main window, **When** the person opens its ⋯ menu, **Then** **Color** sits
   right under **Style** with the same colors as small dots.
2. Right-clicking a note in the list shows the same **Color** row for that note.
3. The main window looks the same whatever a note's color; an open sticky note of that note recolors.

### Edge cases

- A `color` property the app doesn't know (Obsidian plugins, a typo) is left alone and the note keeps the
  theme's color until another is picked.
- A note that can't be written (read-only, not UTF-8) shows the usual error and keeps its color.
