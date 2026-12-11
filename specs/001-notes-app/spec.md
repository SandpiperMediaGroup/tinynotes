# Feature Specification: TinyNotes notes app

**Feature Branch**: `001-notes-app`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "Spec this with Spec Kit and build it, just like TinyTasks. A notetaking app that is a sibling to TinyTasks: Slab's object model (notes in several Topics), Outline's speed (⌘K, instant search), Apple Notes' simplicity (three columns, just write). Keep it as close to TinyTasks as possible. One header bar. Full support for existing Markdown libraries such as huge Obsidian vaults (folders, tags, properties, wikilinks, backlinks), without arranging notes by folder. Editing feels like rich text with a floating format toolbar, plus an optional raw Markdown view. Properties hidden by default behind Show properties. Open as sticky note. Grouping and ordering popover like TinyTasks. Sidebar tree has no chevron column; the chevron replaces the icon on hover. Import organizing prefers a prompt handed to the user's agent that adds a topics property; alternatives are Use my folders and Start flat. No linking to TinyTasks tasks."

The approved design reference is the TinyNotes mockup canvas (main window, vault import, and sticky
note). The visual and interaction reference is TinyTasks at `e0f8b10`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Open an existing Markdown library and find anything (Priority: P1)

The owner points TinyNotes at a folder of Markdown files, for example an Obsidian vault with thousands of
notes in nested folders. TinyNotes lists every note without moving a file, and ⌘K search finds a note
by any word in its title or body as he types.

**Why this priority**: Without opening a real library and finding notes in it, nothing else matters.
It is also the safest first slice: reading changes no files.

**Independent Test**: Choose a folder holding a sample vault with nested folders, front matter,
tags, and wikilinks. Every `.md` note outside hidden folders appears under Recent, and typing a word
that appears only in one note's body narrows the list to that note with the match highlighted.

**Acceptance Scenarios**:

1. **Given** no library has been chosen, **When** TinyNotes opens, **Then** it shows "Open your notes"
   with a folder picker and does not create any file in the user's folders.
2. **Given** a chosen folder with nested subfolders, **When** the library loads, **Then** every `.md`
   file outside hidden folders (such as `.obsidian` and `.trash`) appears as a note, with its title taken
   from the `title` property, else its first `# heading`, else its file name.
3. **Given** a loaded library, **When** the user presses ⌘K (Ctrl+K on Windows) and types words,
   **Then** the note list shows only notes containing all of the words, title matches first, each with a
   highlighted snippet, and updates on every keystroke.
4. **Given** a note that links to `[[Another note]]`, **When** the user opens it and clicks the link,
   **Then** Another note opens; **and** Another note's "Linked mentions" lists the first note.
5. **Given** a note changed on disk by another app or a synced computer, **When** the file changes,
   **Then** the list and the open note update within a few seconds without user action, unless the
   user has unsaved typing in that note.

---

### User Story 2 - Write a note that feels like rich text (Priority: P1)

The owner creates a note with + and just writes. Headings, bold, lists, and checklists look formatted as they
types, a floating toolbar appears over selected text, and the file on disk stays clean Markdown that
Obsidian and other editors can read.

**Why this priority**: TinyNotes is a place to write. Rich-text feel without visible syntax is the
main difference from Obsidian that the owner asked for.

**Independent Test**: Create a note, type a heading, a paragraph with bold text, a bulleted list, and a
checklist, then open the file in a text editor: it contains the matching Markdown. Reopen an existing
Obsidian note containing a table and a callout, edit one paragraph, and confirm the table, callout, and
front matter are byte-for-byte unchanged.

**Acceptance Scenarios**:

1. **Given** the main window, **When** the user clicks New note, **Then** an untitled note opens with the
   cursor in its title, it belongs to the topic currently shown (if any), and the file is created in the
   library when the note first has content.
2. **Given** a note being edited, **When** the user types `# `, `- `, `1. `, `[] `, or `> ` at the start of
   a line, **Then** the line becomes a heading, bullet, numbered item, checklist item, or quote, and no
   Markdown symbols remain visible.
3. **Given** selected text, **When** the selection is made, **Then** a floating toolbar offers Bold,
   Italic, Strikethrough, Inline code, Link, Heading, Bulleted list, Checklist, Quote, and Link note.
4. **Given** an existing note, **When** the user edits one paragraph and the note saves, **Then** every
   other part of the file, including front matter keys TinyNotes does not know, is unchanged.
5. **Given** a note, **When** the user chooses the raw Markdown view in the header, **Then** the note's
   Markdown source is shown and editable, and switching back shows the rendered note.
6. **Given** a note being edited, **When** the user pauses typing, **Then** the note saves on its own
   within about a second; there is no Save button.

---

### User Story 3 - Organize notes with topics (Priority: P2)

The owner files notes under Topics in the sidebar. A note can sit in several topics at once, topics can have
subtopics, and a topic shows its own notes plus its subtopics' notes. There are no folders in the
interface.

**Why this priority**: Topics are the object model the owner chose (Slab). It builds on Stories 1 and 2.

**Independent Test**: Create the topic Projects with subtopic Website refresh, add a note to Website
refresh and Launches, and confirm Projects, Website refresh, and Launches each list it, and the note's
file has `topics: [Projects/Website refresh, Launches]`.

**Acceptance Scenarios**:

1. **Given** the sidebar, **When** the user adds a topic or a subtopic, **Then** it appears in the Topics
   tree, and can be renamed or removed from its actions menu.
2. **Given** an open note, **When** the user adds or removes a topic chip, **Then** the note's `topics`
   property is updated and the sidebar counts change.
3. **Given** a topic with subtopics, **When** the user selects it, **Then** the list shows the notes in
   the topic and all of its subtopics, each note once.
4. **Given** a topic row with subtopics, **When** the pointer hovers it, **Then** a chevron replaces its
   icon and clicking the chevron collapses or expands the subtopics; there is no separate chevron
   column.
5. **Given** a topic is renamed or removed, **When** the change is applied, **Then** every note in it
   (and its subtopics) is updated, and no note file is deleted.

---

### User Story 4 - Agents add and update notes (Priority: P2)

Like TinyTasks, the owner's AI agents can search, read, create, and update notes over MCP. Notes an agent
wrote show which agent wrote them, and "From agents" in the sidebar collects them.

**Why this priority**: TinyTasks is defined by agents writing to it; its sibling must be too.

**Independent Test**: Start `tinynotes mcp`, call `create_note` with a title, body, and topics, then
`search_notes` for a word in the body: the note is found, its file exists with `agent:` set to the
client name, and the running app shows it under From agents.

**Acceptance Scenarios**:

1. **Given** an MCP client, **When** it lists tools, **Then** it sees tools to list topics, search
   notes, read a note, create a note, update a note (replace or append body, change title or topics), and
   star a note, each with a clear description.
2. **Given** an agent creates or edits a note, **When** the change is written, **Then** the note records
   the agent's name, and the app shows the agent badge in the list and under From agents.
3. **Given** an agent sends a malformed request or names a note that does not exist, **When** the tool
   runs, **Then** it returns a readable error and changes no file.
4. **Given** the app is not running, **When** an agent uses the MCP server, **Then** reads and writes
   still work directly against the library folder.

---

### User Story 5 - Bring a big vault in without moving anything (Priority: P3)

When the owner opens a vault that has no topics yet, TinyNotes offers three ways to organize it: Ask your
agent (recommended) copies a prompt that has his agent add `topics:` properties; Use my folders shows
each folder as a topic and subfolders as subtopics; Start flat shows no topics until he adds them.

**Why this priority**: Large libraries arrive with folders. This keeps them usable through topics
without rearranging the user's files.

**Independent Test**: Open a vault with folders and no `topics` properties; choose Use my folders and
confirm folders appear as topics without any file changing; switch to Start flat and confirm they
disappear; copy the agent prompt and confirm it names the library path and says not to move files.

**Acceptance Scenarios**:

1. **Given** a newly opened library with notes but no topics, **When** it loads, **Then** the
   organize choice is offered once, showing the folder path and note count, with Ask your agent marked
   recommended.
2. **Given** Use my folders, **When** chosen, **Then** each folder is shown as a topic and each
   subfolder as a subtopic, combined with any `topics` properties, and no file is written.
3. **Given** Ask your agent, **When** the user copies the prompt, **Then** it names the library folder,
   asks for 5 to 12 topics with subtopics where useful, asks to show the plan first, and says to add
   `topics:` properties without moving or renaming files.
4. **Given** any choice, **When** the user later wants another, **Then** it can be changed from the
   header menu.

---

### User Story 6 - Feels like TinyTasks (Priority: P3)

TinyNotes uses TinyTasks' themes, its header menu, grouping and ordering popover, quiet hover tools,
Settings window, and sticky-note windows, so the two apps feel like siblings.

**Why this priority**: The owner asked for true siblings. It polishes the stories above.

**Independent Test**: Switch theme and appearance in Settings and confirm all windows repaint; group by
Topic and order by Title; open a note as a sticky note and edit it there.

**Acceptance Scenarios**:

1. **Given** Settings, **When** the user picks Parchment, Solarized, Paper, Forest, or Midnight and Auto,
   Light, or Dark, **Then** every TinyNotes window updates.
2. **Given** the grouping popover, **When** the user chooses grouping (Updated, Topic, Agent, None) and
   ordering (Updated, Title) and their directions, **Then** the list regroups and the choice is
   remembered.
3. **Given** an open note, **When** the user clicks Open as sticky note, **Then** a small frameless
   window shows that note in the note palette, editable, and changes appear in the main window.
4. **Given** the header, **Then** there is exactly one header bar: the left part holds the view menu
   (title, count, chevron) and list tools; the right part holds the note's topics, edited time, raw
   view, star, sticky note, and ⋯ actions (Show properties, Reveal in folder, Move to trash).
5. **Given** a note with properties, **When** the user turns on Show properties, **Then** its front
   matter properties are listed under the title; they are hidden by default.

### Edge Cases

- A library of 10,000 notes, or a single note over 1 MB: listing and search stay responsive; very large
  notes open in the raw view if rich editing would be slow.
- A note with invalid front matter: it still opens; TinyNotes shows it and does not rewrite the front
  matter unless the user changes topics or properties.
- Two notes with the same title: wikilinks resolve the way Obsidian does (shortest path first), and both
  appear in search.
- A file changes on disk while the user is typing in it: the user's typing is kept and saved; a notice
  says the note changed elsewhere, and the other version is kept in `.tinynotes/conflicts/`.
- The library folder disappears (unmounted drive, sync paused): the app says so and offers Choose a
  folder, and nothing is written.
- A note is deleted: it moves to the library's `.trash` folder, like Obsidian, not erased.
- A topic name containing `/` is read as a subtopic path; names are trimmed and compared without regard
  to case.
- Note titles with characters not allowed in file names: the file name is made safe; the title is kept
  as the `title` property when they differ.

## Requirements *(mandatory)*

### Functional Requirements

**Library**

- **FR-001**: The app MUST let the user choose one library folder, remember it per computer, and change
  it later from the header menu.
- **FR-002**: The app MUST treat every `.md` file under the library, except in hidden folders (names
  starting with `.`) and `node_modules`, as a note, without moving or renaming any file.
- **FR-003**: The app MUST read YAML front matter, including Obsidian `tags`, `aliases`, and `title`,
  and MUST keep unknown properties unchanged when writing.
- **FR-004**: The app MUST notice files added, changed, or removed by other programs and update within
  5 seconds.
- **FR-005**: Saving a note MUST change only the parts of the file the user changed; unchanged blocks
  keep their exact original text.
- **FR-006**: Deleting a note MUST move it to `<library>/.trash/`.

**Navigation and search**

- **FR-007**: The sidebar MUST show Recent (all notes), Starred, From agents, and the Topics tree, each
  with a count.
- **FR-008**: The note list MUST show title, a one-line preview, edited time, topics, star, and agent
  badge, and MUST support grouping by Updated (Today, Yesterday, This week, Earlier), Topic, Agent, or
  None, and ordering by Updated or Title, each reversible.
- **FR-009**: ⌘K / Ctrl+K MUST open search from anywhere in the main window; results MUST update as the
  user types, rank title matches above body matches, and show a highlighted snippet.
- **FR-010**: Wikilinks (`[[Note]]`, `[[Note|label]]`, `[[Note#Heading]]`) MUST open the target note,
  and each note MUST show Linked mentions listing notes that link to it.
- **FR-011**: Tags written as `#tag` in a note body or `tags:` in front matter MUST be searchable.

**Editing**

- **FR-012**: The editor MUST render headings, paragraphs, bold, italic, strikethrough, inline code,
  links, wikilinks, tags, bulleted, numbered, and checklist items, quotes, code blocks, and rules as
  formatted text, without visible Markdown syntax.
- **FR-013**: Blocks the editor cannot format (tables, callouts, embeds, HTML, math) MUST be shown
  read-only in place and kept unchanged; they can be edited in the raw view.
- **FR-014**: Typing `# `, `## `, `- `, `* `, `1. `, `[] `, `> `, or three backticks at the start of a line
  MUST convert the line; a floating toolbar MUST appear for selected text; ⌘B, ⌘I, ⌘E (code), and ⌘K
  within the editor's selection (link) MUST work.
- **FR-015**: Notes MUST save automatically after a short pause and when the note is switched or the
  window loses focus.
- **FR-016**: A raw Markdown view MUST be available from the header for the open note.
- **FR-017**: Properties MUST be hidden by default and shown with Show properties in the ⋯ menu.

**Topics**

- **FR-018**: A note's topics MUST be stored as the `topics` front matter list; `Parent/Child` names a
  subtopic.
- **FR-019**: Users MUST be able to create, rename, and remove topics and subtopics; empty topics MUST
  persist in `<library>/.tinynotes/topics.json`.
- **FR-020**: Selecting a topic MUST list its notes and its subtopics' notes, each once.
- **FR-021**: Renaming or removing a topic MUST update the `topics` property of every affected note and
  MUST NOT delete notes.
- **FR-022**: Use my folders MUST show folders as topics and subfolders as subtopics without writing
  files; Start flat MUST show only `topics` properties.

**Agents**

- **FR-023**: `tinynotes mcp` MUST run a stdio MCP server with tools `list_topics`, `list_notes`,
  `search_notes`, `read_note`, `create_note`, `update_note`, and `star_note`.
- **FR-024**: Notes created or changed by an agent MUST record the agent's client name in the `agent`
  property, and the app MUST show those notes under From agents.
- **FR-025**: MCP writes MUST use the same file rules as the app (FR-003, FR-005) and MUST reject
  paths outside the library.
- **FR-026**: Settings MUST show the MCP configuration with the installed executable path, copyable,
  like TinyTasks.

**Sibling behavior**

- **FR-027**: TinyNotes MUST offer the five TinyTasks themes with Auto, Light, and Dark, applied to all
  windows.
- **FR-028**: Notes MUST open as sticky-note windows from the header or a note's context menu.
- **FR-029**: The window MUST have one header bar as described in Story 6, scenario 4.
- **FR-030**: TinyNotes MUST keep running in the tray or menu bar when its window is closed, and a
  second launch MUST focus the running app.
- **FR-031**: Settings MUST show a sidebar of sections (Notes folder, Appearance, Keyboard shortcuts,
  Agents, About) with only the chosen section beside it, like Obsidian, and reopen at the last section.

### Key Entities

- **Library**: The folder the user chose. Has a path, a computed set of notes, an organize mode
  (agent prompt, folders, flat), and app state in `.tinynotes/`.
- **Note**: One `.md` file. Has a path relative to the library (its identity), title, body, front
  matter properties, topics, tags, star, agent, outgoing links, and edited time.
- **Topic**: A name path such as `Projects/Website refresh`. Has a parent topic (optional), a color, and
  member notes. Exists when a note names it, when it is saved in `topics.json`, or when it comes from a
  folder in Use my folders mode.
- **Link**: A wikilink or Markdown link from one note to another, used for navigation and Linked
  mentions.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A 5,000-note library opens to a usable list in under 3 seconds on a recent laptop, and
  search results update within 100 ms of each keystroke.
- **SC-002**: Opening, editing one paragraph in, and saving 100 varied Obsidian notes changes no bytes
  outside the edited paragraphs.
- **SC-003**: A new user can open their folder, find a note by a word in its body, and write a new note
  in under a minute without instructions.
- **SC-004**: An agent following the setup guide can create a note with topics in a single MCP call,
  and it appears in the running app within 5 seconds.
- **SC-005**: Every TinyTasks theme and appearance renders the main window, sticky note, and Settings
  with text contrast of at least 4.5:1.

## Assumptions

- Desktop only (macOS and Windows), like TinyTasks; the cloud-synced folder is how notes reach other
  computers. Mobile and web are out of scope.
- One library at a time. Switching libraries is supported; merging them is not.
- Starring is stored as `starred: true` in the note's front matter so it syncs with the files.
- New notes are created at the library root with a file name from the title; users who want them in a
  folder can still move files in another tool, and TinyNotes follows the move by path.
- Images and attachments embedded in notes display when they are files inside the library; TinyNotes
  does not manage attachments in v1.
- No links to TinyTasks tasks (the owner's decision).
- Release signing, installers, and automatic update checks follow TinyTasks' process in a later
  release; v1 delivers the app, the MCP server, and the specs.
