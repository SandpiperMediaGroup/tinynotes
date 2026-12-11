# Tasks: New note from a sticky note, and sticky notes that stay

- [x] T001 Read how Windows Sticky Notes handles +, X, Ctrl+N and reopening (spec.md)
- [x] T002 src/stickies.rs: labels, open with placement, `beside` placement, remembered list per folder; unit tests for placement and the list
- [x] T003 src/app.rs: `open_sticky` uses stickies; new `new_sticky` command; remember on move/resize, forget on close; follow renames in `set_title`; restore at startup; folder switch keeps the list
- [x] T004 ui: + button in the sticky strip, ⌘N/Ctrl+N in a sticky note, `fresh=1` opens blank with the caret in the title, URL follows renames
- [x] T005 scripts/ui-smoke.cjs: + and ⌘N call `new_sticky` with the note's topics; a fresh sticky note opens blank and focused
- [x] T006 Native check on Linux (Xvfb): restore at saved spots, + places right then further right, rename followed, X forgets, move remembered
- [x] T007 Docs: README, Basics, Settings shortcuts
