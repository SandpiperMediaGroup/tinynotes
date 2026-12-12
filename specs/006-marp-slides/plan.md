# Plan: Present Marp slide decks

- **Detection**: `library::parse` sets `Note.marp` from `marp: true` in front matter. `list_notes` and
  `read_note` (app) carry it as `marp`; MCP's `list_notes` as `slides`.
- **Renderer**: `@marp-team/marp-core` (MIT) bundled by `scripts/build-marp.mjs` into
  `ui/vendor/marp.js` (window.MarpCore, with the WebKit SVG polyfill). MathJax is stubbed out (KaTeX
  only, ~2 MB bundle instead of ~4 MB); KaTeX's woff2 fonts are copied to `ui/vendor/katex/`.
- **Window**: `src/present.rs`. Label `present`, full screen, `present.html#<path>`. `open_presentation`
  is async (window-creating commands deadlock on Windows when sync). A second request reuses the window
  with a `present-note` event. `close_presentation` checks the label. Added to the `default` capability.
- **Agents**: the MCP server runs in another process, so `present_slides` writes
  `<data>/present-request.json` ({path, library, at}); the app's library watcher (every ~1.5 s) takes it,
  ignores stale (>2 min) or other-library requests, and opens the window.
- **UI**: `#present-note` in `.note-tools` before the star, hidden unless the note is a deck (the
  list's copy wins, so a just-saved `marp: true` counts). Row menu `data-action="present"`, command
  `present`.
