//! Turns a recording in a note into text: paragraphs under its playbar, and a note of its own in
//! `Transcripts/` with a time on every sentence. What's still to do is kept in
//! `~/.tinynotes/transcripts/`, so it survives a restart.
//!
//! Works on `speech::Piece`s and knows nothing about the model that heard them.
use crate::frontmatter as fm;
use crate::library::{self, Library, Res};
use crate::speech::{self, Piece};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const FOLDER: &str = "Transcripts";

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct Job { pub library: PathBuf, pub note: String, /** The recording, in the library. */ pub file: String }

static WAKE: Mutex<Option<Sender<()>>> = Mutex::new(None);
/// How each recording's transcript is coming along, by file, for windows that open later.
static STATES: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);

fn queue() -> PathBuf { library::data_dir().join("transcripts") }

fn job_file(job: &Job) -> PathBuf {
    queue().join(format!("{}.json", &library::revision(format!("{}\n{}", job.library.display(), job.file).as_bytes())[..16]))
}

fn waiting() -> Vec<Job> {
    let mut files: Vec<_> = fs::read_dir(queue()).into_iter().flatten().flatten().map(|e| e.path()).collect();
    files.sort_by_key(|p| fs::metadata(p).and_then(|m| m.modified()).ok());
    files.iter().filter_map(|p| serde_json::from_slice(&fs::read(p).ok()?).ok()).collect()
}

pub fn wake() { if let Some(tx) = WAKE.lock().unwrap_or_else(|e| e.into_inner()).as_ref() { let _ = tx.send(()); } }

/// `state` is waiting, working, done or failed; "" when there's nothing to show any more.
fn tell(app: &AppHandle, job: &Job, state: &str, progress: f64, error: &str) {
    let v = json!({ "library": job.library, "note": job.note, "file": job.file, "state": state, "progress": progress, "error": error });
    let mut all = STATES.lock().unwrap_or_else(|e| e.into_inner());
    let all = all.get_or_insert_default();
    if state.is_empty() || state == "done" { all.remove(&job.file); } else { all.insert(job.file.clone(), v.clone()); }
    let _ = app.emit("transcript", v);
}

pub fn state_of(file: &str) -> Value {
    STATES.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(file).cloned()).unwrap_or_default()
}

/// Adds one to do. It waits for the model if that's still downloading.
pub fn add(app: &AppHandle, job: &Job) -> Res<()> {
    fs::create_dir_all(queue()).map_err(|e| e.to_string())?;
    library::atomic_write(&job_file(job), &serde_json::to_string(job).map_err(|e| e.to_string())?)?;
    tell(app, job, "waiting", 0.0, "");
    wake();
    Ok(())
}

/// The model's download was cancelled: what waited for it isn't wanted any more.
pub fn forget_waiting(app: &AppHandle) {
    if speech::ready() { return; }
    for job in waiting() { let _ = fs::remove_file(job_file(&job)); tell(app, &job, "", 0.0, ""); }
}

/// The note got a new path.
pub fn renamed(old: &str, new: &str) {
    for mut job in waiting() {
        if job.note != old { continue; }
        job.note = new.to_string();
        if let Ok(s) = serde_json::to_string(&job) { let _ = library::atomic_write(&job_file(&job), &s); }
    }
}

pub fn init(app: &AppHandle) {
    let (tx, rx) = channel();
    *WAKE.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    let app = app.clone();
    for job in waiting() { tell(&app, &job, "waiting", 0.0, ""); }
    std::thread::spawn(move || loop {
        let next = waiting().into_iter().find(|j| j.library.is_dir());
        // Not while recording: the computer may be busy with what's being talked about.
        if let Some(job) = next.filter(|_| speech::ready() && !crate::recording::active()) {
            let result = work(&app, &job);
            // Kept only if TinyNotes ends in the middle; a failure is shown, with Try again.
            let now = waiting().into_iter().find(|j| j.file == job.file && j.library == job.library).unwrap_or(job);
            let _ = fs::remove_file(job_file(&now));
            match result {
                Ok(()) => tell(&app, &now, "done", 1.0, ""),
                Err(e) => tell(&app, &now, "failed", 0.0, &e),
            }
            continue;
        }
        let _ = rx.recv_timeout(Duration::from_secs(5));
        while rx.try_recv().is_ok() {}
    });
}

fn work(app: &AppHandle, job: &Job) -> Res<()> {
    tell(app, job, "working", 0.0, "");
    let pieces = speech::transcribe(&job.library.join(&job.file), |p| { tell(app, job, "working", p, ""); true })?;
    let paragraphs = paragraphs(&pieces);
    if paragraphs.is_empty() { return Err("No words were heard in this recording.".into()); }
    // It may have been renamed while the words were being written.
    let note = waiting().into_iter().find(|j| j.file == job.file && j.library == job.library).map_or(job.note.clone(), |j| j.note);
    let changed = crate::app::in_library(app, &job.library, |l| write(l, &note, &job.file, &paragraphs))?;
    crate::app::changed_notes(app, &changed, false);
    Ok(())
}

// ---- the text ----

#[derive(Clone, Debug, PartialEq)]
struct Sentence { start: f64, end: f64, text: String }

fn ends(text: &str) -> bool {
    text.trim_end_matches(['"', '\'', ')', '”', '’', '»']).ends_with(['.', '?', '!', '…'])
}

/// Pieces that end in the middle of a sentence (at "3.5", or where the sound was cut to fit the
/// model) go on in the next one.
fn sentences(pieces: &[Piece]) -> Vec<Sentence> {
    let mut out: Vec<Sentence> = Vec::new();
    for p in pieces {
        let text = p.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() { continue; }
        match out.last_mut().filter(|s| !ends(&s.text)) {
            Some(s) => { s.text.push(' '); s.text.push_str(&text); s.end = p.end; }
            None => out.push(Sentence { start: p.start, end: p.end, text }),
        }
    }
    out
}

/// A paragraph ends after a sentence that's followed by a longer pause; the longer it is already,
/// the shorter the pause it takes.
fn paragraphs(pieces: &[Piece]) -> Vec<Vec<Sentence>> {
    let mut out: Vec<Vec<Sentence>> = Vec::new();
    for s in sentences(pieces) {
        let fits = out.last().is_some_and(|p| {
            let length: usize = p.iter().map(|s| s.text.len()).sum();
            let pause = s.start - p.last().map_or(0.0, |l| l.end);
            pause < match length { 0..=400 => 2.0, 401..=800 => 1.0, 801..=1400 => 0.4, _ => 0.0 }
        });
        if fits { out.last_mut().unwrap().push(s); } else { out.push(vec![s]); }
    }
    out
}

/// "2. Then" or "- 5 degrees" at the start of a line is speech, not a list.
fn plain(text: &str) -> String {
    let digits = text.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 && text[digits..].starts_with(['.', ')']) { return format!("{}\\{}", &text[..digits], &text[digits..]); }
    if text.starts_with(['#', '-', '+', '>', '*', '|', '`', '=']) { return format!("\\{text}"); }
    text.to_string()
}

fn clock(secs: f64) -> String {
    let s = secs.max(0.0) as u64;
    if s < 3600 { format!("{}:{:02}", s / 60, s % 60) } else { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) }
}

fn base(file: &str) -> &str { file.rsplit('/').next().unwrap_or(file) }

/// The name of a recording's transcript: `Recording 2026-12-28 10.42 transcript`.
pub fn name_for(file: &str) -> String {
    let b = base(file);
    format!("{} transcript", b.rsplit_once('.').map_or(b, |x| x.0))
}

/// The line of `body` that embeds the recording, as a range without its line ending.
fn embed_line(text: &str, file: &str) -> Option<(usize, usize)> {
    let want = base(file);
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let t = line.trim_end_matches(['\n', '\r']);
        let hit = t.match_indices("![").any(|(i, _)| {
            let rest = &t[i..];
            let target = rest.strip_prefix("![[").and_then(|r| r.split([']', '|']).next())
                .or_else(|| rest.split_once("](").and_then(|(_, r)| r.split(')').next()));
            target.is_some_and(|x| base(&crate::images::percent_decode(x.trim().trim_matches(['<', '>']))) == want)
        });
        if hit { return Some((at, at + t.len())); }
        at += line.len();
    }
    None
}

/// The note's text with the link and the paragraphs under the recording. None if the recording's
/// line is gone, or the transcript is there already.
fn insert(text: &str, file: &str, transcript: &str, paragraphs: &[Vec<Sentence>]) -> Option<String> {
    if text.contains(&format!("[[{transcript}")) { return None; }
    let (_, end) = embed_line(text, file)?;
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut add = format!("{nl}{nl}[[{transcript}|Transcript with timecodes]]");
    for p in paragraphs {
        let words = p.iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join(" ");
        add.push_str(&format!("{nl}{nl}{}", plain(&words)));
    }
    let rest = &text[end..];
    let next = rest.split_inclusive('\n').nth(1).unwrap_or("");
    if !next.trim().is_empty() { add.push_str(nl); }
    Some(format!("{}{add}{rest}", &text[..end]))
}

/// The transcript's own note. Two spaces end each line, which every Markdown app shows as a break.
fn timecoded(note: &str, transcript: &str, file: &str, paragraphs: &[Vec<Sentence>]) -> String {
    let link = format!("../{}", file.replace('%', "%25").replace(' ', "%20").replace('(', "%28").replace(')', "%29"));
    let name = transcript.strip_suffix(" transcript").unwrap_or(transcript);
    let mut s = format!("---\ntranscript: true\n---\nFrom [[{}]]\n\n![{name}]({link})\n", library::strip_md(note));
    for p in paragraphs {
        s.push('\n');
        s.push_str(&p.iter().map(|l| format!("**{}** {}", clock(l.start), l.text)).collect::<Vec<_>>().join("  \n"));
        s.push('\n');
    }
    s
}

/// Writes both. Returns the notes that changed.
fn write(l: &mut Library, note: &str, file: &str, paragraphs: &[Vec<Sentence>]) -> Res<Vec<String>> {
    l.refresh();
    // Moved in another app, or its line was moved to another note: find the recording.
    let holds = |n: &library::Note| !n.transcript && embed_line(&n.body, file).is_some();
    let home = l.get(note).filter(|n| holds(n)).or_else(|| l.notes.iter().find(|n| holds(n))).or_else(|| l.get(note)).map(|n| n.path.clone());
    let name = name_for(file);
    let path = format!("{FOLDER}/{name}.md");
    let text = timecoded(home.as_deref().unwrap_or(note), &name, file, paragraphs);
    let mut changed = vec![path.clone()];
    // Made before, then edited: that one stays as it is.
    if l.get(&path).is_none() { l.write_new(&path, &text)?; }
    if let Some(home) = home {
        for _ in 0..5 {
            let (raw, revision, editable) = l.read_for_display(&home)?;
            let Some(new) = insert(&raw, file, &name, paragraphs).filter(|_| editable) else { break };
            let saved = l.save(&home, &new, Some(&revision), Some(&raw), None)?;
            if saved.conflict.is_none() { changed.push(home.clone()); break; }
        }
    }
    Ok(changed)
}

/// Whether a note's front matter says it's a transcript.
pub fn is_transcript(props: &[fm::Prop]) -> bool {
    fm::get(props, "transcript").is_some_and(|p| p.text.trim().eq_ignore_ascii_case("true"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::temp_library;

    fn p(start: f64, end: f64, text: &str) -> Piece { Piece { start, end, text: text.into(), last: true } }

    #[test]
    fn paragraphs_break_only_after_sentences_and_at_pauses() {
        let all = paragraphs(&[
            p(0.0, 2.0, "Okay, the lens is 3.5"), p(2.1, 4.0, "millimeters wide."), p(4.3, 6.0, "It works."),
            p(9.0, 11.0, "And then"), p(15.0, 17.0, "nothing."), p(17.5, 18.0, "Really?"),
        ]);
        let text: Vec<Vec<&str>> = all.iter().map(|p| p.iter().map(|s| s.text.as_str()).collect()).collect();
        assert_eq!(text, [vec!["Okay, the lens is 3.5 millimeters wide.", "It works."], vec!["And then nothing.", "Really?"]]);
        // Someone who never pauses still gets paragraphs.
        let long: Vec<Piece> = (0..60).map(|i| p(i as f64 * 5.0, i as f64 * 5.0 + 4.5, "This is a sentence of about sixty letters, give or take some.")).collect();
        assert!((3..=8).contains(&paragraphs(&long).len()), "{}", paragraphs(&long).len());
        assert!(paragraphs(&[]).is_empty());
    }

    #[test]
    fn the_transcript_goes_under_its_recording_and_nothing_else_changes() {
        let words = paragraphs(&[p(0.0, 1.0, "One."), p(5.0, 6.0, "2. Two.")]);
        let raw = "---\ntopics: [A]\n---\nBefore.\n\n![R 1](attachments/R%201.mp3)\n\nTyped *meanwhile*\n![R 2](attachments/R%202.mp3)\nEnd";
        let link = "[[R 1 transcript|Transcript with timecodes]]";
        let new = insert(raw, "attachments/R 1.mp3", "R 1 transcript", &words).unwrap();
        assert_eq!(new, raw.replace("R%201.mp3)\n", &format!("R%201.mp3)\n\n{link}\n\nOne.\n\n2\\. Two.\n")));
        assert_eq!(insert(&new, "attachments/R 1.mp3", "R 1 transcript", &words), None, "once is enough");
        let tight = insert(raw, "attachments/R 2.mp3", "R 2 transcript", &words[..1]).unwrap();
        assert!(tight.ends_with("timecodes]]\n\nOne.\n\nEnd"), "{tight}");
        assert_eq!(insert("Gone.", "attachments/R 1.mp3", "x", &words), None);
        let crlf = insert("A\r\n\r\n![[R 1.mp3]]\r\n", "attachments/R 1.mp3", "R 1 transcript", &words[..1]).unwrap();
        assert_eq!(crlf, format!("A\r\n\r\n![[R 1.mp3]]\r\n\r\n{link}\r\n\r\nOne.\r\n"));
    }

    #[test]
    fn writing_makes_a_linked_note_that_is_marked_as_a_transcript() {
        let root = temp_library(&[("Work/Plan.md", "![R 1](attachments/R%201.mp3)\n"), ("Other.md", "x\n")]);
        let mut l = Library::load(&root);
        let words = paragraphs(&[p(0.0, 1.0, "One."), p(1.2, 3.0, "Two."), p(3725.0, 3726.0, "Three.")]);
        // The note was renamed by another app since.
        let changed = write(&mut l, "Gone.md", "Work/attachments/R 1.mp3", &words).unwrap();
        assert_eq!(changed, ["Transcripts/R 1 transcript.md", "Work/Plan.md"]);
        assert_eq!(fs::read_to_string(root.join(&changed[0])).unwrap(),
            "---\ntranscript: true\n---\nFrom [[Work/Plan]]\n\n![R 1](../Work/attachments/R%201.mp3)\n\n**0:00** One.  \n**0:01** Two.\n\n**1:02:05** Three.\n");
        assert_eq!(crate::links::resolve(&l, "R 1 transcript", "Work/Plan.md").as_deref(), Some("Transcripts/R 1 transcript.md"));
        assert_eq!(crate::links::resolve(&l, "Work/Plan", &changed[0]).as_deref(), Some("Work/Plan.md"));
        assert!(l.get(&changed[0]).unwrap().transcript && !l.get("Work/Plan.md").unwrap().transcript);
        assert!(crate::images::resolve_audio(&root, &changed[0], "../Work/attachments/R%201.mp3").is_none(), "no such file here");
        assert_eq!(write(&mut l, "Work/Plan.md", "Work/attachments/R 1.mp3", &words).unwrap().len(), 1, "a second time adds nothing");
        assert_eq!(crate::search::search(&l, "three", 9).iter().filter(|h| h.path == changed[0]).count(), 1, "search finds it");
    }
}
