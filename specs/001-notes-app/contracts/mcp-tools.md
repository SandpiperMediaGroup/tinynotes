# Contract: `tinynotes mcp`

A stdio MCP server (JSON-RPC 2.0, one message per line), started by agents as
`<executable> mcp`. It works whether or not the app is running. `initialize` echoes the client's
protocol version (default `2025-06-18`) and records `clientInfo.name` as the agent name for writes.

Server instructions (sent in `initialize`): TinyNotes is the user's Markdown notes library. Search
before creating to avoid duplicates; prefer updating an existing note. Organize with topics
(`Parent/Child` for subtopics); reuse existing topics from `list_topics`. Never move or rename files.

All results are `content: [{type: "text", text}]`; the text is JSON for reads. Errors set
`isError: true` with a readable sentence and change nothing.

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_topics` | — | `[{name, count}]` including subtopics. |
| `list_notes` | `topic?`, `starred?`, `limit?` (default 50, max 500) | `[{path, title, topics, modified, agent}]`, newest first. |
| `search_notes` | `query`, `limit?` (default 20) | `[{path, title, topics, snippet}]`, title matches first. |
| `read_note` | `path` or `title` | `{path, title, topics, properties, body, backlinks}`. |
| `create_note` | `title`, `body?`, `topics?` (array) | `{path}`. Fails if a note with that title already exists, naming it. |
| `update_note` | `path`, and any of `body` (replace), `append` (adds a paragraph at the end), `title`, `add_topics`, `remove_topics`, `color` (a sticky note color, or `theme` to remove it) | `{path}`. `body` and `append` together are rejected. The whole request is checked first and written once, so a rejected request changes nothing. A new `title` is written as the `title` property; the path never changes. |
| `star_note` | `path`, `starred` (bool) | `{path}`. |
| `trash_note` | `path` | `{trashed: path}`. Moves the note to `.trash/` (as deleting in the app does), closing its sticky note first when the app is running. Only when the user asks to delete a note. |

Sticky note tools, for when the user asks to put a note on a sticky note or to look at or organize
their sticky notes. The MCP server can't reach the app's windows, so it writes a request to
`~/.tinynotes/sticky-requests/<id>.json` and waits for the running app's `<id>.reply` (starting the
app quietly if it isn't running; the app checks the AI access switch again). Positions and sizes are
logical desktop pixels. Each returns the sticky notes as they are afterwards:
`{hidden, screens: [{x, y, width, height}], stickies: [{front: {path, title}, behind: [{path, title}] (furthest first), x, y, width, height, rolled_up, showing}]}`,
top to bottom.

| Tool | Arguments | Does |
| --- | --- | --- |
| `list_stickies` | — | Nothing; reads them. |
| `open_sticky` | `path` or `title`, `x?`, `y?`, `width?`, `height?` | Opens the note as a sticky note (beside the others without x and y), or brings its sticky note forward, to the front of its stack. |
| `move_sticky` | `path`, any of `x`, `y`, `width`, `height` | Moves or resizes the window holding the note (a stack moves as one). |
| `arrange_stickies` | — | Arrange Sticky Notes: rows from the top right. |
| `stack_stickies` | `paths` (2 or more, front first) | One window holds them, the first in front. It's the window of the first one already open; other windows holding them close after saving. |
| `unstack_sticky` | `path` | Takes the note out of its stack, beside it. |
| `close_sticky` | `path` | Closes the note's sticky note (only that note in a stack). |
| `show_stickies` | `visible` (bool) | Hides or shows every sticky note. |

Compatibility: this is version 1 of the contract. Future tools are additive; existing argument names
will not change meaning.
