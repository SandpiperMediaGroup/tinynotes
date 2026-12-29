# Feature Specification: Voice notes

**Feature Branch**: `008-voice-notes`

**Created**: 2026-12-28

**Status**: Planned; release 1 is user stories 1 to 3, release 2 is user story 4

**Input**: The owner: "We just add a microphone button to TinyNotes, and clicking that starts the
recording. When we're done, we get a playbar in the note where we made that, plus the transcript right
there and any screenshots in time to the transcript, already formatted. And there'd be a link to the
original transcript with timecodes right after the playbar." Later: a pause button, cropped screenshots
and screen clips recorded while narrating, and Parakeet v3 as the only model.

## User Scenarios & Testing

### User Story 1 - Record into a note and play it back (Priority: P1)

Someone writing a note clicks the microphone, talks, pauses for a phone call, resumes and stops. The
recording is in the note where the caret was, and plays there.

**Why this priority**: it is useful alone, and everything else hangs off a recording that is never lost.

**Independent Test**: record two minutes with one pause, stop, play it, and find the audio file beside
the note. No speech model is needed.

**Acceptance Scenarios**:

1. **Given** an open note, **When** the microphone is clicked, **Then** a recorder bar appears on its own
   line at the caret, showing the time and the sound level, and the note can still be typed in.
2. **Given** a recording, **When** it is paused, **Then** the time stops and nothing said is kept until
   Resume, and the finished audio has no gap where the pause was.
3. **Given** a recording, **When** Stop is clicked, **Then** the bar becomes a playbar that plays, seeks
   and changes speed.
4. **Given** a recording, **When** another note is opened or the window is closed, **Then** the recording
   goes on, and the red microphone in the header leads back to its note.
5. **Given** a recording, **When** TinyNotes crashes or is killed, **Then** the recording stops within a
   few seconds (owner, 2026-12-28).
6. **Given** a recording cut short (a crash, power loss, a killed process), **When** TinyNotes opens, **Then** what
   was recorded is saved into its note and a message says so.

### User Story 2 - Read what was said (Priority: P1)

After Stop, the transcript is written under the playbar as plain paragraphs, with a link to a second,
timecoded transcript.

**Why this priority**: the text is what makes a recording a note.

**Independent Test**: record a few minutes with pauses between thoughts; the note gets paragraphs without
timecodes, and the linked transcript gets one line per sentence with its time.

**Acceptance Scenarios**:

1. **Given** no speech model, **When** a recording stops, **Then** the note offers the download with its
   size, or to locate a copy that is on the computer already, and the recording plays meanwhile. A
   located copy is used where it is, and never changed or deleted.
2. **Given** the model, **When** a recording stops, **Then** progress shows under the playbar, and typing
   in the note during it is kept.
3. **Given** a finished transcript, **Then** paragraphs break only at the end of a sentence, where there
   was a longer pause or a capture.
4. **Given** a finished transcript, **When** its link is opened, **Then** each line has its time, a click
   on a time plays from there, and the line being spoken is marked.
5. **Given** timecoded transcripts, **Then** search finds them and notes can link to them, but All Notes
   and its count leave them out.

### User Story 3 - Capture the screen while talking (Priority: P2)

Someone narrating a playtest takes a screenshot of the whole screen or of an area, without leaving the
game. It lands in the transcript where they were talking about it.

**Independent Test**: record with a full-screen app in front, take one full and one cropped screenshot,
stop, and find both between the right paragraphs.

**Acceptance Scenarios**:

1. **Given** a recording, **When** TinyNotes isn't in front, **Then** the same bar floats over the other
   app and never takes focus from it.
2. **Given** the floating bar, **When** the snip button or its keys are pressed, **Then** the screen dims
   and a frame can be drawn; a click marks the whole screen; Screenshot or Clip is chosen beside it, Start
   takes it, and Esc cancels (owner, 2026-12-29).
3. **Given** captures, **Then** each stands at the paragraph break nearest its moment, in the note and in
   the timecoded transcript, and the bar itself is never in the picture.

### User Story 4 - Record a clip of an area (Priority: P3, release 2)

Someone marks an area and records a short interaction in it while narrating.

**Acceptance Scenarios**:

1. **Given** a marked area, **When** a clip records, **Then** only a thin outline shows around it, and the
   app under it can be used.
2. **Given** a running clip, **When** it is stopped, **Then** the narration goes on.
3. **Given** a finished note, **Then** the clip plays in place with the narration from that moment and
   without the computer's own sound.

### Edge Cases

- No microphone, or the system refuses it: nothing is added to the note, and the message says where to
  allow it.
- The microphone is unplugged: the bar says so and recording resumes by itself when one is back. The
  time stands still meanwhile, as in a pause.
- Nothing above silence for ten seconds: the bar says the microphone may be muted.
- The disk is full: recording retries, and the bar says audio isn't being saved.
- The notes folder is unavailable when a recording stops: the audio stays on this computer and is saved
  into the note the next time TinyNotes opens with that folder.
- Quitting or updating while recording asks to stop first.
- The recorder's line was deleted while recording: the audio file is still saved beside the note.
- Hiding the main window doesn't stop a recording; quitting asks first. A microphone is never left on
  without TinyNotes running.
- Only one recording runs at a time. The microphone isn't offered in a read-only note.
- Intel Macs record and play, but don't transcribe.

## Requirements

- **FR-001**: Audio MUST be written to disk at least once a second, on this computer, outside the notes
  folder, by a process of its own.
- **FR-002**: That copy MUST be deleted only after the finished file is in the notes folder and has been
  checked.
- **FR-003**: Everything in the note MUST be ordinary Markdown: a link to the audio, a link to the
  transcript, paragraphs and image links. Other apps show it as such.
- **FR-004**: Writing into the note MUST keep edits made meanwhile, in any window.
- **FR-005**: Audio MUST be compressed to about 30 MB an hour.
- **FR-006**: The network MUST be used only to download the model, and only after the user asks for it.
- **FR-007**: Recordings, transcripts and captures MUST stay on this computer and in the notes folder.
- **FR-010**: Removing a recording MUST move its audio and transcript to the notes folder's trash, never delete
  them, and MUST be undoable. Both stay while another note uses them.
- **FR-008**: A recording hotkey MUST be available in Settings and off until keys are chosen. So MUST keys for
  the snipper, which work only while recording: it isn't a snipping tool of its own (owner, 2026-12-29).
- **FR-009**: Changing or adding a speech model MUST need no change to the recorder, to how the note and
  transcript are written, or to the interface beyond offering it. That includes models that write words
  while someone talks (owner, 2026-12-28).

## Success Criteria

- **SC-001**: A 45-minute recording made while a game runs has no missing audio.
- **SC-002**: Killing TinyNotes at any moment of a recording loses at most two seconds.
- **SC-003**: Opening the app, switching notes and typing are as fast during a recording as without one.

## Assumptions

- No words appear while recording. A realtime model may be added later (FR-009).
- Parakeet v3 alone writes the words. No other model touches up the text (owner, 2026-12-28).
- A clip that's running when TinyNotes is killed is lost; the recording isn't. Pausing the recording pauses
  the clip, and stopping the recording saves it.
- A recording and what was captured during it are one block: moved or removed as one, with a frame around it
  under the pointer that takes no room. Text typed or pasted outside it stays outside.
- While a clip runs, the bar has Stop clip instead of Stop, so ending a clip can't end the recording.
- Clips carry the narration only, not the computer's sound, until the owner asks for it.
- "Record here" in a note's right-click menu records at the clicked place; while recording it reads
  "Stop recording". The menu stays the system's own, so spelling suggestions stay.
- Recording starts from the main window. Sticky notes show playbars, but have no microphone.
