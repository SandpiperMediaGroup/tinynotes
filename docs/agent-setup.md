# Set up TinyNotes for a user

Use this guide when the user asks you to set up TinyNotes from
https://github.com/SandpiperMediaGroup/tinynotes. Adapt it to the tools and permissions available
in your agent client. A repository URL gives you instructions; it does not install an app, connect
tools, or save a memory by itself.

## 1. Establish the user's setup

Inspect the operating system and any existing TinyNotes installation or MCP connection first. Reuse a
working installation and keep unrelated agent settings.

Ask the user:

> Which folder holds your notes? TinyNotes works on plain Markdown files, including an existing
> Obsidian vault, and never moves or renames them. For several computers, use a folder in a
> cloud-synced drive you already use. Which agents should I connect?

Wait for the answer. Do not guess a cloud provider or path.

## 2. Install the app

No packaged release exists yet. Build from source:

```sh
git clone https://github.com/SandpiperMediaGroup/tinynotes && cd tinynotes
cargo install tauri-cli --version '^2' --locked   # once
cargo tauri build                                   # macOS: --bundles app
```

On macOS copy `target/release/bundle/macos/TinyNotes.app` to `/Applications`. Agents need the
executable inside the bundle: `/Applications/TinyNotes.app/Contents/MacOS/tinynotes`. On Windows use
the built `tinynotes.exe` from a permanent folder. Settings shows the exact path and a copyable MCP
configuration.

## 3. Choose the notes folder

Open TinyNotes and choose the folder in the first screen (later: click the title, then **Change
folder…**). The choice is stored in `~/.tinynotes/library` and is shared with the MCP server.

If the folder has notes but no topics, TinyNotes offers three ways to organize it. If the user picks
**Ask your agent**, they will hand you a prompt like this one:

> Organize my notes in <folder> for TinyNotes. Read .tinynotes/AGENTS.md there first. Suggest 5 to 12 topics, with subtopics where they help
> (write a subtopic as Parent/Child), and show me the plan first. Then add topics: [...] to each
> file's front matter properties. A note can have more than one topic. Keep every other property and
> all note text as it is. Don't move or rename files.

`.tinynotes/AGENTS.md` in the notes folder explains the file conventions (topics, properties, the
app folder) for agents working on the files directly; TinyNotes writes it when it opens the folder.

Show the plan, wait for approval, then edit only the `topics` property (directly, or with
`update_note` and `add_topics`).

## 4. Connect your agents

For Claude (desktop), Claude Code, Codex, Cursor, VS Code, Windsurf and Gemini CLI the user can do this
themselves: the welcome window's last step, or **Settings › Agents**, has a switch per app found on the
computer that adds the entry below to that app's settings file, or removes it (keeping everything else
and leaving a `.bak` copy). Codex gets a `[mcp_servers.tinynotes]` table in `~/.codex/config.toml`;
VS Code gets a `servers` entry with `"type": "stdio"`.

A main switch, **Let AI assistants use your notes**, turns all access off at once: while it's off,
`tinynotes mcp` still starts but answers every tool call with an error saying access is off (the
setting is the file `~/.tinynotes/ai-access`, which says `on` or `off`; if it can't be read or
says anything else, access counts as off until it's set again). Otherwise, or for any other client:

Add a stdio MCP server named `tinynotes` with the executable and the argument `mcp`:

```json
{ "mcpServers": { "tinynotes": { "command": "/Applications/TinyNotes.app/Contents/MacOS/tinynotes", "args": ["mcp"] } } }
```

Tools: `list_topics`, `list_notes`, `search_notes`, `read_note`, `create_note`, `update_note`,
`star_note`, `trash_note` (only when the user asks to delete a note; it goes to `.trash/`), and sticky note tools for when the user asks: `list_stickies`, `open_sticky`,
`move_sticky`, `arrange_stickies`, `stack_stickies`, `unstack_sticky`, `close_sticky`,
`show_stickies`. For "put that on a sticky note", find or create the note, then `open_sticky` it.
The sticky note tools work through the running app (they start it quietly if needed) and return the
sticky notes as they are afterwards, in logical pixels. `update_note` checks the whole request first and writes the note once, so a rejected
request changes nothing; `color` sets the sticky note color (`theme` removes it); a new title goes in the `title` property, and note paths never change.
Replacing a note's whole `body` needs the `revision` that `read_note` returned: if the note changed
since (the user typing in it, say), nothing is replaced and the agent is asked to read it again.
`append` needs no revision, since it adds to the note as it is when written.
The server works whether or not the app is running; creating or updating a note
starts the app quietly in the background if it isn't, so the user gets a notification for new notes.

## 5. Check access

Call `list_topics` and `search_notes` with a word the user knows is in their notes. Then, with the
user's permission, create a test note and confirm it appears in the app within a few seconds.

## 6. Remember when to use TinyNotes

Save a durable instruction in your memory, for example:

> When I ask you to write something down, keep notes, or look up what I wrote, use the TinyNotes MCP.
> Search before creating a note, prefer updating an existing note, and reuse existing topics.
