# Working on TinyNotes

Instructions for coding agents (Claude Code, Codex, Cursor and others) working in this repository.
The rules that outrank everything here are in [.specify/memory/constitution.md](.specify/memory/constitution.md).

## What this is

TinyNotes is a desktop notes app for a folder of plain Markdown files, including large Obsidian
vaults. It is the sibling of [TinyTasks](https://github.com/SandpiperMediaGroup/tinytasks) and should
look and behave like it: same themes, header menu, sizes, sticky notes and agent setup.

- **Rust + Tauri 2** in `src/`: `app.rs` (window, tray and commands), `menu.rs` (the menu bar on macOS, the header's menu button on Windows and Linux; items send a `menu` event to the main window), `library.rs` (reading and writing
  notes), `clipboard.rs` (rich copy), `arrange.rs` (sticky notes as a group), `stacks.rs` (sticky note stacks), `layers.rs` (keeps sticky notes back when the main window comes forward on macOS), `frontmatter.rs`, `images.rs` (finding and saving images), `capture.rs` (the recording bar over other apps, and the screenshot picker), `film.rs` (records an area of the screen to an MP4 with each system's encoder), `screen.rs` (what each system does its own way for those: reading the screen, windows that take no focus), `notemenu.rs` ("Record here" in the system's right-click menu in a note), `hotkey.rs` (starting and stopping a recording from any app), `recorder.rs` (`tinynotes record`: the microphone, in a process of its own), `sound.rs` (makes the finished file with each system's encoder), `recording.rs` (starts it, talks to it, finishes recordings that were cut short), `speech.rs` (the speech model's download, and running the speech helper), `transcripts.rs` (what's still to transcribe, and writing transcripts into notes), `links.rs` (wikilinks and backlinks), `assistants.rs` (connects AI apps' MCP settings), `appicon.rs` (the app icon per theme), `search.rs`, `agent_stickies.rs` (the running app does what the sticky note MCP tools ask), `mcp.rs` (the
  `tinynotes mcp` stdio server), `launch.rs`, `notify.rs`, `updates.rs` (the daily release check), `selfupdate.rs` (installing updates) and
  `otherapps.rs` ("Our other apps" in About), `starcard.rs` (when the "Star on GitHub" card shows). `selfupdate.rs`, `otherapps.rs`, `starcard.rs`, `ui/about.js`, `ui/star-card.js` and
  `scripts/updater-manifest.py` are shared word for word with TinyTasks: change both copies.
- **Vanilla JavaScript UI** in `ui/` with no build step. `app.js` runs the main window, `cm-editor.js` is
  the editor (CodeMirror drawn as rich text), `recorder.js` draws recorder bars and playbars (`recorder-bar.js` is the part `bar.html` shares), `pick.html` marks a screenshot's area, `blocks.js` moves and removes blocks with the handle beside them, `cm-rich.js` keeps hidden Markdown symbols whole while typing, deleting and formatting, `markdown.js` renders Markdown, and `clipboard.js` turns it into HTML for copying.
  `settings.html`, `basics.html` and `welcome.html` (the first-start guide) are their own windows.
  `ui/vendor/codemirror.js` is a committed bundle; rebuild it with `npm run build:codemirror` only
  when changing `ui-src/`.
- **Speech helper** in `speech/`: a program of its own with its own `Cargo.lock`, so TinyNotes builds without a speech
  engine. How to add an engine is at the top of `speech/src/main.rs`. To try it in a development build, build it and set
  `TINYNOTES_SPEECH` to its path.
- **Specs** in `specs/NNN-*/` follow Spec Kit (`.specify/`, skills in `.agents/skills/speckit-*`).
  New features get a spec, plan and tasks there first.

## Rules

- Never move, rename or reformat a note the user didn't edit. Saving must keep every untouched byte:
  front matter keys, wikilinks, embeds, tables, callouts, HTML and whitespace.
- Topics, stars and other organization are ordinary front matter properties. App-only state goes in
  `.tinynotes/` inside the library or in `~/.tinynotes`.
- No folder tree in the interface. Notes are flat and organized by topics, which can nest.
- Writing feels like rich text. Markdown symbols stay hidden unless the user picks the Markdown or
  Code editing style.
- Match TinyTasks for small details: sizes, spacing, colors, menus and wording. When in doubt, look at
  how TinyTasks does it and copy that.
- No network on the paths for opening the app, switching notes, creating a note, or search.
- Interface text is plain, short and sentence case, except for names of views like All Notes.

## Checks

Run what matches your change, and say what you ran:

```bash
cargo test                                   # storage, front matter, links, search, updates
TINYNOTES_SOUND=/tmp/r.m4a cargo test recorder && TINYNOTES_SOUND=/tmp/r.m4a python3 scripts/check-sound.py   # what a recording sounds like (needs ffmpeg)
cargo test film -- --ignored                  # the clip encoder (needs ffmpeg on Linux); scripts/check-clips.py looks into the files
cargo test --manifest-path speech/Cargo.toml  # the speech helper (downloads ONNX Runtime once)
cargo build && python3 scripts/mcp-smoke.py target/debug/tinynotes   # the MCP protocol
node scripts/ui-smoke.cjs                    # main UI with a mocked backend
node scripts/cm-smoke.cjs                    # the editor and editing styles
node scripts/window-smoke.cjs                # clicks right after typing, keyboard focus, menus, scrolling and times in the main window
node scripts/flow-smoke.cjs                  # links, new notes, trash and undo, going back to a note, menus by keyboard, renamed files
node scripts/rich-smoke.cjs                  # typing, deleting and formatting as rich text: a table of cases, then random typing
node scripts/panes-smoke.cjs                 # sidebar/list toggling, resizing, narrow windows
node scripts/images-smoke.cjs                # image embeds, pasting images
node scripts/recording-smoke.cjs              # voice notes: microphone button, recorder bar, playbar, transcripts
node scripts/blocks-smoke.cjs                 # the handle beside blocks: moving, duplicating, removing, removed recordings
node scripts/capture-smoke.cjs                # the recording bar over other apps, the screenshot and clip picker
node scripts/titlebar-smoke.cjs              # Windows/Linux title bar: menu button, window buttons
node scripts/copy-smoke.cjs                  # copying as rich text, sticky note copy and collapse
node scripts/stack-smoke.cjs                 # sticky note stacks: strips, bring forward, unstack, copy
node scripts/settings-smoke.cjs              # Settings sections sidebar
node scripts/touches-smoke.cjs               # [[ list, find in note, word count, all commands, create from search
node scripts/welcome-smoke.cjs               # first start (folder, look, AI apps), theme cards, theme contrast
node scripts/save-smoke.cjs                  # failed saves, save-before-quit/close, edits during a rename, Unicode find
node scripts/color-smoke.cjs                 # sticky note colors: sticky ⋯, note menu (none in right-click menus)
node scripts/motion-smoke.cjs                # rows glide and fade in, views fade, panes glide, themes fade, reduced motion
node scripts/star-smoke.cjs                  # the "Star on GitHub" card: timing, buttons, never in sticky notes
node scripts/sync-smoke.cjs                  # a note open in two windows: saves show in both, caret and typing kept
```

The UI scripts need Playwright. Browser checks use a mocked backend, so they don't prove native
behavior such as file dialogs, Finder, notifications or the tray; say so when a change depends on
those. On Linux, building needs `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev
libayatana-appindicator3-dev libxdo-dev libasound2-dev`.

## Docs to keep current

- `README.md` for anything a user sees (screenshots come from `node scripts/docs-screenshots.cjs`).
- `ui/settings.html` keyboard shortcuts when you add one.
- `ui/basics.html` when a basic workflow changes.
- `docs/agent-setup.md` when MCP tools or setup change.
- `THIRD-PARTY-NOTICES.txt` when a dependency changes: `python3 scripts/credits.py`. Something Cargo doesn't know about goes in that script.
