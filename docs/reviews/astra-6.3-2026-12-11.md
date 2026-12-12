# TinyNotes repository review

## Overall assessment

TinyNotes has a sensible architecture for a local-first notes application. The separation between the Rust storage layer, Tauri desktop integration, vanilla JavaScript interface, and CodeMirror editor makes most of the code straightforward to follow. The biggest concern is data integrity, particularly when multiple windows, MCP agents, and external editors interact with the same library. Several implementation details also undermine the project's explicit guarantees about preserving Markdown files and restricting access to the selected library. I would prioritize fixing those issues before recommending TinyNotes for an irreplaceable Obsidian vault.

**Review scope:** I reviewed the application source, configuration, entry points, frontend bundle entry point, storage and MCP contracts, tests, CI workflows, and release tooling. This was a static, read-only review. I created, modified, and deleted no files and ran no builds or test suites. I assessed the committed third-party CodeMirror bundle through its integration and dependency declarations rather than auditing every line of minified third-party code.

| Severity | Findings |
|---|---:|
| Critical | 0 |
| High | 12 |
| Medium | 15 |
| Low | 5 |
| **Total** | **32** |

I found no confirmed critical vulnerability or committed live credential. Several high-severity findings can independently cause permanent data loss.

---

# High severity

## H1. Failed saves are treated as successful saves

**Files:** `ui/app.js:506–521`, `ui/cm-editor.js:1122–1136`, `ui/style.css:331`

The editor clears its dirty flag before persistence succeeds. The application also updates `note.raw` before invoking the backend, then catches save errors without propagating them.

Consequently, callers awaiting `state.saving` cannot distinguish success from failure. Sticky notes compound the problem by explicitly hiding the error notification element.

**Failure scenario:** A user edits a note while OneDrive temporarily locks the file. Saving fails. The user switches notes, and the editor discards the only remaining copy of their changes. In a sticky window, they may never see the error.

**Suggested fix:** Track the last successfully persisted text separately from the current editor contents. Keep failed edits dirty, propagate failures, provide a retry mechanism, and prevent destructive navigation until the edits are saved or explicitly discarded. Show persistence errors in sticky windows too.

---

## H2. Quitting and closing windows can discard pending edits

**Files:** `src/app.rs:115–151`, `ui/app.js:592–636,1105–1107,1119,1135,1708`, `src/stacks.rs:91–100`

The quit procedure broadcasts a flush event, waits a fixed 400 milliseconds, and exits. It receives no confirmation that writes completed.

Additionally, the flush handler only calls `editor.flush()`. Code-style textarea edits and pending title changes have separate 700-millisecond timers. Native sticky-window closure and stacking can destroy windows without awaiting persistence.

**Failure scenario:** A user types in Code mode and immediately presses Ctrl+Q. Their last edit is still waiting for the textarea timer when the application exits. A slow network drive can produce the same outcome for rich-text edits.

**Suggested fix:** Implement a unified asynchronous flush operation covering the editor, raw textarea, title, and outstanding writes. Require acknowledgments from every affected window before quitting, destroying, or merging windows. Handle failures explicitly.

---

## H3. Changing libraries can write an old note into the new library

**Files:** `src/app.rs:23–31,253–270,335–341`, `ui/app.js:506–521,1029–1044`

Save commands identify notes using only their relative path. The backend determines the library from the currently selected global root when processing each command.

`pick_library` changes that root before destroying old sticky windows or notifying the main window. There is no library identity attached to pending writes.

**Failure scenario:** Two libraries both contain `Inbox.md`. A pending save from the first library reaches the backend after the root changes. The first library's contents are written into the second library's `Inbox.md`.

This also creates a potential privacy issue when switching between personal and work libraries.

**Suggested fix:** Assign each loaded library a generation identifier. Include it with every read and mutation command, reject stale commands, and flush every existing window before committing a library switch.

---

## H4. Conflict detection can silently overwrite external changes

**Files:** `src/library.rs:115–117,368–375,514–531`, `src/app.rs:306–316`

Conflict detection depends on millisecond-resolution modification times. The library cache additionally checks file size, but the save operation checks only modification time.

The save operation also converts a failed read into an empty string and skips conflict handling entirely when metadata retrieval fails.

**Failure scenario:** A synchronization client replaces a note while preserving its modification timestamp. The next editor save overwrites the replacement without making a conflict copy. A temporary read failure can also produce an empty conflict backup.

**Suggested fix:** Return a content-based revision identifier with each note read. Compare that revision against the actual file before writing. Treat read failures, unexpected disappearance, and metadata failures as explicit conflicts or errors. Preserve conflict copies as original bytes.

---

## H5. MCP updates are neither atomic nor protected across the entire operation

**Files:** `src/mcp.rs:95–103,169–214`, `src/library.rs:465–470,493–508,514–531,575–581`

MCP refreshes the library and reads existing note contents before acquiring the write lock. An update can then perform three separately committed operations for body, topics, and title.

The body write passes `None` for the expected modification time, disabling conflict protection.

This also violates the MCP contract in `specs/001-notes-app/contracts/mcp-tools.md:11–12`, which promises that errors change nothing.

**Failure scenario:** Two agents simultaneously append paragraphs to the same note. Both read the original body, and the second save overwrites the first append. Separately, an update containing a valid body and an empty title saves the new body before rejecting the title.

**Suggested fix:** Validate the entire request first. Acquire one writer lock, read the current file, calculate all requested changes, and commit once. Refactor the storage helpers so this transaction does not acquire nested locks.

---

## H6. Symlinks can escape the selected library boundary

**Files:** `src/library.rs:70–82,94–108,374,452–460`, `src/images.rs:30–42,46–74,84–93`, `src/clipboard.rs:24–31`

Path validation is lexical. It rejects absolute paths and parent-directory components but does not establish that the resolved filesystem location remains inside the library.

The scanner accepts non-directory entries ending in `.md` without requiring regular files. Image resolution similarly checks the constructed path before following filesystem links.

**Failure scenario:** A library containing a symbolic link to a Markdown file outside the selected folder exposes that file through indexing, search, or MCP. An externally linked attachments directory can direct image writes outside the library.

**Suggested fix:** Define a consistent symlink policy. The simplest safe approach is to reject symlinked notes and directories, require regular files, and validate resolved parent directories for writes. Include Windows reparse points in the platform review.

---

## H7. Invalid UTF-8 is permanently replaced during ordinary edits

**Files:** `src/library.rs:374,452–469,519–524`

Notes are read with `String::from_utf8_lossy`. Invalid byte sequences become replacement characters. Subsequent writes serialize those replacement characters back to disk.

This affects property changes as well as body edits.

**Failure scenario:** A user imports a legacy Markdown library containing Windows-1252 documents. Starring one file permanently changes accented characters elsewhere in that file.

**Suggested fix:** Decode strictly for editable notes. Show unsupported encodings in a read-only state or require explicit conversion. For property-only operations, preserve untouched body bytes directly.

---

## H8. Front matter editing can corrupt valid Markdown files

**File:** `src/frontmatter.rs:73–78,138–185`

The front matter writer locates the opening fence by searching for the contents of the original property block.

```rust
let open_len = head.find(block).unwrap_or(0);
```

For empty front matter, `block` is an empty string, so `find` returns zero. The inserted property is consequently placed before the opening fence.

The replacement logic also treats every subsequent line starting with `-` as a continuation, including unrelated YAML keys that begin with a hyphen.

**Failure scenario:** Starring this existing note:

```markdown
---
---
Hello
```

produces:

```markdown
starred: true
---
---
Hello
```

The new property is outside front matter.

**Suggested fix:** Have `split()` return explicit opening, property, and closing byte ranges. Use those ranges directly when editing. Tighten continuation detection and add round-trip fixtures for empty blocks, comments, unusual keys, and nested structures.

---

## H9. Asynchronous note reloads can erase edits made while waiting

**Files:** `ui/app.js:449–480,524–527,605–622,656–659`, `ui/cm-editor.js:1095–1110`

Several asynchronous operations read a note and subsequently replace the entire editor state using `showNote()`. There is no edit-generation check between starting the operation and applying its result.

`editor.load()` cancels pending saves, resets the document, and clears the dirty flag.

**Failure scenario:** A user renames a note, presses Enter, and immediately starts writing. The rename completes a moment later, rereads the file, and reloads the editor. Text typed during the rename disappears.

A delayed `rereadCurrent()` can also replace a newly selected note with an earlier response.

**Suggested fix:** Track a document identifier and edit generation. Apply asynchronous results only if both still match. Update title, path, and metadata independently when the body has changed locally.

---

## H10. Unicode handling can crash search and corrupt replacements

**Files:** `src/search.rs:42–59`, `ui/cm-editor.js:1455–1466,1487–1494`, `Cargo.toml:46–50`

The Rust search implementation assumes that equal total byte lengths before and after lowercasing guarantee compatible byte offsets. Individual characters can expand and contract in the same string, leaving the total unchanged.

The JavaScript find-and-replace implementation similarly uses positions from a lowercased string to edit the original document.

**Failure scenario:**

- Searching for `a` in `İaẞ` produces a lowercased UTF-8 string with the same total byte length but different internal character boundaries. A Rust string slice can panic.
- Finding `a` in `İab` in the editor produces an offset pointing to `b` in the original text. Replacing the match changes the wrong character.

Release builds use `panic = "abort"`, making the Rust failure particularly consequential.

**Suggested fix:** Maintain mappings between normalized search positions and original text positions. Use original-text match ranges for highlighting and replacement. Add Unicode expansion, contraction, and combining-character tests.

---

## H11. Atomic replacement can weaken file permissions

**Files:** `src/library.rs:679–687`, `src/assistants.rs:105–116`

Both note storage and assistant configuration updates create a new temporary file and rename it over the original. Neither implementation preserves the original file's permissions.

This has particular significance for assistant configuration files, which may contain credentials for unrelated services.

**Failure scenario:** On macOS or Linux, an existing configuration file with mode `0600` is updated on a system with umask `022`. The replacement can be created with mode `0644`, expanding access to other users who can traverse the directory.

**Suggested fix:** Create temporary files with restrictive permissions, preserve applicable original permissions and security metadata, use exclusive temporary-file creation, and verify platform-specific replacement behavior.

---

## H12. The AI access switch fails open

**Files:** `src/assistants.rs:15–18,194–197`, `src/mcp.rs:44–46`, `ui/assistants.js:39–50`

`access_on()` returns `true` whenever the access-control file cannot be read.

```rust
.map(|s| s.trim() != "off").unwrap_or(true)
```

This combines the intended default for an unconfigured installation with permission errors, invalid encoding, and I/O failures.

**Failure scenario:** A user disables AI access. Later, the access file becomes unreadable while the library configuration remains readable. The MCP server resumes accepting tool calls despite the user's explicit preference.

**Suggested fix:** Distinguish a missing preference from an unreadable or malformed preference. Deny access on unexpected errors and surface the problem in Settings. Write the preference atomically.

---

# Medium severity

## M1. Code mode rewrites CRLF files without an intentional edit

**Files:** `ui/app.js:119–133,479,509–511,625–649`, `ui/index.html:129`

The raw editor is a textarea, whose JavaScript value normalizes line endings to LF. `saveRaw()` compares that value against the original file and then infers the newline style from the normalized textarea value.

**Failure scenario:** Open a Windows CRLF note in Code mode, focus the textarea, and leave it without editing. The blur handler can save the entire file using LF endings.

Mixed-line-ending files are also normalized by the rich editor.

**Suggested fix:** Preserve the original newline representation independently of the textarea. Track actual user edits and preserve untouched line endings through an original-to-editor offset mapping or minimal edit patches.

---

## M2. Topic renames and removals repeatedly rescan the entire vault

**Files:** `src/library.rs:362–393,457–470,639–668`, `src/app.rs:385–403`

`rewrite_topics()` loops through affected notes and calls `edit_props()` for each. Every call writes one file and immediately refreshes the entire library.

**Failure scenario:** Renaming a topic assigned to 2,000 notes in a 10,000-note vault triggers approximately 20 million note-entry inspections, alongside repeated traversal of unrelated directories.

The operation can also leave a partially renamed topic if one write fails.

**Suggested fix:** Prepare a batch of changes, acquire the writer lock once, update affected entries incrementally, and refresh once at completion. Return a precise list of failures and support safe retries.

---

## M3. Library polling blocks ordinary application operations

**Files:** `src/app.rs:23–31,171–200`, `src/library.rs:94–112,362–393`

The watcher holds the shared library mutex throughout each recursive scan. Commands for opening notes, searching, and saving require that same mutex.

The scan runs every 1.5 seconds, even when nothing changes.

**Failure scenario:** On a large OneDrive vault or network-mounted folder, a slow metadata operation stalls unrelated searches and note switches.

**Suggested fix:** Perform filesystem enumeration outside the shared state lock. Apply incremental changes under a short lock, and use filesystem notifications with a less aggressive polling fallback.

---

## M4. Every saved edit causes excessive frontend work across all windows

**Files:** `src/app.rs:229–231,288–297,335–341`, `ui/app.js:138–152,321–374,1069–1098`

Every successful save broadcasts `notes-changed` to every window. Each window reloads all note summaries and topics. The main window rebuilds the complete visible note list and reattaches handlers.

Sticky windows also fetch the complete library despite displaying a single note.

**Failure scenario:** With 5,000 notes and ten open sticky windows, one typing pause can trigger eleven full library-summary requests, repeated topic calculations, and thousands of recreated DOM elements.

**Suggested fix:** Emit specific change events containing affected paths and revisions. Update individual rows, fetch only relevant note data in sticky windows, and virtualize large note lists.

---

## M5. Opening a note can trigger unsolicited external network requests

**Files:** `src/app.rs:469–478`, `ui/app.js:1524–1548`, `ui/clipboard.js:28–34,49–57`, `tauri.conf.json:30`

Remote image URLs are accepted and assigned directly to image elements. The security policy permits HTTPS images from arbitrary hosts.

The same behavior occurs when preparing rich clipboard HTML and sticky previews.

**Failure scenario:** An imported or agent-created note contains a remote image. Opening or previewing the note contacts the image host, potentially revealing when the note was viewed and the user's network address.

This also conflicts with the repository's requirement to avoid network activity while opening and switching notes.

**Suggested fix:** Block remote images by default, provide an explicit load action or trusted-host preference, and restrict the image CSP accordingly.

---

## M6. MCP can rename files despite promising stable paths

**Files:** `src/mcp.rs:10,179–214`, `src/library.rs:540–571`, `specs/001-notes-app/contracts/mcp-tools.md:7–12`

The MCP instructions tell agents that paths are stable and files are never renamed. However, `update_note` calls the same `set_title()` implementation used by the desktop application, which can rename an unlinked file.

**Failure scenario:** An agent retitles `Meeting.md`. Another agent or external automation holding that path subsequently receives a missing-note error.

**Suggested fix:** Give MCP retitling a property-only implementation that preserves the existing path, or deliberately revise and version the contract if renaming is intended.

---

## M7. MCP writes do not consistently record agent attribution

**Files:** `src/mcp.rs:187–220`, `src/library.rs:540–585`, `specs/001-notes-app/spec.md:266–269`

Body and topic updates record the MCP client name. Title-only and star operations do not.

This causes inconsistent behavior in the From Agents view and contradicts FR-024.

**Failure scenario:** An agent stars or retitles a previously human-authored note. The note continues to appear as entirely human-authored.

**Suggested fix:** Pass the caller identity through every MCP mutation and apply attribution within the same atomic update.

---

## M8. MCP append removes existing whitespace and changes newline conventions

**File:** `src/mcp.rs:187–203`

Appending begins by calling `trim_end()` on the existing body and inserts hard-coded LF separators. This removes existing trailing spaces, blank lines, and CRLF endings.

**Failure scenario:** An existing Markdown note ends in a two-space hard line break. An agent appends a paragraph, silently removing that formatting.

A front matter closing fence without a trailing newline can also be concatenated directly with newly supplied body text.

**Suggested fix:** Preserve the existing body verbatim, append only the minimum required separators using the detected newline format, and explicitly handle a closing fence at end of file.

---

## M9. Markdown filename casing is handled inconsistently

**Files:** `src/library.rs:70–76,94–108,146–148`

Scanning accepts Markdown extensions case-insensitively, then rewrites every occurrence of `.MD` in the relative path to `.md`.

The path validation code accepts only lowercase `.md`.

**Failure scenario:** On a case-sensitive filesystem, `Journal.MD` is indexed as `Journal.md`, which may not exist. A folder named `Archive.MD` also has its name changed in the constructed path. Mixed-case `.Md` files can appear in the list while failing path validation.

**Suggested fix:** Preserve filesystem paths exactly. Compare only the extension case-insensitively, using the same helper throughout scanning, validation, and title extraction.

---

## M10. Markdown relative links can resolve to the wrong note or break during rename

**Files:** `src/links.rs:25–33,39–79,89–102`, `src/library.rs:545–565`, `ui/cm-editor.js:819–827,1167–1171`, `src/app.rs:508–519`

The relative-path resolver only uses the linking note's directory in certain cases. A bare Markdown destination such as `B.md` is checked against the library root first.

Additionally, rendered Markdown links go through `open_link`, which rejects relative file paths.

**Failure scenario:** `Projects/A.md` links to `[B](B.md)`. Both `B.md` and `Projects/B.md` exist. Backlinks can be assigned to the root note, and retitling the actual sibling can break the original link. Clicking the link in the editor also fails.

**Suggested fix:** Retain whether a target originated from Markdown or a wikilink. Resolve Markdown paths relative to the source document first and route internal Markdown navigation through the library resolver.

---

## M11. Agent-created notes can miss their desktop notification

**Files:** `src/app.rs:108–112,182–199,207–226`, `src/mcp.rs:101–104`

Application setup loads the library before starting the watcher. The watcher calls `unseen()` only when a subsequent refresh reports a change.

**Failure scenario:** TinyNotes is closed. An agent creates a note and launches TinyNotes in the background. Setup loads the newly created note, the first watcher refresh detects no difference, and the user receives no notification until another library change occurs.

**Suggested fix:** Run the unseen-note check once after initial library loading, then continue checking after subsequent changes.

---

## M12. Temporary library unavailability can erase saved sticky-window state

**Files:** `src/app.rs:108–112`, `src/stickies.rs:338–351`

When the library cannot be loaded, startup substitutes an empty title map. Sticky restoration interprets every missing title as a deleted note and calls `forget()`.

**Failure scenario:** TinyNotes launches before a cloud drive mounts. All remembered sticky notes for the selected library are removed from `stickies.json`. Reconnecting the drive does not restore them.

**Suggested fix:** Distinguish an unavailable library from a successfully scanned empty library. Defer restoration and preserve saved entries until the root is accessible.

---

## M13. Stacked notes can be opened in multiple sticky windows

**Files:** `src/stickies.rs:72–77,204–218,317–321`, `src/stacks.rs:82–99`, `src/app.rs:408–410`

`stickies::open()` checks `window_for()`, which searches only front notes. The existing `holder()` helper also searches notes behind a stack, but opening a sticky does not use it.

**Failure scenario:** Note A is stacked behind note B. The user opens A as a sticky from the main window. TinyNotes creates another window for A while the original stack still contains it.

Both instances can subsequently edit the same file.

**Suggested fix:** Use `holder()` when opening a sticky. If the note already exists behind another note, bring it forward in that stack. Deduplicate merged stacks globally instead of relying on `Vec::dedup()`, which removes adjacent duplicates only.

---

## M14. Topic and sticky metadata silently reset after read errors

**Files:** `src/library.rs:316–334,385–391,605–635`, `src/stickies.rs:100–120`

JSON reads return default values for any failure, including malformed JSON and temporary access errors. Subsequent writes can replace the original state using those defaults.

Sticky-state writes also ignore write and rename failures.

**Failure scenario:** `topics.json` is temporarily incomplete during synchronization. TinyNotes reads an empty topic registry. Adding a topic then overwrites the original registry, removing saved empty topics, colors, and icons.

Similarly, a malformed `stickies.json` can be replaced when a window is moved.

**Suggested fix:** Distinguish missing files from malformed or unreadable files. Preserve the last known good state, retain a recovery copy, and refuse destructive updates until the file can be read safely.

---

## M15. Topic renaming can panic on Unicode-equivalent names

**File:** `src/library.rs:262–265,639–648`

The topic comparison lowercases names using Unicode rules, but the rename operation slices the original topic using the original byte length of another spelling.

```rust
format!("{new_name}{}", &t[name.len()..])
```

Equivalent lowercase names can have different UTF-8 lengths.

**Failure scenario:** Existing notes contain topic spellings `k` and `K`. They compare equal after lowercasing. Renaming the `k` topic can attempt to slice `K` at byte position one, which lies inside its UTF-8 encoding.

**Suggested fix:** Perform hierarchical matching and replacement by topic segments. Never calculate a slice boundary using the byte length of a different string.

---

# Low severity

## L1. Windows notification setup performs an unchecked allocation

**File:** `src/notify.rs:88–95`

The unsafe Windows shortcut creation code passes the result of `CoTaskMemAlloc` directly to `copy_nonoverlapping` without checking for a null pointer.

**Failure scenario:** If allocation fails during startup, the application performs an invalid memory operation.

**Suggested fix:** Check the allocation before copying and return an appropriate Windows error. Prefer a safe `PROPVARIANT` construction helper where available.

---

## L2. Find and replace silently stops after 5,000 matches

**File:** `ui/cm-editor.js:1455–1467,1487–1494`

The search loop stops collecting ranges after 5,000 matches. Replace All operates only on those collected ranges.

**Failure scenario:** A large imported note contains 6,000 occurrences of a term. Replace All changes 5,000 and leaves 1,000 unchanged without explaining the limit.

**Suggested fix:** Limit visual decorations independently from replacement processing. Report truncated counts explicitly and process every match when replacing all.

---

## L3. Copied Markdown tables can have different columns from the editor

**Files:** `ui/cm-editor.js:56–66`, `ui/markdown.js:239–242`, `ui/clipboard.js:43–46`

The editor's table parser recognizes escaped pipes. The clipboard's separate Markdown renderer splits cells using a plain `.split('|')`.

**Failure scenario:** A table cell containing `A \| B` displays correctly in TinyNotes but becomes two separate cells when copied into OneNote or Word.

**Suggested fix:** Share the table parsing implementation between the editor, clipboard renderer, and previews. Add clipboard fixtures containing escaped pipes and formatted cell contents.

---

## L4. Asynchronous image operations can affect the wrong document or clipboard contents

**Files:** `ui/app.js:1373–1380,1552–1560`, `ui/cm-editor.js:948–962`

Image paste captures the original note path, waits for asynchronous work, and then inserts through the currently active editor without confirming that it still displays the original note.

Rich copying can similarly overwrite the clipboard after a newer copy operation has already occurred.

**Failure scenario:** The user pastes a large image into note A and switches to note B before image persistence finishes. The attachment is stored beside A, but its Markdown link is inserted into B.

**Suggested fix:** Associate asynchronous operations with the originating document and revision. Cancel stale completions and guard delayed clipboard writes against newer copy actions.

---

## L5. macOS release recovery can become stuck after an interrupted submission

**File:** `scripts/release-macos.sh:47–56,82–88,97–107`

The release script redirects notarization submission output directly into the receipt file. Subsequent runs check only whether that file exists.

**Failure scenario:** A network error interrupts `notarytool submit` after shell redirection creates an empty receipt. The next run skips submission and fails while extracting the missing submission ID. Repeated runs continue failing.

**Suggested fix:** Write submission output to a temporary receipt, validate the returned ID, and rename the receipt into place only after validation. Check existing receipts for validity before resuming.

---

# Test coverage gaps

The repository has useful smoke tests and more storage-level coverage than many applications at this stage. The main weakness is that tests concentrate on successful, sequential operations. Several important failure modes occur between otherwise well-tested operations.

| Priority | Missing coverage | Existing coverage and gap |
|---|---|---|
| High | Failed saves and recovery | `scripts/ui-mock.cjs:89` always succeeds when saving. No simulated permission errors, disk-full errors, or locked files. |
| High | Concurrent MCP writers | `scripts/mcp-smoke.py:19–84` starts a single MCP process and executes requests sequentially. |
| High | Quit and window destruction | `scripts/stack-smoke.cjs:1–2` explicitly excludes native drops and movement. No slow-write or pending-title shutdown coverage. |
| High | Cross-library writes | No test delays a save, switches roots, and verifies that the new library remains untouched. |
| High | Filesystem containment | `src/library.rs:835–844` and `src/images.rs:121–127` test lexical traversal but omit symlinks and Windows reparse points. |
| High | Byte preservation | `src/frontmatter.rs:188–248` covers ordinary properties and CRLF but misses empty front matter, invalid encodings, mixed endings, and complex YAML continuations. |
| High | Conflict detection | `src/library.rs:817–833` deliberately sleeps before an external edit. It does not exercise identical timestamps, failed reads, or concurrent deletion. |
| High | Unicode correctness | `src/search.rs:81–112` and `scripts/touches-smoke.cjs:58–77` lack case-conversion expansion and contraction fixtures. |
| Medium | Agent access enforcement | `scripts/mcp-smoke.py` does not verify the disabled-access state or unreadable access preferences. |
| Medium | Storage performance | `src/search.rs:101–112` measures in-memory search only. It excludes scanning, topic rewrites, IPC serialization, and DOM rendering. |
| Medium | Metadata recovery | No tests cover malformed `topics.json`, malformed `stickies.json`, interrupted saves, or unavailable libraries during startup. |
| Medium | Native platform behavior | `.github/workflows/ci.yml:16–51` uses Ubuntu and Chromium. Windows-specific and macOS-specific integrations receive limited routine coverage. |

### CI leaves several existing smoke tests unused

**File:** `.github/workflows/ci.yml:32–51`

The standard CI workflow runs four browser suites. It omits existing suites for:

- `scripts/copy-smoke.cjs`
- `scripts/stack-smoke.cjs`
- `scripts/settings-smoke.cjs`
- `scripts/titlebar-smoke.cjs`
- `scripts/touches-smoke.cjs`
- `scripts/welcome-smoke.cjs`

These suites already exist, so adding them to routine CI is a relatively inexpensive improvement. Windows and macOS Rust compilation checks would also catch platform-specific regressions before release preparation.

---

# Top 5 things I would fix first

| Rank | Fix | Why |
|---|---|---|
| **1** | Make editor persistence failure-aware and require confirmed saves before closing, switching, or stacking. | Prevents ordinary user edits from disappearing. |
| **2** | Implement transactional note mutations with content-based revision checks and library identity validation. | Prevents concurrent agents, desktop windows, and library changes from overwriting one another. |
| **3** | Harden file preservation, including UTF-8 handling, front matter boundaries, line endings, and existing permissions. | Protects the user's original Markdown collection during routine edits. |
| **4** | Enforce resolved filesystem containment and fail safely when AI access preferences cannot be read. | Protects documents outside the selected library and respects explicit access decisions. |
| **5** | Replace repeated full-library refreshes with incremental indexing and batched writes, accompanied by regression tests. | Makes the application viable for large existing vaults and reduces the duration of write-related races. |

**Bottom line:** The application has a good foundation. Its most important architectural improvement would be a single, reliable persistence layer shared by every window and MCP operation, with explicit ownership, revision checking, failure recovery, and byte-preservation guarantees.