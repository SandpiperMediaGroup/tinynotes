# Implementation Plan: Voice notes

**Spec**: [spec.md](spec.md) | **Created**: 2026-12-28

## Constitution check

- **I. Files stay the user's.** The note gets plain Markdown; audio and images go to `attachments/`, as
  pasted images do. App-only data (waveform peaks) goes to `.tinynotes/`.
- **II. Topics, not folders.** `Transcripts/` is a place on disk. The interface shows no folder.
- **III. Fast and simple.** One button. No network on the paths for opening, switching or typing.
- **IV. Sibling of TinyTasks.** Look and wording follow the shared style. TinyTasks gets nothing here.
- **V. Evidence.** Pause, crash recovery and finishing are tested with a simulated microphone. Real
  microphones, permission prompts and screen capture need a manual pass on macOS and Windows.

## Structure

Two processes besides the window, so neither a crash nor the memory of speech recognition loses what was said:

- **`tinynotes record <session folder>`**: the same program in another mode, like `tinynotes mcp`. It
  writes the microphone to WAV files once a second, and on Stop turns them into one MP3.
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

- **In**: the helper is given a session folder and an engine's name. It reads the sound itself, from the WAV
  files, as one stream of 16 kHz mono samples. The files grow by whole seconds during a recording and
  `live.json` says whether one is still running, so the same reader can follow a recording or read a
  finished one. An engine that needs less delay can later ask the recorder for the samples over its
  connection; nothing else changes.
- **Out**: one line of JSON per piece of text, `{id, start, end, text, final}`, with times in the recording's
  time. A piece with `final: false` may be sent again under the same `id`. An engine that works after Stop
  sends only final ones.
- **Engine**: inside the helper, one interface: `accept(samples)`, which may return pieces, and `finish()`,
  which returns the rest. Each engine brings its own runtime, since a realtime model may not run on
  Parakeet's.
- **Models**: a table with each model's name, files, checksums, size, license and whether it is realtime.
  Settings and the download read that table.

Paragraphs, timecodes and placing screenshots work on the pieces, never on an engine's own output. Only
final pieces are written to the note or the transcript. With a realtime engine, a live preview could be
shown from the others, and Parakeet could still write the saved transcript.

### Time

A recording's time is the number of samples kept, so pauses and lost microphones take up none, and times
in transcripts match the finished audio exactly.

### In the note

```markdown
![Recording 2026-12-28 10.42](attachments/Recording%202026-12-28%2010.42.mp3)

[[Recording 2026-12-28 10.42 transcript|Transcript with timecodes]]

The transcript, in paragraphs.
```

The first line goes in when recording starts. The editor draws it as the recorder bar while that file is
being recorded, and as a playbar afterwards.

## Decisions

| Decision | Why | Instead of |
| --- | --- | --- |
| MP3, 64 kbit/s, one channel | Plays in both web views, on phones and in Obsidian; the same code on every system | System AAC encoders (different code per system), FLAC (four times the size) |
| A loopback connection | Tells each side at once when the other is gone, on every system | Pipes, which a killed process can leave half open |
| WAV first, MP3 on Stop | A WAV cut off anywhere is still readable | Encoding live |
| Paragraphs from pauses and sentence ends | No second model of 400 MB | Segment any Text |

## Settings and permissions

- `Info.plist`: `NSMicrophoneUsageDescription`. Entitlement `com.apple.security.device.audio-input`, which
  the release script must sign with.
- `media-src` in the content security policy, for audio from the notes folder.
- New dependencies: `cpal` (microphone), `hound` (WAV), `mp3lame-encoder` (LAME, LGPL). Step 2 adds the
  speech engine to its helper only. Step 3 adds `xcap`.

## Order of work

One pull request each: (1) record and play, (2) transcripts, (3) floating bar and screenshots, release;
(4) clips, release.
