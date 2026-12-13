<!-- Written by TinyNotes, which updates this file when its format changes. If you edit it, TinyNotes leaves it alone. -->
# Notes for agents

This folder is a TinyNotes library: the user's notes as plain Markdown. You may read and edit the
files directly. If the TinyNotes MCP server (`tinynotes mcp`) is connected, prefer its tools; they
follow these rules for you.

## Notes

- Every `.md` file is a note, except in folders whose name starts with `.` and in `node_modules`.
- Notes are flat in the app. Subfolders are fine, but don't move or rename files to organize them;
  use topics instead.
- A note's title is its file name without `.md`, unless a `title` property is set.
- Links between notes are `[[Note title]]` wikilinks or ordinary Markdown links to `.md` files.
- Pasted images are saved in an `attachments/` folder beside the note.
- Deleted notes go to `.trash/` with their path kept.

## Properties (front matter)

TinyNotes reads these keys from the YAML block at the top of a note:

```yaml
---
title: Trip plan            # only when it differs from the file name
topics: [Travel, Work/Q1]   # a list; Parent/Child is a subtopic
starred: true               # leave the key out when not starred
color: green                # sticky note color: yellow, green, pink, purple, blue or gray
agent: claude               # who last changed the note through MCP
---
```

- A note can have any number of topics. `Work/Q1` puts it in Q1 under Work, and Work is shown
  even if no note names it alone. Topic names can't contain `[ ] , #`.
- `tags` and `aliases` are read for search, the Obsidian way. Every other property is kept as is.
- Leave out `color` for the theme's sticky color. Nothing else uses it.

## The `.tinynotes` folder

App state that travels with the notes. Don't edit it unless the user asks.

- `topics.json`: topics saved without notes yet, and each topic's icon.
- `library.json`: how topics were set up. `"organize": "folders"` means each note's folder also
  counts as a topic.
- `conflicts/`: when the same lines changed in two places, both versions are kept here as JSON
  (`path`, `base`, `mine`, `theirs`) until the user picks one in the app.

## Editing

- Change only the lines you need. Keep every other property, wikilink, embed, table, callout, HTML
  and blank line exactly as it is.
- Read a note again right before writing it; the user may have it open, and TinyNotes picks up
  your change live.
- Write a new note as a new `.md` file whose name is its title. Add `topics` that already exist
  before inventing new ones.
