# TinyNotes

A small notes app for the Markdown you already have, and a sibling of
[TinyTasks](https://github.com/SandpiperMediaGroup/tinytasks).

Point it at a folder of Markdown, including an existing Obsidian vault, and just write. Notes sit in
**topics** instead of folders: one note can be in several topics, and topics nest. ⌘K finds anything
as you type. Your AI agents can search, read, and write notes over MCP, and you get a desktop
notification when one adds a note.

Built with Rust + [Tauri](https://tauri.app), like TinyTasks. Runs on macOS and Windows.

## Set it up with your agent

Give your Dot, Claude, Codex, or other agent this repository URL and ask:

> Set up TinyNotes for me: https://github.com/SandpiperMediaGroup/tinynotes
> Follow its agent setup guide, ask where my notes are, connect the agents I use,
> and remember when to use TinyNotes for my notes.

**Agents: start with the [agent setup guide](docs/agent-setup.md).** It covers installation,
choosing the notes folder, organizing an existing vault into topics, connecting tools, checking
access, and saving a durable usage instruction.

For several computers, we recommend keeping your notes in a **cloud-synced drive** you already use,
such as Google Drive, Dropbox, OneDrive, or iCloud Drive. Each computer runs its own app and selects
its local copy of that folder.

## Download

Download from the [latest release](https://github.com/SandpiperMediaGroup/tinynotes/releases/latest).

**Mac:** open the universal DMG (Apple silicon and Intel) and drag **TinyNotes.app** to
**Applications** before launching it. A ZIP download is also available. Both the app and DMG are
Developer ID signed, notarized by Apple, and carry their notarization tickets.

**Windows x64:** run the setup file, or extract the portable ZIP and run `tinynotes.exe`. The Windows
downloads aren't signed, so Windows may ask before opening them.

Or [build it from source](#build). Release maintainers can follow [the release guide](docs/RELEASING.md).

For MCP setup, the installed Mac executable will be `/Applications/TinyNotes.app/Contents/MacOS/tinynotes`.

## A look inside

Three columns and one header bar: topics, notes, and the note you're writing. These previews use
sample notes.

| Parchment · Light | Midnight · Dark |
| --- | --- |
| ![Parchment light: topics sidebar, note list grouped by day, and a note with a checklist](docs/screenshots/notes-light.png) | ![Midnight dark: the same note in dark mode](docs/screenshots/notes-dark.png) |

### Writing feels like rich text

Headings, lists, checklists, quotes, and code look formatted while you type; the file stays clean
Markdown. Select text for the floating format toolbar. Type `/` on a new line to insert a table, list,
heading, quote, code block or divider. The ⋯ menu at the top right of a note
picks one of three editing styles: **Rich text** (no Markdown symbols at all), **Markdown** (symbols show on
the line you're editing), or **Code** (the whole file as plain text). ⌘/ or ⌘⇧M cycles through them.

| Format toolbar | Search every note with ⌘K |
| --- | --- |
| ![Floating format toolbar over a selected heading](docs/screenshots/editing.png) | ![Search results with highlighted matches, titles first](docs/screenshots/search.png) |

### Compact controls

Group and order the list like TinyTasks, and find the less-used actions in **⋯**.

| Grouping and ordering | Note actions |
| --- | --- |
| ![Grouping and ordering popover](docs/screenshots/grouping.png) | ![Note actions menu with Show properties, Show in folder, and Move to trash](docs/screenshots/note-menu.png) |

### Themes, Settings, and sticky notes

Choose from twelve themes, then choose **Auto, Light, or Dark** independently: **Parchment, Solarized,
Paper, Forest and Midnight**, sharpened so every bit of text is easy to read, plus **Newsprint** (high
contrast), **Harbor** and **Tomato** (a sidebar in its own bold color), **Dusk** and **Sea glass**
(gradient sidebars and sticky notes), **Graphite** (cool neutral) and **Snowfall** (a holiday theme with
slow, faint snow, a winter landscape in the sidebar and lights along the top of the note; still when your
computer asks for less motion). Sticky notes take the theme's sticky color unless you pick another: the **⋯** on a sticky note shows a row of colors, like Windows Sticky Notes, and so does the same row under Style in a note's ⋯ menu. The color is saved in the note as a plain `color` property (yellow, green, pink, purple, blue or gray); the main window shows every note the same. The app icon, a folded sticky
note like TinyTasks', takes the theme's colors in the Dock, taskbar and tray (Windows and Linux) while
TinyNotes runs. Settings opens in its own window with a sidebar of
sections: Notes folder, Appearance, Keyboard shortcuts, Agents (connect AI apps on this computer in one click, or copy the MCP configuration) and
About (check for updates and install them in place, a link to this repository, and our other apps, TinyTasks and TimeCal). Any note opens as a sticky note that stays in sync with the main window.
The **+** on a sticky note (or ⌘N / Ctrl+N in it) starts a new note in the same topics as a sticky note
right beside it. Sticky notes stay where you left them and come back when TinyNotes starts again, until
you close them.
Right-click **Stickies** in the sidebar to hide every sticky note; an eye beside it shows they're
hidden, and clicking it brings them back. Hidden sticky notes stay hidden after a restart. To use
TinyNotes as sticky notes only, turn off **Open the main window at startup** in Settings › General;
the tray icon (Windows and Linux), the Dock (macOS) or opening TinyNotes again brings it back.
Roll a sticky note up to its title strip, line them all up from the top right of the screen with **Arrange Sticky Notes**, or hide
and show them together from **File › Sticky Notes** (or the tray icon on Windows and Linux). Drag one sticky note onto
another to **stack** them in one window, with every title showing in a strip; rest on a title to
preview that note, click it to bring the note forward. Drag any strip to move the whole stack, right-click a
strip to unstack that note, and X closes only the front note. Double-click a
sticky note's corner to set it back to the default size.

**Pasting into Rich text** keeps headings, lists, links, bold and italic from web pages and Word as
Markdown. Note titles stay plain text.

After you've used TinyNotes for a few days, a small card in the corner asks once whether you'd like to star it
on GitHub. **Later** brings it back one more time; starring or closing it means it never comes back.
What it remembers stays on your computer.

**Copying keeps formatting.** Copy text, pick **Copy note** in a sticky note's **⋯**, or use **Copy Note**
(⇧⌘C) and it pastes into OneNote, Word, Outlook or email as formatted text: headings, lists,
checklists (☐ ☑), tables, links and images. Plain-text places get the Markdown.
**Copy All Sticky Notes** copies every open sticky note at once, each under its title, so a desk of
sticky notes moves into a OneNote page in one paste.

| Settings | Solarized sticky note |
| --- | --- |
| ![Settings window with appearance modes and theme cards](docs/screenshots/settings.png) | ![Solarized sticky note showing a checklist](docs/screenshots/sticky-note.png) |

## Using it

- **Choose your folder** the first time you open TinyNotes. It can be empty, a folder of Markdown,
  or an Obsidian vault. TinyNotes never moves or renames your files; saving changes only the parts
  you edited, so tables, callouts, embeds and anything it doesn't render stay byte-for-byte.
- **Organize an existing library** the way you like. On first start a welcome window asks for your notes folder, then offers three choices: **Ask your agent**
  (recommended) copies a short prompt for your AI agent, which reads your notes and adds a `topics:`
  property to each file; **Use my folders** shows top-level folders as topics and subfolders as
  subtopics, without changing files; **Start flat** shows everything in All Notes. Change it later with
  **File › Organize Topics…**.
- **Pick a look and connect your AI apps** right after: the welcome window shows the theme cards, then
  lists AI apps found on this computer (Claude, Claude Code, Codex, Cursor, VS Code, Windsurf, Gemini
  CLI) with a switch each that adds TinyNotes to that app's settings for you, plus one switch that turns
  all AI access off. Both can be skipped and changed later in Settings.
- **The sidebar button** at the left of the header hides the sidebar, then the note list, for just the
  note (⌘\\ steps through). Drag a column's edge to resize it. In a narrower window the same button opens
  the sidebar over the list, and below that the window shows the list or the note.
- **Voice notes**: the microphone at the top of a note records into it, where the caret is, and so does
  **Record here** in the right-click menu, where you clicked. Pause for as
  long as you like, keep typing, or open other notes meanwhile. When you stop, the recording plays right
  there, and it's an ordinary .m4a file (about 30 MB an hour on a Mac, 45 MB on Windows) in the `Recordings/` folder of
  your notes folder. If TinyNotes or the computer stops while recording, what was said until then is in the note the next
  time you open it.
- **Screenshots and clips while recording**: when another app is in front, a small bar floats over it with the time,
  Pause, a snip button and Stop, and never takes the keyboard from it. Snip: draw a frame, or click for the
  whole screen, choose Screenshot or Clip, then Start. A screenshot goes into the note, and once there's a
  transcript it moves to where you were talking about it. Under **Settings › Recording** you can choose keys
  that start and stop a recording from any app, and keys that snip. The snip keys only work while recording.
  macOS asks for Screen Recording permission the first time. On Linux, snipping and the keys need X11.
- **Clips** record the frame while you talk and use the app in it. Only a red line shows around it. Stop clip
  ends it and the recording goes on. The clip goes into the note as an
  MP4 file, and playing it there plays what you said meanwhile. Pausing pauses both. Clips need macOS 12.3
  or newer, and on Linux `ffmpeg`. Without `ffmpeg` on Linux, or on a Windows N without its Media Feature Pack, recordings
  are WAV files, about 350 MB an hour.
- **One block**: a recording, its screenshots, clips and words belong together. Point at them to see a frame
  around them, and drag or remove all of it with the handle beside the playbar.
- **Transcripts**: under a recording, TinyNotes offers to write down what was said. That needs a speech
  model, a 660 MB download you do once, and then it all happens on your computer: the recording is never
  sent anywhere. If you have Parakeet v3 already, from Handy for example, **Locate…** uses that folder. The text goes into the note in paragraphs, with a link to a transcript that has a time
  on every sentence. Click a time to listen from there. Those transcripts are notes in `Recordings/`,
  under the topic Recordings: search finds them and notes can link to them, but they stay out of All Notes. The microphone and the
  model are in **Settings › Recording**. Not available on Intel Macs, or before macOS 13.4.
- **Move and remove blocks**: point at a paragraph, list item, table, image or recording and a handle appears
  beside it. Drag it to move the block, with whatever is nested under a list item. Click it to duplicate or
  remove the block. Removing a recording moves its audio and transcript to `.trash/` in your notes folder,
  unless another note still uses them, and keeps the words in the note or takes them along, as you choose.
- **Images** in your notes show inline, both `![[photo.png]]` and `![alt](photo.png)`, found the way
  Obsidian finds them. Paste or drop an image into a note to save it in an `attachments/` folder next to
  the note. An image from the web shows as a button until you click it, so opening a note never
  contacts another site.
- **New note** at the top of the sidebar starts a note, in the open topic when you're in one. A new note
  you leave without a title or text goes away on its own.
- **Double-click** empty space in the note list to start a note, or in the sidebar to add a topic.
- **Topics** live in the sidebar. A topic shows its own notes plus its subtopics' notes. Clicking a topic
  opens it and shows its subtopics; click it again to fold them. Hover a topic to swap its icon for a
  chevron that folds or unfolds its subtopics without opening it. Right-click a topic to add a subtopic,
  rename it, or remove it; removing a topic never deletes notes. Add a note to more topics with the
  chips under its title.
- **Grouping and ordering** work as in TinyTasks: group by Updated, Topic (a note's first topic) or
  Agent, click a group's heading to fold it, and the reverse buttons flip groups or notes.
- **Display properties** (the sliders button) show or hide each row's preview, topics, agent and
  time. In a narrow list the time moves under the title, as in TinyTasks.
- **All Notes, Starred, and From Agents** are the fixed views above Topics (⌘1, ⌘2, ⌘3). Starred
  and From Agents appear once they have notes.
- **Stickies** sits under All Notes while any note is open as a sticky note, including notes
  stacked behind another, and lists just those notes.
- **The menu bar** holds everything else. **File** has New Note, New Topic, Open as Sticky Note, Sticky Notes (copy all, arrange, hide or show), your
  notes folder with Change Folder… and Reveal in Finder, and Organize Topics…. **View** has the views,
  Show Sidebar (⌃⌘S), Show Properties (⌥⌘P), Wide Width, Editing Style, Group By, Order By and Text Size (⌘=, ⌘−,
  ⌘0). **Help** has TinyNotes Basics, Keyboard Shortcuts and Connect Your Agents…. Settings also shows
  the notes folder with **Change folder…**.
- **An open note has no header bar.** Star and ⋯ sit at its top right, topics sit under the title,
  and as you scroll, text runs up under them and they sit on a small island. The ⋯ menu opens the note as a
  sticky note, copies it, adds a topic, shows properties, turns on wide width, picks the editing style and text size, shows the file,
  or moves it to the trash. Wide width is one switch for the whole app: when it's on, every note fills
  the pane; when it's off, every note keeps the regular reading width.
- **⌘K** (Ctrl+K on Windows) searches every note as you type: all words must match, titles rank first,
  accents don't matter, and arrow keys plus Enter open a result. If no note has that exact title, a **Create** row at the end
  of the results makes one.
- **Write** with Markdown shortcuts: type `#`, `-`, `1.`, `[]` or `>` and a space at the start of a
  line. ⌘B, ⌘I, ⌘E and ⌘K format the selection. Link notes with `[[double brackets]]`: typing `[[`
  opens a list of matching notes. Click a link to open its note; when there isn't one yet, TinyNotes
  offers to create it. **Linked mentions** at the bottom of a note shows every note that
  links to it, and the bottom corner shows its backlinks, words and characters.
- **Find in note** (⌘F, or Ctrl+F on Windows) marks every match in the open note and can
  replace one or all of them.
- **All commands** (Edit › All Commands…, or the menu button on Windows and Linux) lists every action
  in one searchable list.
- **The title** is the file name. Renaming a note renames the file, unless other notes link to it or
  the file already sets a `title:` property; then TinyNotes writes the property instead.
- **⋯** shows the note's properties (hidden by default), reveals it in its folder, or moves it to
  `.trash/` in your notes folder. **Undo** brings it back.
- **Going back to a note** returns to where you were in it, with its undo history.
- **The editor** is CodeMirror, drawn to look like rich text. It edits the Markdown text itself, so
  anything you don't touch is saved byte-for-byte.
- **Settings** opens in its own window (⌘, on Mac; Ctrl+, elsewhere). Pick a section in its sidebar;
  **Keyboard shortcuts** has the full list. Settings reopens at the section you used last.
- **Closing the window** keeps TinyNotes running. On a Mac, click it in the Dock to bring the window
  back, and quit with ⌘Q; TinyNotes adds no menu bar icon. On Windows and Linux it goes to the tray,
  whose menu brings it back, starts a new note or quits.

## Connect your agents

The same binary is the MCP server: `tinynotes mcp`, using local stdio transport. Creating or updating
a note through MCP starts the app in the tray if it isn't running. Use the installed executable's
absolute path; Settings shows it with a configuration you can copy.

Claude Code:

```bash
claude mcp add --scope user tinynotes -- /absolute/path/to/tinynotes mcp
```

Codex:

```bash
codex mcp add tinynotes -- /absolute/path/to/tinynotes mcp
```

Dot, Claude Desktop, and other clients: use the client's local MCP settings and the same command and
`mcp` argument. For clients accepting the `mcpServers` JSON format:

```json
{ "mcpServers": { "tinynotes": { "command": "/absolute/path/to/tinynotes", "args": ["mcp"] } } }
```

Agents get `list_topics`, `list_notes`, `search_notes`, `read_note`, `create_note`, `update_note` and
`star_note`. When you ask, they can also see, open, move, arrange, stack and unstack your sticky notes
(`list_stickies`, `open_sticky`, `move_sticky`, `arrange_stickies`, `stack_stickies`,
`unstack_sticky`, `close_sticky`, `show_stickies`), so "put that on a sticky note" works from a chat.
Those need TinyNotes running and start it quietly if it isn't. See [the tool contract](specs/001-notes-app/contracts/mcp-tools.md). Save an instruction
like this in each agent's persistent memory or instructions (for example `CLAUDE.md` or `AGENTS.md`):

> When I ask you to write something down, keep notes, or look up what I wrote, use the TinyNotes MCP.
> Search before creating a note, prefer updating an existing note, and reuse existing topics.

## Your notes are Markdown files

Every `.md` file in the folder you choose is a note. Hidden folders such as `.obsidian` and `.trash`
are skipped. TinyNotes reads Obsidian-style properties, tags, aliases, and wikilinks, and writes only
these properties, only when you change them:

```markdown
---
topics: [Home/Kitchen, Budget]
starred: true
agent: claude-code
---
```

| In the file | Means |
|---|---|
| `topics: [A, B/C]` | The note's topics; `B/C` is subtopic C of B |
| `title:` | The note's title when it differs from the file name |
| `starred: true` | Shows in Starred |
| `agent:` | Which agent created the note; none means you did |

Topics with no notes yet are kept in `<folder>/.tinynotes/topics.json`. If a note changes on disk
while you're editing it, TinyNotes keeps the other version in `<folder>/.tinynotes/conflicts/`
instead of overwriting it. Local settings stay in `~/.tinynotes`; sync the notes folder, not that
settings folder. See [the library format](specs/001-notes-app/contracts/library-format.md).

## Build

Needs [Rust](https://rustup.rs) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
for your operating system (on Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev
libayatana-appindicator3-dev libxdo-dev libasound2-dev`).

```bash
cargo build --release
```

Run `target/release/tinynotes` and it opens. For an installer (and on macOS, where notifications need a
bundled `.app`), use `cargo install tauri-cli --version "^2"` then `cargo tauri build`.

## Checks

`cargo test` covers front matter edits, the library, links, search speed, and update checks. After
`cargo build`, run `python3 scripts/mcp-smoke.py target/debug/tinynotes` for the real agent protocol
with temporary folders. With Playwright installed, `node scripts/ui-smoke.cjs` exercises the UI with a
mocked desktop bridge. `PLAYWRIGHT_MODULE` and `PLAYWRIGHT_CHROMIUM_EXECUTABLE` may point to an
existing install. `TINYNOTES_DATA_DIR` and `TINYNOTES_LIBRARY` override the settings folder and notes
folder for isolated checks, and `TINYNOTES_NO_LAUNCH=1` stops MCP from starting the app.

`node scripts/panes-smoke.cjs` checks hiding and resizing the sidebar and list and the narrow layouts.
`node scripts/cm-smoke.cjs` checks the editor and its editing styles, and `node scripts/rich-smoke.cjs`
checks typing, deleting and formatting in Rich text. `node scripts/touches-smoke.cjs`
checks the `[[` list, find and replace in a note, the word count, all commands, and creating a note
from search, and `node scripts/flow-smoke.cjs` checks links, new notes, trash and going back to a
note. CodeMirror is
bundled into `ui/vendor/codemirror.js`, committed so the app needs no build step; after changing
`ui-src/codemirror-entry.js` or the versions in `package.json`, run `npm install` and
`npm run build:codemirror`.

`node scripts/docs-screenshots.cjs` refreshes the README previews from the current UI using fictional
notes. It does not open or modify your real notes.

## Specs

TinyNotes is specified with [Spec Kit](https://github.com/github/spec-kit), like TinyTasks. Start at
[specs/README.md](specs/README.md).

## Contributing

PRs welcome. Keep it tiny.

## License

Copyright (c) 2026 Sandpiper Media Group.

TinyNotes is licensed under the [GNU Affero General Public License v3.0](LICENSE)
(AGPL-3.0-only). If you distribute TinyNotes, or a modified version, or run a modified version
as a network service, you must make your source available under the same license. An
[additional permission](LICENSE-EXCEPTION.md) covers the Microsoft Visual C++ runtime files in the Windows downloads.

Transcripts are made with [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), in the [ONNX version](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx) by Ilya Stupakov. TinyNotes downloads it when you ask; it isn't part of this repository.

`ui/vendor/codemirror.js` bundles [CodeMirror 6](https://codemirror.net) and [Lezer](https://lezer.codemirror.net), © Marijn Haverbeke and others, under the MIT license.

Everyone else whose code is in TinyNotes, with their licenses: [open source credits](THIRD-PARTY-NOTICES.txt).
