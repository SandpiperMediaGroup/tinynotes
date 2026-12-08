# Data Model: TinyNotes notes app

## Library

| Field | Description |
| --- | --- |
| `root` | Absolute folder path chosen by the user. Stored in `~/.tinynotes/library` (one line). `TINYNOTES_LIBRARY` overrides it for tests and agents. |
| `organize` | `agent`, `folders`, or `flat`. Stored in `<root>/.tinynotes/library.json`. Absent means not chosen yet (the import choice is offered). |
| `topics.json` | `<root>/.tinynotes/topics.json`: `{ "topics": [ { "name": "Projects/Website refresh", "color": "#9a6510" } ] }`. Holds empty topics and colors. |
| `conflicts/` | `<root>/.tinynotes/conflicts/`: other versions kept when a save collided. |
| `.trash/` | `<root>/.trash/`: notes moved here on delete (Obsidian's convention). |

Scanning skips any folder whose name starts with `.` and `node_modules`.

## Note

| Field | Source | Notes |
| --- | --- | --- |
| `path` | relative path, `/` separators | Identity. Unique. |
| `title` | `title` property, else file stem | |
| `body` | text after front matter | |
| `props` | front matter, in file order | Values shown as text. |
| `topics` | `topics` property (list or comma string) | `Parent/Child` = subtopic. Folder topics are added in `folders` mode (not written). |
| `tags` | `tags` property plus `#tags` in body | Lowercased for search. |
| `starred` | `starred: true` | |
| `agent` | `agent` property | Set by MCP writes. |
| `links` | `[[target]]`, `[[target|label]]`, `[[target#h]]`, `[x](target.md)` | Resolved to paths. |
| `modified` | file modified time (ms) | Used for Recent, grouping, and conflict checks. |
| `preview` | first non-empty body line, stripped of syntax | |

### File layout

```markdown
---
title: Launch day notes        # optional; written only when it differs from the file name
topics: [Projects/Website refresh, Launches]
starred: true
agent: claude-code
status: final                  # any other properties are preserved
---
# Launch day notes

Everything we decided for launch day. The [[Redirect map]] is final. #launch
```

### Validation rules

- A title must not be empty after trimming. File names replace `/ \ : * ? " < > |` and leading dots
  with `-`; a numeric suffix (` 2`) avoids collisions.
- Paths from the UI or agents must be relative, must end in `.md`, must not contain `..`, and must
  resolve inside `root`.
- Topic names are trimmed segments separated by `/`, each 1–80 characters, without `[ ] ,` or newline.

## Topic

| Field | Description |
| --- | --- |
| `name` | Full path, e.g. `Projects/Website refresh`. |
| `label` | Last segment. |
| `parent` | Name without the last segment, or none. |
| `color` | From `topics.json`, else a stable color from the TinyNotes palette by name. |
| `count` | Notes in the topic or any subtopic (each once). |

### State transitions

- **Create**: added to `topics.json`.
- **Rename** `A` → `B`: every note's `topics` entry equal to `A` or starting with `A/` is rewritten; the
  `topics.json` entries follow.
- **Remove**: the entry and its subtopics are removed from every note's `topics` and from
  `topics.json`. Notes stay.

## Link

Outgoing links per note; backlinks ("Linked mentions") are computed from all notes' links on load.
Resolution order for `[[Target]]`: exact relative path (with or without `.md`), then file stem match
(shortest path wins), then `title` or `aliases` match, case-insensitive.
