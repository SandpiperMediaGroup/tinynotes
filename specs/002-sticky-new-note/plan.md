# Implementation Plan: New note from a sticky note, and sticky notes that stay

## Summary

A new module, `src/stickies.rs`, owns sticky windows: opening one, placing a new one beside another,
and the remembered list. `src/app.rs` keeps the note commands and calls into it.

## Design

- **Window identity**: labels stay `note-<hash of path>` and the URL stays `index.html?note=<path>`. A new
  sticky note adds `&fresh=1`, which the page drops after it opens with a blank title and the caret in it.
  A map from label to the note's current path follows renames, because a renamed note keeps its window.
- **Placement** (`stickies::beside`, pure and unit-tested): in the source window's monitor work area, try
  right of the source (12 logical px gap, same top), stepping further right past open sticky notes; then
  the same to the left; else 36 px down and right of the source, kept on screen. The new window copies the
  source's size. It's built hidden, placed, then shown, so it never flashes at the default spot.
- **Remembering**: `~/.tinynotes/stickies.json` = `{ "libraries": { "<folder>": [{ path, x, y, w, h }] } }`,
  outer position and inner size in physical pixels. Written on open, move and resize; an entry is removed
  when the window gets a close request while the app isn't quitting, and when its note is gone at startup.
  Quitting sets the existing `QUIT_FLUSHED` flag first, so quitting keeps the list.
- **Restoring**: at startup, after the tray and menus, every remembered note that still exists reopens
  without taking focus. A spot is used only if its top strip overlaps a monitor's work area.
- **Switching folders** destroys sticky windows without a close request, so they stay remembered for that folder.

## Sharing with TinyTasks

`src/stickies.rs` depends only on `library::data_dir()` and `library::root()`. TinyTasks can copy it,
pass its task id as the path, and point the file at `~/.tinytasks/stickies.json`.
