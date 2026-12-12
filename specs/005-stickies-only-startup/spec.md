# Feature Specification: Start as sticky notes only

**Feature Branch**: `005-stickies-only-startup`

**Created**: 2026-12-12

**Status**: Built (same change in TinyTasks)

**Input**: Evan: "I think some people may want settings for both apps where they can start it minimized
in tray. And a setting to start with sticky notes out. So together the two would allow someone to treat
either app as sticky notes only." Then, after a first version with longer settings: keep Settings to
two plain checkboxes, and put hiding sticky notes on a right-click of **Stickies**, with an eye showing
that they're hidden.

Sticky notes already come back at startup (`specs/002-sticky-new-note`).

## User Scenarios & Testing

### User Story 1 - Sticky notes only (Priority: P1)

A person only wants sticky notes on their desktop. They turn off **Open the main window at startup**
in Settings › General. Next time TinyNotes starts, only their sticky notes appear.

1. **Given** the setting is off and a notes folder is chosen, **When** TinyNotes starts, **Then** the
   main window stays hidden and the sticky notes come back.
2. **Given** the main window started hidden, **When** the person clicks the tray icon (Windows, Linux),
   clicks TinyNotes in the Dock (macOS) or opens TinyNotes again, **Then** the main window shows.
3. **Given** no notes folder is chosen yet, **Then** the main window shows anyway.
4. **Given** Windows or Linux with the tray icon off, nothing would show at startup, **Then** the main
   window shows anyway, so TinyNotes never starts invisibly.

### User Story 2 - Hide sticky notes, and see that they're hidden (Priority: P1)

1. **Given** sticky notes are open, **When** the person right-clicks **Stickies** in the sidebar and
   picks **Hide sticky notes**, **Then** they all hide and an eye-off icon appears beside the count.
2. **When** the person clicks the eye, or picks **Show sticky notes**, **Then** they all show again.
3. **Given** sticky notes were hidden when TinyNotes quit, **Then** they come back hidden.
4. **Given** sticky notes are hidden, **When** the person opens a note as a sticky note, **Then** they
   all come back out.
5. The menu bar's and tray's **Hide or show sticky notes** do the same and update the eye.

## Requirements

- **FR-001**: Per-computer marker files in `~/.tinynotes`: `start-hidden`, `stickies-hidden`, and
  `tray-off` (Settings › General › Show icon in the system tray, Windows and Linux only).
- **FR-002**: An agent's quiet launch (`--background`) is unchanged.
- **FR-003**: No new keyboard shortcuts. Settings has no descriptions under these checkboxes.
