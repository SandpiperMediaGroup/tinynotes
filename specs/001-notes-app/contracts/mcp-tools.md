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
| `update_note` | `path`, and any of `body` (replace), `append` (adds a paragraph at the end), `title`, `add_topics`, `remove_topics` | `{path}`. `body` and `append` together are rejected. The whole request is checked first and written once, so a rejected request changes nothing. A new `title` is written as the `title` property; the path never changes. |
| `star_note` | `path`, `starred` (bool) | `{path}`. |

Compatibility: this is version 1 of the contract. Future tools are additive; existing argument names
will not change meaning.
