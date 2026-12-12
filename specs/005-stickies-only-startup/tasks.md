# Tasks: Start as sticky notes only

- [x] T001 `src/startup.rs`: marker files, `get_open_at_start` / `set_open_at_start`
- [x] T002 `src/app.rs`: main window hidden at startup when asked; tray switch (`get_show_tray` / `set_show_tray`); never start invisibly
- [x] T003 `src/arrange.rs`, `src/stickies.rs`: hidden state remembered and restored; `stickies_hidden`; opening a sticky note brings them back
- [x] T004 Sidebar: right-click Stickies to hide or show; eye-off icon while hidden
- [x] T005 Settings › General: two checkboxes (tray hidden on macOS)
- [x] T006 Checks: `scripts/ui-smoke.cjs` (eye, menu), `scripts/settings-smoke.cjs`; README
- [ ] T007 Manual pass on macOS and Windows: start with the window off, hide/quit/restart, tray off
