# Implementation Plan: Voice notes

**Spec**: [spec.md](spec.md) | **Created**: 2026-12-28

## Constitution check

- **I. Files stay the user's.** The note gets plain Markdown; audio goes to `Recordings/`, images to `attachments/`, as
  pasted images do. App-only data (waveform peaks) goes to `.tinynotes/`.
- **II. Topics, not folders.** `Recordings/` holds the audio and its transcripts on disk. The interface shows
  the topic Recordings, which transcripts get, and no folder.
- **III. Fast and simple.** One button. No network on the paths for opening, switching or typing.
- **IV. Sibling of TinyTasks.** Look and wording follow the shared style. TinyTasks gets nothing here.
- **V. Evidence.** Pause, crash recovery and finishing are tested with a simulated microphone. Real
  microphones, permission prompts and screen capture need a manual pass on macOS and Windows.

## Structure

Two processes besides the window, so neither a crash nor the memory of speech recognition loses what was said:

- **`tinynotes record <session folder>`**: the same program in another mode, like `tinynotes mcp`. It
  writes the microphone to WAV files once a second, and on Stop turns them into one .m4a file.
- **`tinynotes-speech`** (step 2): a helper program holding the speech engine. It is separate because the
  engine has no Intel Mac build and needs macOS 13.4, while TinyNotes runs on both. It exits after each
  transcript, which frees the model's memory.

### Session folder

`~/.tinynotes/recordings/<id>/`, on this computer and never synced.

| File | Written by | Holds |
| --- | --- | --- |
| `session.json` | window | library, note, the audio file's name, microphone |
| `live.json` | recorder | port and token while it runs |
| `audio-001.wav`, … | recorder | the sound; a new file after a lost microphone or a failed write |
| `events.jsonl` | recorder | captures and problems, each with its time in the recording |

### Talking to the recorder

The recorder listens on `127.0.0.1` on a free port. The first line of a connection is the token from
`live.json`; a wrong one closes it. After that the window sends `pause`, `resume` or `stop`, and the
recorder sends a line of JSON ten times a second: `{state, t, level, silent, error}`, where `state` is
`recording`, `paused`, `saving` or `done`. With nobody connected for three seconds, TinyNotes has
gone: the recorder stops and leaves the session folder, and the next start finishes it into the note.

### Speech engines

Parakeet v3 is the only engine for now. A realtime one, such as Nemotron streaming, must fit later without
touching the rest, so everything outside `tinynotes-speech` knows only this:

- **In**: the helper is given an audio file, an engine's name and its model's folder. It reads the finished
  .m4a, MP3 or WAV file itself and hands the engine one stream of 16 kHz mono samples, in pieces of any size. For a realtime
  engine that reader can follow the session's WAV files instead, which grow by whole seconds during a
  recording, or ask the recorder for the samples over its connection; nothing else changes.
- **Out**: one line of JSON per piece of text, `{id, start, end, text, final}`, with times in the recording's
  time. A piece with `final: false` may be sent again under the same `id`. An engine that works after Stop
  sends only final ones.
- **Engine**: inside the helper, one interface: `accept(samples)`, which may return pieces, and `finish()`,
  which returns the rest. Each engine brings its own runtime, since a realtime model may not run on
  Parakeet's.
- **Models**: a table with each model's name, files, checksums, size, license and whether it is realtime.
  Settings and the download read that table (`speech/models.json`). Each file is fetched from a fixed
  revision and used only if its checksum matches; a download that breaks off goes on where it stopped.

Paragraphs, timecodes and placing screenshots work on the pieces, never on an engine's own output. Only
final pieces are written to the note or the transcript. With a realtime engine, a live preview could be
shown from the others, and Parakeet could still write the saved transcript.

### Transcripts

What's still to transcribe is a small file per recording in `~/.tinynotes/transcripts/`, so it survives a
restart and a model that's still downloading. One at a time, below normal priority, and not while
recording. The transcript's own note is written first, then the link and paragraphs go under the
recording's line through the same merging save as everything else, once: if the link is there already,
nothing is added. If the line has moved to another note, they go there.

The transcript's note has `transcript: true` in its front matter. That property, not the folder, keeps it out
of All Notes, so a folder someone already calls Transcripts stays as it is. It has no topics unless the user
adds some; it then shows under them.

### Time

A recording's time is the number of samples kept, so pauses and lost microphones take up none, and times
in transcripts match the finished audio exactly.

### In the note

```markdown
![Recording 2026-12-28 10.42](Recordings/Recording%202026-12-28%2010.42.m4a)

[[Recording 2026-12-28 10.42 transcript|Transcript with timecodes]]

The transcript, in paragraphs, with screenshots and clips between them.
<!-- /recording -->
```

The first line goes in when recording starts. The editor draws it as the recorder bar while that file is
being recorded, and as a playbar afterwards.

The last line ends the block of what belongs to the recording. It's written with the first one, and screenshots,
clips and the transcript go between them. The editor keeps it out of sight, on its own line and with its
recording, and shows a frame around the block under the pointer. The block is ordinary Markdown inside: a
callout would need `>` on every line, which gets in the way of typing and other apps' editing. A recording
without that line works too, as only its bar.

## Decisions

| Decision | Why | Instead of |
| --- | --- | --- |
| AAC in .m4a, one channel, by the system's encoder (`src/sound.rs`): 64 kbit/s, and 96 on Windows, the least its encoder makes | Plays in both web views, on phones and in Obsidian, and nothing to ship or license. Owner's choice, Dec 29, 2026 | MP3 by LAME, as in 1.4.0 (LGPL, which the commercial license would have to allow for), FLAC (four times the size) |
| WAV where the system has no encoder: Linux without `ffmpeg`, Windows N | The recording is never lost, and WAV plays everywhere | Refusing to record |
| An MP3 that 1.4.0 left unfinished is finished as .m4a, and its link in the note changed | There is no MP3 encoder any more | Keeping LAME for that |
| A loopback connection | Tells each side at once when the other is gone, on every system | Pipes, which a killed process can leave half open |
| WAV first, .m4a on Stop | A WAV cut off anywhere is still readable | Encoding live |
| Our own decoder for Parakeet (`speech/src/parakeet.rs`) | `transcribe-rs` ignores how far the model says to move on after each word. On 8 minutes of read speech with pauses and room noise, 19% of the words were wrong with it and 4% are now | `transcribe-rs` |
| The model files of December 23, 2026 | The older ones repeat words when there is noise, and are less accurate on processors without VNNI | The files of August 2025 |
| Sound is read a stretch at a time, parted at pauses of a second | Gives real pause lengths, which paragraphs need, and pauses cost no time | 30 seconds at a time |
| Paragraphs from pauses and sentence ends | No second model of 400 MB | Segment any Text |

## Screenshots

- **The bar** (`capture.rs`, `bar.html`) is a window that shows while recording and the main window isn't in
  front. It takes no focus: `WS_EX_NOACTIVATE` on Windows; on macOS the window becomes an `NSPanel`, the
  only kind that can be clicked without its app coming forward.
- **The picker** reads every screen when the snip button or its keys are pressed, then shows those pictures dimmed, one window
  per screen. So menus and tooltips stay in the picture, the bar never is, and no see-through window is
  needed. The pictures stay in memory and reach the page over `screen://`.
- **Snip keys** (`hotkey.rs`) are registered only while a recording runs, so other apps have them otherwise.
- **Reading the screen** (`screen.rs`): GDI on Windows, `screencapture` on macOS, GDK on Linux with X11. The
  `xcap` crate does the same but needs PipeWire to build on Linux.
- **The note**: a screenshot goes under the recorder bar at once, so nothing depends on a transcript. Its
  time goes into `events.jsonl`, and from there beside the recording's shape in `.tinynotes/waveforms/`.
  When the transcript is written, the screenshots still standing there move to the sentence break nearest
  their time. One the user moved or deleted is left alone.

## Clips

- **Recording** (`film.rs`): H.264 in MP4, without sound, up to 30 pictures a second, by the system's encoder:
  Media Foundation on Windows (looked up at run time, since Windows N lacks it), ScreenCaptureKit and
  AVAssetWriter on macOS 12.3 and newer, `ffmpeg` on Linux if it's installed. Shipping an encoder would mean
  H.264 license fees, and Safari's engine doesn't play the free formats everywhere.
- **Time**: a clip's clock follows the recording's, so it stands still in a pause and the narration fits.
- **The narration** isn't copied into the clip. The clip is listed with its time beside the recording's shape,
  like a screenshot, and playing it plays the recording from there. In other apps the clip is silent.
- **The outline** is a small window of the system's own that clicks go through. It, the clip's bar and the
  recording's bar stay out of the picture on Windows and macOS.

## Settings and permissions

- `Info.plist`: `NSMicrophoneUsageDescription`. Entitlement `com.apple.security.device.audio-input`, which
  the release script must sign with.
- `media-src` in the content security policy, for audio from the notes folder.
- New dependencies: `cpal` (microphone), `hound` (WAV). The encoders are the systems' own. Step 2 adds the
  speech engine to its helper only. Step 3 adds `png` and
  `tauri-plugin-global-shortcut`.

## Order of work

One pull request each: (1) record and play, (2) transcripts, (3) floating bar and screenshots, release;
(4) clips, release.
