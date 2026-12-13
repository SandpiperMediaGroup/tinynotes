# Contract: library files

This is what TinyNotes reads and writes in the user's folder. Other tools (Obsidian, editors, agents
editing files directly) can rely on it.

## Notes

- Any `.md` file under the library, outside folders whose name starts with `.` and `node_modules`.
- Front matter is optional, delimited by `---` lines at the very top.
- Properties TinyNotes writes, and only when the user or an agent changes them:

| Property | Shape | Meaning |
| --- | --- | --- |
| `topics` | list, e.g. `topics: [Projects/Website refresh, Launches]` | Topic membership; `/` nests. A block list or a comma-separated string is also read. |
| `starred` | `true` | Starred. Removed (not set false) when unstarred. |
| `agent` | string | Last agent that created or changed the note. |
| `title` | string | Only when the title differs from the file name. |

- Writing a property replaces that key's lines in place (or appends the key at the end of front
  matter). All other lines are kept byte-for-byte. A note without front matter gains a block only when a
  property is set.
- Body edits rewrite only edited blocks (see research R4).

## App folder `.tinynotes/`

- `library.json`: `{"organize": "agent" | "folders" | "flat"}`.
- `topics.json`: `{"topics": [{"name": "...", "icon": "rocket"}]}`. Topics have no colors; an older
  `color` field is ignored and dropped on the next write.
- `conflicts/`: copies of versions that collided with a save.
- `AGENTS.md`: a short guide to this format for agents that edit the files without MCP (source:
  `src/agent-guide.md`). Written when missing; replaced only when it matches an earlier generated
  version word for word, so a user's edits stay.

## Trash

Deleted notes move to `.trash/<original relative path>`; an existing file there gets a numeric suffix.

## Agent prompt (Ask your agent)

```text
Organize my notes in <library path> for TinyNotes. Suggest 5 to 12 topics, with subtopics where they
help (write a subtopic as Parent/Child), and show me the plan first. Then add topics: [...] to each
file's front matter properties. A note can have more than one topic. Keep every other property and
all note text as it is. Don't move or rename files.
```
