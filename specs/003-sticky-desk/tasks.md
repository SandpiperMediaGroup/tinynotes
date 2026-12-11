# Tasks: 003-sticky-desk

- [x] T001 `ui/clipboard.js`: Markdown → portable HTML (headings, lists, ☐/☑, tables, callouts, code, links, images)
- [x] T002 Editor copy and cut write HTML plus Markdown (`ui/cm-editor.js`); images upgraded after reading
- [x] T003 `src/clipboard.rs`: `copy_rich` (arboard, HTML + text) and `image_data` (data: URI, 8 MB cap)
- [x] T004 Copy Note: ⋯ menu, row menu, sticky strip button, Edit › Copy Note (⇧⌘C), to the window in front
- [x] T005 `src/arrange.rs`: `sticky_paths`, `arrange_stickies` (grid in the work area), `set_stickies_visible`, `collapse_note`
- [x] T006 File › Sticky Notes submenu and tray items: Copy All, Arrange, Hide or Show
- [x] T007 Collapse to a titled strip (double-click the strip), restore height
- [x] T008 `scripts/copy-smoke.cjs`; Rust tests for the grid and image types
- [x] T009 README, Basics, Settings shortcut, AGENTS.md
- [ ] T010 Manual: paste into OneNote for Windows and Mac (formatting, checklist, table, image)
- [ ] T011 Manual: resize from edges, collapse, arrange and hide/show on Windows and macOS
- [x] T012 Remember collapsed state in `stickies.json` (`collapsed`, open height kept in `h`)
- [x] T013 Stacks (P3): `src/stacks.rs`, title strips, bring forward, drag any strip to move, Unstack, Copy stack, Unstack all, `scripts/stack-smoke.cjs`
- [x] T016 Stack switch animation, hover preview, double-click corner for the default size
- [ ] T015 Manual: drag-to-stack and moving a stack by any strip on Windows and macOS (own window drag, outline, drop)
- [ ] T014 Port to TinyTasks with a per-app strip mark (P4)
