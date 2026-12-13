# TinyNotes text-entry audit

**Scope:** TinyNotes `2867d47`, compared with TinyTasks `1ff1a56`.

I found **38 issues** across the editor, titles, sticky notes, search, completion, tables, topics and supporting controls. The most consequential involve lost typing, interrupted composition, incorrect replacements and editor work that scales with the entire document.

No files were modified. I excluded both issues already being fixed and have not suggested new keyboard shortcuts.

## Method and severity

I reviewed the UI source, the committed CodeMirror bundle, relevant Rust persistence code, existing smoke tests and equivalent TinyTasks controls. I also ran read-only, in-memory Node tests against the actual editor implementation, including simulated delayed saves and sync responses.

| Severity | Meaning |
|---|---|
| **High** | Frequently encountered in ordinary typing or navigation, including everyday use by affected language users. |
| **Medium** | Recurring in a particular workflow, document type or editing style. |
| **Low** | A narrower interaction or unusual edge case. |

**Verification limitation:** The workspace has no installed Playwright dependency, and the audit was restricted to read-only work. I have distinguished reproduced logic failures from source-level risks. Native Tauri rendering, actual IME sessions, dead-key behavior, browser undo integration and pixel-level hover movement remain unverified.

File references are relative to TinyNotes unless prefixed with `../tinytasks/`.

---

## 1. Editor performance and visual stability

### TN-01 · High · Rich text and Markdown — Entire document rebuilt on every edit

Every character, caret movement, selection change and focus change can trigger a complete preview rebuild. The editor converts the document to a string, splits blocks, walks the syntax tree, scans every line for additional syntax and sorts decorations again.

**Evidence:** `ui/cm-editor.js:816–824`, `840–879`, `966–1015`.

**Reproduced:** In-memory tests using the committed editor and repeated formatted list items produced the following median timings.

| Document size | Single character insertion | Caret movement |
|---:|---:|---:|
| 100 lines | 1.7 ms | 0.4 ms |
| 1,000 lines | 11.0 ms | 4.3 ms |
| 5,000 lines | 80.9 ms | 30.5 ms |
| 10,000 lines | 138.6 ms | 59.6 ms |

These are editor-state timings before browser layout and painting.

**Suggested fix:** Map existing decorations through changes and rebuild only affected blocks and visible ranges. Selection-only updates should revisit the previous and current active lines.

### TN-02 · High · Rich text and Markdown — Long synchronous parsing budget

A keystroke can request up to 200 ms of synchronous syntax-tree work. Large or structurally complicated notes are particularly susceptible to intermittent stalls.

**Evidence:** `ui/cm-editor.js:879–886`, `1012–1015`.

**Suggested fix:** Use the available incremental syntax tree and a small foreground parsing budget. Refresh outstanding decorations when background parsing advances.

### TN-03 · Medium · Main editor — Word counting competes with typing

Every document change schedules a complete Markdown-stripping and word-counting pass on the next animation frame. Sustained typing in a large note repeatedly puts this work directly before painting.

**Evidence:** `ui/app.js:479`, `2225–2237`; `ui/cm-editor.js:1745–1755`.

**Suggested fix:** Update counts after a short typing pause or maintain incremental block counts. Keep the previous count visible while recalculating.

### TN-04 · Medium · Rich text and Markdown — Code fences change height on focus

Moving the caret into a fenced block expands its opening and closing fences from near-zero height into full text lines. Moving away collapses them again, shifting surrounding content even in Rich text.

**Evidence:** `ui/cm-editor.js:826–850`, `908–917`; `ui/style.css:465–471`.

**Suggested fix:** Keep the block's outer geometry stable while revealing editable fence syntax, or compensate scroll position around the active caret.

### TN-05 · Medium · Markdown — Clicking and moving through links changes wrapping

Markdown style reveals hidden link destinations, formatting delimiters and image syntax on active lines. Long URLs and embeds can dramatically change wrapping when focus moves between lines.

**Evidence:** `ui/cm-editor.js:844–854`, `925–934`, `973–988`.

**Suggested fix:** Preserve the active caret's visual position across syntax-reveal changes and avoid rebuilding unrelated lines. Constrain unusually long revealed destinations so they cannot disturb the surrounding layout unnecessarily.

### TN-06 · Medium · Editor and sticky notes — Tables resize while typing

Table width is determined by intrinsic content sizing. As text grows, columns can widen, neighboring columns can move, horizontal scrolling can become necessary and body cells can rewrap under the caret.

**Evidence:** `ui/style.css:297–303`, `797–801`; `ui/cm-editor.js:185–209`, `248–259`.

**Suggested fix:** Stabilize column widths for the duration of a cell edit and accommodate overflow through predictable wrapping or scrolling. Recalculate intrinsic widths after editing settles.

### TN-07 · High · Search results and note list — Hover changes available title width

The row's variable-width timestamp is removed from layout and replaced by a differently sized actions button. With timestamps hidden, the actions button is added where no control previously occupied space. Long titles consequently change truncation and adjacent stars can move.

**Evidence:** `ui/app.js:352–356`; `ui/style.css:205–209`, `721–729`, `776–785`.

**Suggested fix:** Reserve a stable trailing control region and overlay the timestamp and actions button inside it. Switch opacity and pointer handling without changing flex participation.

### TN-08 · Medium · Topic sidebar — Hover changes label width

Hover and keyboard focus replace the topic count with a fixed-width actions button. Although the later CSS corrects button height, counts and buttons still occupy different horizontal space.

**Evidence:** `ui/app.js:228–231`; `ui/style.css:130–134`, `156–160`, `711–712`.

**Suggested fix:** Place both controls in the same permanently allocated trailing slot, sized for the count or button. Keep the topic label width invariant across hover and focus.

---

## 2. Caret, selection, saving and synchronization

### TN-09 · High · Note titles and sticky titles — A completed rename can erase newer typing

A pending title save can overwrite characters entered after the save began if the user moves to the body before the reread finishes. It can also pull focus back into the title after the user has deliberately left it.

**Evidence:** `ui/app.js:780–788`, `872–887`, `889–909`.

**Reproduced:** A simulated delayed rename saved `XY`. Typing `Z` and focusing the body before the response arrived restored `XY`, lost the `Z`, and refocused the title.

**Suggested fix:** Track a title-specific edit generation and the submitted title value. Apply returned text only if the visible title still matches that generation, and never restore focus using a stale focus snapshot.

### TN-10 · High · Note titles — Unchanged rereads can destroy the selection

`takeFromDisk()` assigns `textContent` whenever the title is considered untouched, even if the incoming string is identical. Replacing a contenteditable element's text nodes can invalidate its existing caret or selection.

**Evidence:** `ui/app.js:785–795`, `1393–1435`, `1452–1454`.

**Suggested fix:** Skip identical DOM writes and preserve a mapped selection when a genuinely changed title needs to appear in a focused field.

### TN-11 · High · All editing styles — Typing during a note switch can be discarded

Selecting a note flushes the old note and then awaits a read. The old editor remains available during that read, but the response checks only whether a later selection was requested. It does not check whether more text was entered.

**Evidence:** `ui/app.js:499–515`, `526–539`, `681–695`; `ui/cm-editor.js:1292–1303`.

**Suggested fix:** Capture the old note's identity and edit generation after flushing. Before replacing its editor, repeat the save check if any typing occurred during the read.

### TN-12 · High · Note list and sticky stacks — Revisiting a note resets editing history

Clicking an already selected row still reloads the note. Switching away and back also creates a fresh CodeMirror state, losing undo history, selection and editing position.

**Evidence:** `ui/app.js:413–419`, `499–514`, `535–536`, `1620–1628`; `ui/cm-editor.js:1240`, `1292–1303`.

**Suggested fix:** Make same-note selection a no-op unless a refresh is explicitly needed. Retain a bounded cache of per-note editor state, selection and scroll position for recently visited notes.

### TN-13 · Medium · Code style — Sync collapses selections between unrelated changes

Code style uses a single prefix/suffix difference to remap textarea selections. Two external edits on opposite sides of the caret make the entire intervening region appear replaced.

**Evidence:** `ui/app.js:629–641`, `702–711`; compare `ui/cm-editor.js:1322–1335`, `1089–1127`.

**Reproduced:** A selection at offsets 7–11 in an unchanged middle line collapsed to 32–32 after external changes to the first and last lines.

**Suggested fix:** Reuse the editor's multiple-change mapping for Code style. Apply minimal text patches while preserving direction, both scroll axes and the platform's undo behavior where possible.

### TN-14 · Medium · Editing-style switching — Code round trips lose the writing position

Switching between Rich text and Markdown preserves the current CodeMirror instance. Crossing into or out of Code reloads the document, with no mapping between the body position and the full-file position containing front matter.

**Evidence:** `ui/app.js:526–539`, `764–775`, `938–951`; `ui/cm-editor.js:1292–1315`.

**Suggested fix:** Capture the logical document selection and scroll anchor before switching. Translate offsets using the hidden front matter and title prefix, and restore the corresponding position in the destination style.

### TN-15 · Medium · Conflict resolution — Typing during “Keep mine” can be marked saved incorrectly

The conflict handler clears `editor.dirty` after its save succeeds without checking whether the user typed again during the request. The subsequent debounced flush can therefore skip newer changes.

**Evidence:** `ui/app.js:739–749`, `622–625`; `ui/cm-editor.js:1345–1359`.

**Reproduced:** A simulated successful conflict save followed by newer typing left the newer character visible while `unsaved()` returned false.

**Suggested fix:** Clear the dirty flag only when the acknowledged snapshot matches the current document generation. Schedule another save immediately when newer edits exist.

### TN-16 · Medium · Multiple windows and sync — Queued saves can temporarily overwrite merged edits

Queued saves capture an old complete `raw` string but use the latest revision when eventually dispatched. If an earlier save merges another window's change, the next queued snapshot can write over that merged change.

**Evidence:** `ui/app.js:572–603`, `648–675`; `src/library.rs:741–764`.

**Reproduced:** A mocked two-save sequence wrote `AA\nb` after the first save had merged `A\nB`. The editor still showed `AA\nB`, leaving the file temporarily inconsistent until another flush.

**Suggested fix:** Rebase queued snapshots after a successful merge or coalesce them into the latest current text before dispatch. Associate every queued write with the base from which it was actually derived.

### TN-17 · Low · Rich text and Markdown — First body text can join a hidden heading or front matter delimiter

A note ending in a matching `# Title` without a trailing newline stores that heading as the hidden prefix. The first body character is concatenated directly onto it. A front matter closing delimiter at end-of-file has the same problem.

**Evidence:** `ui/app.js:122–136`, `572–576`; `ui/cm-editor.js:1306–1315`, `1343`.

**Reproduced:** Typing `Hello` into a note containing only `# Foo` produced `# FooHello`. A front matter-only note could similarly produce `---Hello`.

**Suggested fix:** Insert the necessary separating newline when previously empty body content first becomes nonempty. Preserve the original bytes when no edit occurs.

### TN-18 · Low · All styles — Editing separated regions can normalize untouched line endings

The newline preservation function treats everything between the first and last changes as one modified stretch. Multiple edits within one save interval can rewrite intervening untouched mixed line endings.

**Evidence:** `ui/app.js:139–157`, `575`, `617–619`.

**Reproduced:** Editing the first and last lines of a mixed CRLF/LF document converted an untouched middle LF to CRLF.

**Suggested fix:** Preserve newline sequences per unchanged line or change hunk, using the document's preferred ending only for genuinely inserted line breaks.

---

## 3. IME, international typing and text assistance

### TN-19 · High · Titles, search, topics, pickers, Find, Replace and commands — IME confirmation executes application actions

The application-owned key handlers process Enter, Escape and arrow keys without checking composition. Confirming a Japanese, Chinese or Korean candidate can leave a title, open a result, save a partial topic, execute a command or perform a replacement.

**Evidence:** `ui/app.js:878–880`, `1036–1040`, `1266–1270`, `1321–1325`, `2278–2285`, `2358–2362`.

**TinyTasks comparison:** `../tinytasks/ui/app.js:517–521`, `1217–1222`, `1361–1365` already guard important entry fields with `isComposing` and key code 229.

**Suggested fix:** Apply a consistent composition guard before handling application keys in every editable field, including the compatibility fallback already used by TinyTasks. Leave candidate confirmation and cancellation to the input method.

### TN-20 · High · Table cells — IME navigation can move between cells or create rows

The custom table key handler intercepts Enter, Tab, arrows, Escape, undo and formatting before checking composition. Candidate navigation can move the caret to another cell, create a new row or exit the table.

**Evidence:** `ui/cm-editor.js:163–166`, `362–405`.

**Suggested fix:** Return immediately from table-specific keyboard handling during composition. Commit the finalized cell value after composition ends.

### TN-21 · High · App-wide keyboard handling — Shortcuts remain active during composition and AltGr input

Document-level shortcut listeners do not consistently check composition, already-handled events or AltGraph. Some bindings accept Ctrl+Alt combinations that overlap with international keyboard input.

**Evidence:** `ui/app.js:1459–1470`, `1819–1821`, `1906–1908`, `2127–2133`, `2158–2170`.

**Suggested fix:** Centralize shortcut eligibility checks for composition, key code 229, dead keys, AltGraph and already-consumed events. Verify native menu accelerators separately on each supported platform.

### TN-22 · Medium · Titles, body, Code and tables — Autosave can capture unfinished composition

The 700 ms save timers and cell input handler operate on intermediate input events. Pausing to choose an IME candidate can save provisional text, trigger a file rename or broadcast unfinished input to another window.

**Evidence:** `ui/app.js:872–877`, `922–927`; `ui/cm-editor.js:163`, `1210–1218`, `1345–1359`.

**Suggested fix:** Track composition independently for each active editor and defer ordinary autosave, title commits and remote DOM replacement until composition ends. Preserve explicit close and quit safety through a composition-aware flush.

### TN-23 · Medium · Titles, Code, topics and utility inputs — Inconsistent correction and capitalization behavior

CodeMirror explicitly disables autocorrection and capitalization through its defaults, while the title, Code textarea and several utility fields rely on platform defaults. Spellcheck is explicit in some controls and unspecified in others.

**Evidence:** `ui/index.html:115`, `124`, `135`, `144`, `151–158`, `199–207`; `ui/cm-editor.js:193–194`, `1281`; `ui/vendor/codemirror.js:10`.

**Suggested fix:** Define a shared field policy for prose, literal text and search controls. Keep spelling assistance intentional for prose and explicitly disable automatic correction and capitalization for code, URLs, queries and literal identifiers.

---

## 4. Lists, formatting, autocomplete and undo

### TN-24 · High · Rich text and Markdown — Empty link labels can break editor updates

Deleting all text inside a wikilink or Markdown link creates an empty mark decoration. CodeMirror rejects the range before the later decoration construction error handling can run.

**Evidence:** `ui/cm-editor.js:857–860`, `925–934`, `973–981`, `1005–1008`; `ui/vendor/codemirror.js:7`.

**Reproduced:** Both `[[]]` and `[](https://example.com)` threw `RangeError: Mark decorations may not be empty`. Deleting an existing link's label reproduced the same failure.

**Suggested fix:** Skip zero-length mark decorations and render incomplete link syntax as ordinary editable source until it has a valid label. Add regression cases for character-by-character deletion and reopening these files.

### TN-25 · High · Lists and checklists — Indenting a parent leaves its children behind

The custom indentation operation changes only the active line. Its descendants retain their original indentation and can become siblings of the parent. An existing selection within the line also collapses.

**Evidence:** `ui/cm-editor.js:644–681`.

**Reproduced:** Indenting `parent` in the following list placed `parent` and `child` at the same indentation.

```text
- alpha
- parent
  - child
```

**Suggested fix:** Determine the complete list-item subtree and move its continuation lines and descendants in one transaction. Map the original selection through all changes.

### TN-26 · Medium · Numbered lists and checklists — Nesting leaves incorrect numbering and Enter loses checkboxes

Indenting a numbered item renumbers only that item. Following siblings retain their old numbers. Enter after an ordered checklist item also continues the number without a checkbox.

**Evidence:** `ui/cm-editor.js:657–681`, `684–695`, `937–955`, `1193`, `1247`; `ui/vendor/codemirror.js:26`.

**Reproduced:** Indenting the second item in `1. a / 2. b / 3. c` left the outer sequence at `1, 3`. Enter after `1. [x] done` inserted `2. `.

**Suggested fix:** Continue the complete marker type, including an unchecked task marker, and reconcile affected sibling numbering after indentation, outdent and empty-item exits.

### TN-27 · Medium · Fenced code in Rich text and Markdown — Prose completion modifies literal code

Typing `[] ` inside a code block can become a checklist. Enter after a pipe-delimited code line can create a Markdown table, and `[[` can open note suggestions.

**Evidence:** `ui/cm-editor.js:639–642`, `714–725`, `768–774`, `1249–1262`, `1617–1635`.

**Reproduced:** The checklist and table transformations both executed inside fenced code. The wikilink query detector also returned an active query there.

**Suggested fix:** Use one shared syntax-context check for checklist conversion, table creation, wikilink completion and other automatic transformations. Preserve literal input inside code and other protected source regions.

### TN-28 · Medium · Formatting and slash commands — Undo granularity is inconsistent

A slash command deletes the query in one transaction and inserts its result in another. Undo can leave a blank line before a second Undo restores the original query.

**Evidence:** `ui/cm-editor.js:1483–1497`, `1040–1055`; `ui/vendor/codemirror.js:10`.

**Reproduced:** Applying `/heading` produced `## `. The first Undo produced an empty string and the second restored `/heading`.

**Suggested fix:** Perform slash-query replacement and the selected transformation as one history event. Treat automatic transformations as discrete, reversible editing operations.

### TN-29 · Medium · Table editing — Undo removes individual characters and moves the caret

Every cell edit is dispatched with `input.table`, which does not receive CodeMirror's normal adjacent typing grouping. The undo handler then explicitly places the caret at the end of the cell.

**Evidence:** `ui/cm-editor.js:238–259`, `374–380`; `ui/vendor/codemirror.js:10`.

**Reproduced:** Three adjacent `input.table` character transactions followed by Undo left `ab`. The corresponding ordinary typing transactions were undone together.

**Suggested fix:** Classify ordinary cell typing as grouped typing and keep structural table operations separate. Record and restore the cell's actual selection for undo and redo.

### TN-30 · Medium · `[[` completion — Escape suppression persists across unrelated editing sessions

Dismissal stores only the opening bracket's absolute offset. That value is never cleared when loading another note or beginning a different link at the same position.

**Evidence:** `ui/cm-editor.js:1292–1303`, `1628–1635`, `1679–1682`.

**Suggested fix:** Associate dismissal with the current document and active query. Reset it when the query is removed, the caret leaves it or another document loads.

### TN-31 · Medium · `[[` completion — Completing an existing link can leave duplicated suffixes

Completion replaces the text from `[[` up to the caret. It consumes closing brackets only when they immediately follow the caret, leaving any remaining label text and closing brackets behind.

**Evidence:** `ui/cm-editor.js:1617–1625`, `1667–1677`.

**Reproduced:** Completing `[[ab|c]]`, where `|` represents the caret, with `ABBA` produced `[[ABBA]]c]]`.

**Suggested fix:** Resolve the complete current link token before applying completion. Replace the intended target range and preserve any deliberate alias or heading fragment.

---

## 5. Paste, links and images

### TN-32 · High · Rich text paste — External formatting is silently discarded

Copying out supports formatted HTML, but ordinary incoming paste is delegated to CodeMirror's plain-text clipboard handling. Copying a formatted paragraph, list or link from another application loses its formatting despite using Rich text style.

**Evidence:** `ui/cm-editor.js:1058–1072`, `1263–1279`; `ui/vendor/codemirror.js:9`.

**Suggested fix:** In Rich text style, convert supported sanitized clipboard HTML to Markdown while preserving paragraphs, lists, emphasis and links. Retain clean plain-text fallback and literal behavior for Code.

### TN-33 · Medium · URL paste — Multiline content beginning with a URL becomes one malformed link

The bundled Markdown extension enables URL-as-link behavior by default and checks only the beginning of the clipboard string. Pasting multiple lines over selected text can wrap the entire clipboard in one link destination.

**Evidence:** `ui/cm-editor.js:1243`, `1263–1279`; `ui/vendor/codemirror.js:26`.

**Reproduced:** Pasting `https://abc.com` followed by a newline and `more text` over `hello` produced a Markdown link with both lines inside its destination.

**Suggested fix:** Validate that the entire trimmed clipboard contains a single supported URL before replacing a selection with a link. Route multiline, tabular and mixed content through their normal paste paths.

### TN-34 · Medium · Image paste and drop — Delayed insertion follows the current caret

Image saving is asynchronous. The implementation remembers the note identity but does not retain the original insertion position. Typing or moving the caret during image processing can put the image beneath an unrelated line and return focus unexpectedly.

**Evidence:** `ui/app.js:2006–2038`; `ui/cm-editor.js:1513–1517`, `1531–1536`.

**Suggested fix:** Capture an insertion anchor when paste or drop occurs and map it through intervening document changes. Complete insertion without taking focus from a different field.

### TN-35 · Medium · Spreadsheet and table paste — Selection and multiline behavior differ from ordinary paste

A rectangular tab-separated paste into the editor inserts a table after the current line even when text is selected. Inside a cell, ordinary multiline text is flattened to spaces, although manually inserted line breaks are supported.

**Evidence:** `ui/cm-editor.js:104–107`, `388`, `423–446`, `612–624`, `1270–1278`.

**Reproduced:** Pasting a two-column grid over selected `replace me` retained the selected words and appended the table below them.

**Suggested fix:** Respect the selected replacement range when inserting a pasted table. Preserve intentional single-cell line breaks using the existing `<br>` representation and distinguish spreadsheet grids from literal tabbed text.

---

## 6. Search, Find, focus and creation

### TN-36 · High · Search — Enter can focus the previous note or select stale results

Search uses a 60 ms debounce and asynchronous backend results. Enter immediately reads the current result DOM, starts note selection without awaiting it, and focuses the editor. Fast search-and-type workflows can send keystrokes to the previously open note.

**Evidence:** `ui/app.js:425–439`, `499–514`, `1022–1040`.

**Suggested fix:** Resolve the latest query before accepting a result, await successful note selection and then focus the visible editor. Ignore superseded searches and selection requests throughout that sequence.

### TN-37 · High · Code style and compact layouts — Focus is sent to a hidden editor

Title Enter, search Enter and creation from a search result call `editor.focus()` regardless of editing style. Code uses a different textarea. In compact search layouts, `peekList` can also keep the entire note pane hidden.

**Evidence:** `ui/app.js:535–539`, `878–880`, `1005–1019`, `1036–1040`, `1868–1879`, `2208–2221`; `ui/style.css:442`.

**Suggested fix:** Introduce one style-aware body-focus operation and use it everywhere. Reveal the destination pane and finish opening the note before focusing either CodeMirror or the textarea.

### TN-38 · High · Find and Replace — Stale ranges can replace the wrong characters

Find highlights are mapped immediately through edits, but the separate array used by Replace is recalculated only after a 120 ms delay. A replacement made during that interval can modify unrelated text. Replacements containing the search string can also repeatedly target the same occurrence.

**Evidence:** `ui/app.js:2263–2268`, `2282–2294`; `ui/cm-editor.js:1075–1083`, `1701–1706`, `1730–1737`.

**Reproduced:** Finding `dog` in `cat dog`, inserting `X` at the beginning and immediately replacing with `W` produced `XcatWg`. Replacing `foo` with `food` twice in `foo foo` produced `foodd foo`.

**Suggested fix:** Map or invalidate stored match ranges synchronously on every document change and verify the target before replacement. Advance beyond inserted text after replacing one occurrence.

---

## Additional findings from the supporting controls

The following issues extend the audit beyond the principal editor paths.

### TN-39 · Medium · Search — Background refresh can restore an obsolete query's results

`runSearch()` has a sequence counter, but the independent search performed by `loadAll()` writes directly into `state.hits`. An older refresh can overwrite newer results. Clearing or closing search also leaves pending work alive.

**Evidence:** `ui/app.js:162–180`, `1013–1035`, `1382–1390`.

**Suggested fix:** Route all search requests through one generation-controlled function. Invalidate outstanding requests and timers whenever the input changes, clears or closes.

### TN-40 · Medium · Find in note — Each query character scans and selects across the whole document

Typing into Find creates a complete string, constructs Unicode index mappings, collects all matches, generates up to 5,000 decorations and immediately dispatches a selection change. That selection also triggers the editor preview rebuild.

**Evidence:** `ui/app.js:2259–2267`, `2277`; `ui/cm-editor.js:15–27`, `1687–1719`, `1012–1015`.

**Reproduced:** The 5,000-line test document took approximately 42 ms per Find update in editor state alone.

**Suggested fix:** Cache searchable text and Unicode position mappings by document revision. Coalesce input updates, limit highlight work to visible ranges and avoid redundant selection changes.

### TN-41 · Medium · Find in note — Closing Find can leave an unexpected destructive selection

Find immediately replaces the editor selection with the matched text. Escape hides the bar and focuses the editor without restoring the prior caret. The next character can replace the match, even when the user only wanted to inspect it.

**Evidence:** `ui/app.js:2247–2258`, `2269–2285`; `ui/cm-editor.js:1710–1719`, `1740–1743`.

**Suggested fix:** Remember the original selection and scroll anchor when opening Find. Restore them on cancellation, while preserving deliberate navigation or replacement results.

### TN-42 · Low · Find in note — Case-insensitive Greek matching is incorrect

The document is lowercased one code point at a time while the query is lowercased as a complete string. Context-dependent lowercase forms can therefore disagree.

**Evidence:** `ui/cm-editor.js:15–27`, `1687–1699`.

**Reproduced:** Searching for uppercase Greek `ΟΣ` in identical uppercase text returned zero matches with case sensitivity disabled.

**Suggested fix:** Apply consistent Unicode case folding to both inputs while retaining original-position mappings for safe replacement.

### TN-43 · High · All Commands, search and pickers — Escape loses the previous writing focus

Closing these interfaces generally hides their DOM without restoring the originating field. Users returning from a canceled command, URL prompt, note picker or search can type into nothing.

**Evidence:** `ui/app.js:1013–1020`, `1036–1040`, `1319–1326`, `2343–2363`.

**TinyTasks comparison:** `../tinytasks/ui/app.js:1513–1539` captures and restores the originating element when commands are dismissed.

**Suggested fix:** Save the invoking control and its selection when opening an overlay. Restore it on cancellation when still connected, and let successful actions select their own intended destination.

### TN-44 · Medium · Topic creation and rename — Refresh can remove an active rename field

Renaming replaces a sidebar row with a temporary input. A notes refresh, sticky-window update or sidebar redraw replaces the containing navigation HTML and can remove that input while the user is typing.

**Evidence:** `ui/app.js:235–239`, `1222–1240`, `1382–1389`, `1438–1443`.

**Suggested fix:** Preserve the active editor as a stable DOM node across sidebar refreshes or defer replacing its row until editing finishes. Retain the draft and selection independently from the rendered row.

### TN-45 · Medium · Topic creation and rename — Validation failures discard the draft

The topic editor marks itself finished and hides or replaces the input before the backend accepts the name. Creation allows 160 characters in the field, rename has no equivalent limit, and Rust restricts each topic segment to 80 characters alongside several forbidden characters.

**Evidence:** `ui/index.html:115`; `ui/app.js:1227–1237`, `1241–1270`; `src/library.rs:323–329`.

**TinyTasks comparison:** `../tinytasks/ui/app.js:806–821` preserves and refocuses a failed list-name entry. Its rename dialog also remains available for correction.

**Suggested fix:** Keep the draft and selection alive until the operation succeeds, validate using the same rules as Rust and return focus to the offending field on failure.

### TN-46 · Medium · Topic creation — Blur commits partially entered names

Clicking away from an unfinished topic immediately attempts to create it. Escape removes the field without returning focus to its opener.

**Evidence:** `ui/app.js:1242–1273`.

**TinyTasks comparison:** `../tinytasks/ui/app.js:806–821` hides empty list drafts on blur, preserves nonempty drafts and restores the add button on Escape.

**Suggested fix:** Keep nonempty drafts available when focus temporarily leaves the field, restore the invoking control on cancellation and commit through the existing explicit submission path.

### TN-47 · Medium · Topic, URL and note pickers — Keyboard selection can disappear below the viewport

Arrow navigation rebuilds the entire option list without scrolling the selected option into view. Unlike the command and wikilink lists, this picker can leave the active item outside its 240 px scroll area.

**Evidence:** `ui/app.js:1308–1326`; `ui/style.css:325–328`; compare `ui/app.js:2341` and `ui/cm-editor.js:1658`.

**Suggested fix:** Update the selected option in place, scroll it into the nearest visible position and preserve the input's focus. Expose the active option to assistive technology.

### TN-48 · Medium · Table links — Opening the URL picker loses the cell selection

The toolbar and link command capture a browser range, but the picker completion path always focuses CodeMirror when it exists. The active table cell is no longer active, so link insertion can apply to the main editor selection instead.

**Evidence:** `ui/app.js:484–496`; `ui/cm-editor.js:404`, `408–420`, `1506–1528`, `1584–1592`.

**Suggested fix:** Record the originating cell and its selection separately from the main editor selection. Restore that cell range before applying the link or wikilink.

### TN-49 · Medium · Create New — The app creates the file before the user begins typing

The Create New button writes an Untitled note, refreshes the library, then displays and focuses a visually blank title. Canceling or leaving without typing can leave an unwanted file, and slow library refreshes delay the first available caret.

**Evidence:** `ui/app.js:542–545`, `986–1000`; `src/app.rs:515–518`; `src/library.rs:690–705`.

**TinyTasks comparison:** `../tinytasks/ui/app.js:1318–1365` displays and focuses the draft immediately, then persists it after submission.

**Suggested fix:** Present a focused draft immediately and defer file creation until the first meaningful edit or explicit commit. Preserve the selected topics and handle cancellation without creating an empty file.

### TN-50 · Medium · Sticky stacks — Hover preview hides the note receiving keyboard input

Resting the pointer on another sticky's title overlays that note's contents after one second. The preview is visually opaque and ignores pointer events, while the original editor can retain keyboard focus and continue accepting typing underneath.

**Evidence:** `ui/app.js:1643–1645`, `1684–1708`; `ui/style.css:391–395`.

**Suggested fix:** Suppress preview while actively typing or composing, and dismiss it immediately on any editing input. Keep the visible note and the keyboard's editing destination consistent.

### TN-51 · Medium · Sticky collapse and reopening — Focus and editing position have no explicit restoration

Collapsing hides the editing region and flushes only the CodeMirror editor directly. Expanding restores window geometry without explicitly restoring the previous field, selection or scroll position.

**Evidence:** `ui/app.js:1741–1754`, `1451–1455`; `ui/style.css:407–415`.

**Suggested fix:** Capture the focused field and selection before collapse, use the shared save path for titles and Code style, and restore the connected field after expansion.

### TN-52 · Low · Read-only notes — Title and table cells still appear editable

The note body rejects document-changing transactions, but the title remains contenteditable and table cells are explicitly created as editable. Users can appear to change text that cannot be persisted.

**Evidence:** `ui/index.html:135`; `ui/app.js:535–537`, `889–892`; `ui/cm-editor.js:193–194`, `1207–1210`, `1241`.

**Suggested fix:** Propagate read-only state consistently to the title, table cells, formatting controls and paste handling. Preserve selection and copying without accepting misleading edits.

---

## Coverage notes

The complete audit contains **52 findings**, including the supporting controls above.

| Surface | Assessment |
|---|---|
| Rich text and Markdown | Shared CodeMirror implementation. Performance, completion, history, syntax reveal, paste and list handling covered. |
| Code | Separate textarea containing the complete file. Selection mapping, focus, synchronization and text-assistance differences covered. |
| Note titles | Contenteditable heading with debounced retitling, plain-text paste normalization and distinct focus risks. |
| Sticky notes | Shared editor and title behavior, plus stack switching, preview, collapse and close handling. |
| Search and Create New | Asynchronous results, result navigation, creation timing and focus covered. |
| `[[` and slash completion | Query lifecycle, literal-code context, selection replacement and undo covered. |
| Find and Replace | Match freshness, international text, replacement correctness, performance and selection covered. |
| Topics and rename | Dynamic sidebar fields and shared picker covered. |
| Properties | `ui/app.js:839–843` renders read-only properties. Direct property editing happens through Code style. |
| Settings and welcome | No free-text entry fields found. `ui/settings.html:35–45`, `ui/welcome.html:43–56`, `ui/assistants.js:11–20` use switches, checkboxes and radios. |
| TinyTasks parity | Compared creation, editing, IME guards, sidebar naming, command dismissal, selection restoration and sticky controls. |

### Existing behavior worth preserving

- The main editor already uses CodeMirror history, including external text changes excluded from local undo at `ui/cm-editor.js:1322–1335`.
- Ordinary unordered checklists continue with an unchecked box, including after a checked item. I verified this against the bundled Markdown keymap.
- Existing save-before-leave handling protects against ordinary failed saves at `ui/app.js:681–696`.
- Search and picker focus styling changes border color without introducing a new border.
- Topic chips and table grips already use overlay positioning for hover controls. That approach should be extended to the shifting sidebar and note-list controls.
- General bracket and quote autopairing is not explicitly installed. The existing editor relies on Markdown handling, slash completion and wikilink completion. I would preserve deliberate literal typing while correcting the context and replacement issues above.

---

## Ranked top 10 for the next release

Ranked by expected improvement to everyday writing, frequency, and the consequences of losing or misdirecting input.

| Rank | ID | Priority fix | Severity |
|---:|---|---|---|
| 1 | TN-01 | Make editor decoration updates incremental. | High |
| 2 | TN-09 | Prevent pending title saves from erasing typing or stealing focus. | High |
| 3 | TN-19–22 | Protect composition across fields, shortcuts, tables and autosave. | High |
| 4 | TN-11 | Preserve characters entered while switching notes. | High |
| 5 | TN-24 | Prevent empty link labels from breaking editor updates. | High |
| 6 | TN-36–37 | Make search, creation and title handoffs focus the correct visible editor. | High |
| 7 | TN-38 | Guarantee Replace operates on current matches. | High |
| 8 | TN-12 | Preserve caret, selection, scroll and undo when revisiting notes. | High |
| 9 | TN-07–08 | Eliminate hover-induced layout shifts in note and topic rows. | High / Medium |
| 10 | TN-25–26 | Preserve list hierarchy, numbering and checklist continuation. | High / Medium |