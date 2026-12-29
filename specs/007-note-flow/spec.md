# Feature Specification: Going from note to note

**Feature Branch**: `007-note-flow`

**Created**: 2026-12-24

**Status**: Built; needs a pass by hand on macOS and Windows

**Input**: The owner: "Keep looking through TinyNotes to find more bugs, doing so hands on. Also talking
UX bugs." The list below was proposed after using the app by hand, and approved in full.

## User Scenarios & Testing

1. Clicking a link opens it, also when the caret is on its line. Dragging from a link selects text.
2. A new note left without a title or text is removed when another note opens, the window closes or its
   sticky note closes. It isn't moved to the trash, since there is nothing in it.
3. Clicking a link to a note that doesn't exist says so and offers **Create note**.
4. Move to trash opens the next note in the list and offers **Undo** for ten seconds. Undo puts the file
   back where it was, or beside a file that has taken its place.
5. ⌘F (Ctrl+F) finds in the open note, in the main window and in sticky notes.
6. A new note's title is a faint "Untitled" until something is typed.
7. A new note always shows in the list: from Starred, Stickies and From Agents the list goes to All
   Notes, and a folded group that holds the note opens.
8. Up and Down move through menus, Left and Right along a row of buttons, and Escape goes back to where
   the menu came from. Enter on a note in the list puts the caret in its text.
9. Going back to a note returns to the same scroll position and caret, with its undo history. Changes made
   to the file meanwhile are taken in first.
10. The first welcome screen fits its window, button included. "Organize your notes" opens by itself
    once for a folder; Organize Topics… in the menu opens it again.
11. A note whose file is renamed or moved outside TinyNotes stays open, sticky notes included.
12. Search ignores accents, in both directions. Find in note doesn't, so Replace stays exact.
13. In Code style the text box is as tall as its text, and Find and Replace work.
14. A new subtopic is typed under its parent. The format toolbar fits a sticky note. A row with more than
    three topics shows two and how many more.

### Edge cases

- Only notes made in the open window and still exactly as made are removed. A note with a star, a color, any
  other property, a real title or any text stays, and so does one open as a sticky note.
- A renamed file is recognized by its text, size and modified time. When two files fit equally well,
  the note closes with a message, as for a deleted file.
- Undo history is kept while the app runs, for the last 50 notes, and not in Code style.
