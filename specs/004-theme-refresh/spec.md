# Feature Specification: Sharper themes, new themes, and a fuller first start

**Feature Branch**: `claude/project-thread-mo3x25`
**Created**: 2026-12-11
**Status**: Built
**Input**: Evan, Dec 11: "I would like to sharpen the look of the themes. Solarized, for example, is too low contrast. Can we mock some additional themes and updates to existing ones? I'm wondering about bicolor, gradients, and more." After reviewing the theme lab (https://claude.ai/artifact/7HFvE93LGZE3NEKmBJwryP): "These themes are good to go. No Riso. I dig the presentation of themes, too, so we could do something in TinyNotes style in settings. Also, when launching the app for the first time, we should prompt people to pick a directory/folder location as well as a theme and maybe some other things like 'enable local MCP' in non dev speak."

## Decisions from the theme lab

- Sticky notes are one color in every theme: the strip at the top is the same color, one small step darker (light) or lighter (dark). Newsprint stickies are white.
- Dividing lines stay soft; no accent bar on the selected note row.
- Each theme has its own app icon color.
- Snowfall: very muted, slow falling snow over the sidebar, a winter landscape at the foot of the sidebar, twinkling lights across the top of the note only.

## User Scenarios

### User Story 1 - Text is easy to read in every theme (P1)
Every theme's text passes 4.5:1 contrast against what it sits on: body text, secondary text, dates and hints, sidebar text and counts, links, and sticky note text.

### User Story 2 - More looks to choose from (P1)
Settings offers the five themes (sharpened) plus Newsprint, Harbor, Dusk, Graphite, Sea glass, Tomato and Snowfall, each in light and dark. Bicolor themes give the sidebar its own color; gradient themes put the gradient only on the sidebar and sticky notes, never behind the text being written.

### User Story 3 - Picking a theme shows what you get (P2)
Each theme in Settings is a card with its app icon, a two-tone preview, its name, a short description, and a tag for the new kinds (High contrast, Bicolor, Gradient, Holiday).

### User Story 4 - First start sets everything up (P1)
The first-start window walks through three steps: choose the notes folder (and how to organize it), pick a look (mode and theme), and let AI assistants use your notes. The last step has one switch, "Let AI assistants use your notes", that turns all AI access on or off, then lists AI apps found on this computer (Claude, Claude Code, Codex, Cursor, VS Code, Windsurf, Gemini CLI) with a switch each, which adds or removes TinyNotes in that app's settings, and a way to copy the setup for other apps. Every step after the folder can be skipped and changed later in Settings.

**Acceptance**:
1. A user who already chose a folder in an earlier version never sees the theme or AI steps again.
2. When the folder goes missing later, the window shows only the folder step.
3. Turning an app on or off keeps everything else in the app's settings file, and leaves a backup next to it.
4. Settings > Agents shows the same switches.
5. With the main switch off, the MCP server refuses every tool call, whatever apps are set up.

## Requirements
- **FR-001** Theme data stays in `ui/themes.js`; new keys (sidebar, list, link, sticky surface, scene) default to the existing ones so older palettes still work.
- **FR-002** No network on any of these paths; the snow, landscape and lights are drawn locally and stop moving when the system asks for reduced motion.
- **FR-003** Turning an AI app on or off only writes that app's MCP settings file, merges the `tinynotes` entry, and refuses to touch a file it can't parse.
- **FR-004** TinyTasks shares the themes: the same palette data should go to TinyTasks later (handoff list).
