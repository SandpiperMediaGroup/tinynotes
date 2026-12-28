# Star on GitHub card

Status: built (December 2026). Shared with TinyTasks, which has the same files.

## What people get

- A small card in the bottom-right corner of the main window: "Enjoying TinyNotes?", one line saying
  TinyNotes is open source and that a star helps other people find it, **Star on GitHub**, **Later**
  and a close button. It takes the theme's colors and fades in and out.
- It first shows on the fourth day someone uses TinyNotes, about 20 seconds after the window opens.
- **Star on GitHub** opens the repository in the browser. After that, or after closing the card, it
  never shows again. If the browser can't open, the card stays and says so.
- **Later**, or quitting without answering, brings it back once, three weeks on. It never shows more
  than twice.
- It never takes the focus, and never shows in a sticky note, on a first-start screen or while the
  window is behind other apps.

## How it works

- `ui/star-card.js` draws the card and asks `star_card_due` while the window is in front, at most
  once an hour. `src/starcard.rs` counts the days used and decides. Uses less than 12 hours apart
  count as one day. A showing is saved before the card appears.
- The count and the answer are in `~/.tinynotes/star-card.json` on this computer. Nothing is sent
  anywhere, and the app can't tell whether someone starred it: only that the button was pressed.

## Tasks

- [x] When it's due, saved on this computer, with tests
- [x] The card and its three buttons
- [x] Browser check for timing, buttons, sticky notes and small windows
- [ ] Try the real button on macOS and Windows

## Checks

- `cargo test starcard`: the fourth day, coming back once, clock changes, damaged file.
- `node scripts/star-smoke.cjs`: the card with a mocked backend. It doesn't cover the real browser
  opening.
