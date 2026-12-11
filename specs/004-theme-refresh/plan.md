# Plan: 004 theme refresh

- `ui/themes.js`: palettes gain `extra` values: `side` (solid), `side-surface` (may be a gradient), `side-ink`, `side-muted`, `side-hover`, `side-accent`, `list-bg`, `link`, `note-surface`, plus per-theme `icon`, `kind`, `scene`. `paint()` sets each as a CSS variable with fallbacks to the old keys. Lines are mixed 45% toward the page so they stay soft.
- `ui/style.css`: `#sidebar` re-points `--ink`, `--muted`, `--soft`, `--bg-hover`, `--accent`, `--line` to the sidebar values, so every sidebar rule keeps working. `#list-pane` and the list half of the header use `--list-bg`. Links use `--link`. Sticky strip uses `color-mix(var(--ink) 5%)` over the note color. Snowfall is CSS on `[data-scene="snowfall"]`: two animated snow layers and an SVG landscape on `#sidebar`, an SVG string of lights on `.head-right`.
- `ui/settings.js`: theme cards rebuilt as rows (icon, swatch, name, description, tag).
- `ui/welcome.*`: three steps; `localStorage.onboarded` marks completion; existing users (folder already chosen at first load) are marked done.
- `src/assistants.rs`: `ai_access`, `set_ai_access` and `set_assistant` commands for Claude desktop, Claude Code, Codex (TOML via `toml_edit`), Cursor, VS Code (`servers`, typed stdio), Windsurf and Gemini CLI config files. The main switch is `~/.tinynotes/ai-access`; `mcp.rs` refuses tool calls while it's off. Unit tests cover merge, removal, TOML, backup and refusing bad files.
- `scripts/make_icons.py` + `src/appicon.rs`: icons for the seven new themes (gradient and glyph color per theme).
- Constitution IV lists the five original themes; amend it (patch) to say "its themes" and name the shared catalog.
