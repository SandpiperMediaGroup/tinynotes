# Feature Specification: Start as sticky notes only

**Feature Branch**: `005-stickies-only-startup`

**Created**: 2026-12-12

**Status**: Built (same change in TinyTasks)

**Input**: Evan: "I think some people may want settings for both apps where they can start it minimized
in tray. And a setting to start with sticky notes out. So together the two would allow someone to treat
either app as sticky notes only."

Sticky notes already come back at startup (`specs/002-sticky-new-note`). This adds two per-computer
settings in a new **General** section of Settings, under **Startup**.

## User Scenarios & Testing

### User Story 1 - Sticky notes only (Priority: P1)

A person only wants sticky notes on their desktop. They turn on **Start with the main window hidden**
and keep **Show sticky notes at startup** on. Next time TinyNotes starts, only their sticky notes
appear.

**Acceptance Scenarios**:

1. **Given** start hidden is on and a notes folder is chosen, **When** TinyNotes starts, **Then** the
   main window stays hidden and the sticky notes that were open at quit come back.
2. **Given** the main window started hidden, **When** the person clicks the tray icon (Windows, Linux),
   clicks TinyNotes in the Dock (macOS) or opens TinyNotes again, **Then** the main window shows.
3. **Given** no notes folder is chosen yet, **When** TinyNotes starts, **Then** the main window shows
   anyway, so first start always works.

### User Story 2 - Start with sticky notes tucked away (Priority: P2)

1. **Given** **Show sticky notes at startup** is off, **When** TinyNotes starts, **Then** the sticky
   notes are reopened hidden in their places, and **Hide or show sticky notes** brings them out.

## Requirements

- **FR-001**: Both settings are saved per computer as marker files in `~/.tinynotes`
  (`start-hidden`, `start-stickies-hidden`), read before any window opens. Defaults keep today's
  behavior: main window shows, sticky notes show.
- **FR-002**: There is always a way back to the main window: the tray on Windows and Linux (TinyNotes
  always has one there), the Dock on macOS, and a second launch everywhere.
- **FR-003**: An agent's quiet launch (`--background`) is unchanged.
- **FR-004**: No new keyboard shortcuts.
