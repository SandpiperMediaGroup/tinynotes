# Tasks: Voice notes

## Step 1: Record and play (US1)

- [x] T001 `src/recorder.rs`: microphone to WAV with pause, lost-microphone recovery and failed-write retry; tests with a simulated microphone
- [x] T002 `src/recorder.rs`: finish into one checked file plus waveform peaks
- [x] T003 `src/recorder.rs`, `src/main.rs`: `tinynotes record`, its loopback connection and stopping when TinyNotes is gone
- [x] T004 `src/recording.rs`: start, control, save what a crash left; ask before quitting or updating
- [x] T005 `ui/recorder.js`, `ui/cm-editor.js`, `ui/markdown.js`: recorder bar and playbar for audio links
- [x] T006 `ui/app.js`, `ui/index.html`, `ui/style.css`: microphone button, All commands entry
- [x] T007 `Info.plist`, entitlements, `scripts/release-macos.sh`, content security policy
- [x] T008 Checks: `cargo test`, `scripts/recording-smoke.cjs`; README and Basics
- [ ] T009 Manual pass on macOS and Windows: permission prompt, unplugging, 45 minutes, killing the app

- [x] T028 `src/sound.rs`: .m4a by the system's encoder instead of MP3 (owner's request, Dec 29 2026)
- [ ] T029 Manual pass on macOS and Windows: record, play, transcribe, and play an older MP3

## Step 2: Transcripts (US2)

- [x] T010 `speech/`: the `tinynotes-speech` helper: the engine interface, the model table and Parakeet v3 (plan, Speech engines), tested with a fake realtime engine too; packaging it in both installers
- [x] T011 Model download: resume, check, size, cancel
- [x] T012 Paragraphs from pauses and sentence ends, under the recording (captures are placed in T018)
- [x] T013 Transcripts, in `Recordings/`, left out of All Notes and counts, kept in search, links and MCP
- [x] T014 Clickable times and the spoken line
- [x] T015 Settings: Recording page (microphone, model; the hotkey is T019)
- [ ] T015a Manual pass on macOS and Windows with the packaged helper

## Step 3: Floating bar and screenshots (US3)

- [x] T016 Floating bar that takes no focus and stays out of captures
- [x] T017 Area picker on every screen and display scale
- [x] T018 Screenshots into the transcript
- [x] T019 Hotkey
- [ ] T020 Manual pass on macOS and Windows (focus, full-screen apps, two screens at different scales, the
  permission prompt), then release

## Step 3b: Blocks (owner's request, Dec 28 2026)

- [x] T025 `ui/blocks.js`: a handle beside every block, to drag it or open its menu
- [x] T026 Remove a recording, with or without its words; audio and transcript go to the trash, with Undo
- [ ] T027 Manual pass on macOS and Windows: dragging with a real mouse and a trackpad

## Step 4: Clips (US4)

- [x] T021 Record an area to MP4
- [x] T022 Outline and Stop clip
- [x] T023 Playing a clip with its narration
- [ ] T024 Manual pass, then release
