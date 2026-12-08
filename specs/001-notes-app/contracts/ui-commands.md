# Contract: window ↔ backend commands

Called from `ui/` with `window.__TAURI__.core.invoke(name, args)`. Errors are strings shown in the
notice bar. The backend emits `notes-changed` whenever the library changes (from any source).

| Command | Arguments | Returns |
| --- | --- | --- |
| `library_state` | — | `{root, short, organize, chosen, missing, isVault, noteCount}` |
| `pick_library` | — | `null` (cancelled) or `library_state` |
| `set_organize` | `mode` (`agent`/`folders`/`flat`) | `library_state` |
| `agent_prompt` | — | prompt text for Ask your agent |
| `list_notes` | — | `[NoteSummary]`: `{path, title, preview, topics, tags, starred, agent, modified}` |
| `list_topics` | — | `[{name, label, parent, color, count}]` |
| `search` | `query` | `[{path, title, snippet:{pre,hit,post}, score}]` |
| `read_note` | `path` | `{path, title, raw, body, props:[[k,v]], topics, starred, agent, modified, backlinks:[{path,title}]}` |
| `resolve_link` | `target`, `from` | `path` or error |
| `create_note` | `title`, `topics` | `read_note` result |
| `save_note` | `path`, `raw`, `expected_modified` | `{path, modified, notice?}` |
| `set_title` | `path`, `title` | `{path, modified}` |
| `set_note_topics` | `path`, `topics` | `{path, modified}` |
| `set_starred` | `path`, `starred` | `{path, modified}` |
| `trash_note` | `path` | `null` |
| `create_topic` | `name` | `list_topics` |
| `rename_topic` | `name`, `new_name` | `list_topics` |
| `remove_topic` | `name` | `list_topics` |
| `open_sticky` / `close_note` / `drag_note` | `path` / — / — | `null` |
| `reveal_note` | `path` | `null` (opens the containing folder) |
| `open_link` | `url` | `null` (allow-listed schemes only, as TinyTasks) |
| `open_settings` / `close_settings` / `app_info` | — | as TinyTasks |

Titles: `set_title` updates the note's first `# heading` when the note starts with one. If the file
name matched the old title and no other note links to it (a note just created, typically), the file is
renamed to match the new title in the same folder and the new `path` is returned. Otherwise the file
keeps its name and the `title` property is written. Links are never broken by a title change.
