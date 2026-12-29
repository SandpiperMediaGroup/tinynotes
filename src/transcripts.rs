//! Turns a recording in a note into text: paragraphs under its playbar, and a note of its own in
//! `Recordings/` with a time on every sentence. What's still to do is kept in
//! `~/.tinynotes/transcripts/`, so it survives a restart.
//!
//! Works on `speech::Piece`s and knows nothing about the model that heard them.
use crate::frontmatter as fm;
use crate::library::{self, Library, Res};
use crate::recorder::Shot;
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

/// Where recordings and their transcripts are, in the notes folder. Transcripts have it as their topic.
pub const FOLDER: &str = "Recordings";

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

/// The recording was removed.
pub fn forget(app: &AppHandle, file: &str) {
    for job in waiting().into_iter().filter(|j| j.file == file) { let _ = fs::remove_file(job_file(&job)); tell(app, &job, "", 0.0, ""); }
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
        if let Some(job) = next.filter(|_| speech::ready() && !crate::recording::active() && !crate::capture::clipping()) {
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
    if !job.library.join(&job.file).exists() { return Ok(()); } // removed meanwhile
    let paragraphs = paragraphs(&pieces, &crate::recorder::shots_of(&job.library, &job.file));
    if !paragraphs.iter().any(|p| matches!(p, Part::Words(_))) { return Err("No words were heard in this recording.".into()); }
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

/// What a transcript is made of, in order.
#[derive(Clone, Debug, PartialEq)]
enum Part { Words(Vec<Sentence>), Shot(Shot) }

/// A paragraph ends after a sentence that's followed by a longer pause; the longer it is already,
/// the shorter the pause it takes. A screenshot stands between two sentences, at the end of the one
/// being said that's nearer, and ends a paragraph too.
fn paragraphs(pieces: &[Piece], shots: &[Shot]) -> Vec<Part> {
    let mut out: Vec<Part> = Vec::new();
    let mut shots = shots.to_vec();
    shots.sort_by(|a, b| a.t.total_cmp(&b.t));
    let mut shots = shots.into_iter().peekable();
    for s in sentences(pieces) {
        while let Some(shot) = shots.next_if(|x| x.t < (s.start + s.end) / 2.0) { out.push(Part::Shot(shot)); }
        if let Some(Part::Words(p)) = out.last_mut() {
            let length: usize = p.iter().map(|s| s.text.len()).sum();
            let pause = s.start - p.last().map_or(0.0, |l| l.end);
            if pause < match length { 0..=400 => 2.0, 401..=800 => 1.0, 801..=1400 => 0.4, _ => 0.0 } { p.push(s); continue; }
        }
        out.push(Part::Words(vec![s]));
    }
    out.extend(shots.map(Part::Shot));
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

pub fn has_recording(text: &str, file: &str) -> bool { embed_line(text, file).is_some() }

/// The screenshots standing right under the recording since they were taken: where they end, and
/// each one's file and line.
fn waiting_shots<'a>(text: &'a str, end: usize, shots: &[Shot]) -> (usize, Vec<(String, &'a str)>) {
    let (mut last, mut found, mut at) = (end, Vec::new(), end);
    for line in text[end..].split_inclusive('\n') {
        let t = line.trim_end_matches(['\n', '\r']);
        if !t.trim().is_empty() {
            let shot = shots.iter().find(|s| t.starts_with("![") && t.matches("![").count() == 1 && t.ends_with([')', ']']) && embed_line(t, &s.file).is_some());
            let Some(shot) = shot else { break };
            found.push((shot.file.clone(), t));
            last = at + t.len();
        }
        at += line.len();
    }
    (last, found)
}

/// Ends the block of a recording and what was captured during it (`REC_END` in ui/markdown.js).
const END: &str = "<!-- /recording -->";

fn newline(text: &str) -> &'static str { if text.contains("\r\n") { "\r\n" } else { "\n" } }

/// `text` with `add` in place of what's between `from` and `to`, and a blank line after it unless its block ends there.
fn put(text: &str, from: usize, to: usize, mut add: String) -> String {
    let rest = &text[to..];
    let next = rest.split_inclusive('\n').nth(1).unwrap_or("").trim();
    if !next.is_empty() && next != END { add.push_str(newline(text)); }
    format!("{}{add}{rest}", &text[..from])
}

/// The note's text with the link and the paragraphs under the recording, and the screenshots moved
/// from there to where they were taken. One that was moved or deleted since stays that way. None if
/// the recording's line is gone, or the transcript is there already.
fn insert(text: &str, file: &str, transcript: &str, parts: &[Part]) -> Option<String> {
    if text.contains(&format!("[[{transcript}")) { return None; }
    let (_, end) = embed_line(text, file)?;
    let nl = newline(text);
    let shots: Vec<Shot> = parts.iter().filter_map(|p| if let Part::Shot(s) = p { Some(s.clone()) } else { None }).collect();
    let (to, lines) = waiting_shots(text, end, &shots);
    let mut add = format!("{nl}{nl}[[{transcript}|Transcript with timecodes]]");
    for p in parts {
        let text = match p {
            Part::Words(p) => plain(&p.iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join(" ")),
            Part::Shot(s) => match lines.iter().find(|l| l.0 == s.file) { Some(l) => l.1.to_string(), None => continue },
        };
        add.push_str(&format!("{nl}{nl}{text}"));
    }
    Some(put(text, end, to, add))
}

/// The note's text with a new screenshot under the recording, after the ones there already. At the
/// end if the recording's line is gone.
fn with_shot(text: &str, file: &str, before: &[Shot], link: &str) -> String {
    let nl = newline(text);
    match embed_line(text, file) {
        Some((_, end)) => { let at = waiting_shots(text, end, before).0; put(text, at, at, format!("{nl}{nl}![]({link})")) }
        None => format!("{}{nl}{nl}![]({link}){nl}", text.trim_end_matches(['\n', '\r'])),
    }
}

/// Puts a screenshot in the note while the recording goes on. `before` are the earlier ones.
pub fn add_shot(l: &mut Library, note: &str, file: &str, before: &[Shot], link: &str) -> Res<Vec<String>> {
    l.refresh();
    for _ in 0..5 {
        let (raw, revision, editable) = l.read_for_display(note)?;
        if !editable { break; }
        if l.save(note, &with_shot(&raw, file, before, link), Some(&revision), Some(&raw), None)?.conflict.is_none() { return Ok(vec![note.to_string()]); }
    }
    Err("It’s in the attachments folder, but it couldn’t be put in the note.".into())
}

fn from_transcripts(file: &str) -> String {
    let near = file.strip_prefix(FOLDER).and_then(|f| f.strip_prefix('/')).map_or(format!("../{file}"), str::to_string);
    near.replace('%', "%25").replace(' ', "%20").replace('(', "%28").replace(')', "%29")
}

/// The transcript's own note. Two spaces end each line, which every Markdown app shows as a break.
fn timecoded(note: &str, transcript: &str, file: &str, parts: &[Part]) -> String {
    let name = transcript.strip_suffix(" transcript").unwrap_or(transcript);
    let mut s = format!("---\ntopics: [{FOLDER}]\ntranscript: true\n---\nFrom [[{}]]\n\n![{name}]({})\n", library::strip_md(note), from_transcripts(file));
    for p in parts {
        s.push('\n');
        match p {
            Part::Words(p) => s.push_str(&p.iter().map(|l| format!("**{}** {}", clock(l.start), l.text)).collect::<Vec<_>>().join("  \n")),
            Part::Shot(shot) => s.push_str(&format!("**{}** ![]({})", clock(shot.t), from_transcripts(&shot.file))),
        }
        s.push('\n');
    }
    s
}

/// Writes both. Returns the notes that changed.
fn write(l: &mut Library, note: &str, file: &str, paragraphs: &[Part]) -> Res<Vec<String>> {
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
    fn words(pieces: &[Piece]) -> Vec<Part> { paragraphs(pieces, &[]) }
    fn shot(t: f64, name: &str) -> Shot { Shot { t, file: format!("Work/attachments/{name}.png") } }
    /// The sentences of each paragraph, and the file of each screenshot.
    fn texts(all: &[Part]) -> Vec<Vec<&str>> {
        all.iter().map(|p| match p { Part::Words(p) => p.iter().map(|s| s.text.as_str()).collect(), Part::Shot(s) => vec![base(&s.file)] }).collect()
    }

    #[test]
    fn paragraphs_break_only_after_sentences_and_at_pauses() {
        let all = words(&[
            p(0.0, 2.0, "Okay, the lens is 3.5"), p(2.1, 4.0, "millimeters wide."), p(4.3, 6.0, "It works."),
            p(9.0, 11.0, "And then"), p(15.0, 17.0, "nothing."), p(17.5, 18.0, "Really?"),
        ]);
        assert_eq!(texts(&all), [vec!["Okay, the lens is 3.5 millimeters wide.", "It works."], vec!["And then nothing.", "Really?"]]);
        // Someone who never pauses still gets paragraphs.
        let long: Vec<Piece> = (0..60).map(|i| p(i as f64 * 5.0, i as f64 * 5.0 + 4.5, "This is a sentence of about sixty letters, give or take some.")).collect();
        assert!((3..=8).contains(&words(&long).len()), "{}", words(&long).len());
        assert!(words(&[]).is_empty());
    }

    #[test]
    fn screenshots_stand_between_the_sentences_they_were_taken_in() {
        let said = [p(0.0, 2.0, "One."), p(2.2, 6.0, "Two."), p(6.2, 8.0, "Three.")];
        let all = paragraphs(&said, &[shot(9.0, "end"), shot(5.0, "late in two"), shot(2.5, "early in two"), shot(5.5, "again")]);
        assert_eq!(texts(&all), [vec!["One."], vec!["early in two.png"], vec!["Two."], vec!["late in two.png"], vec!["again.png"], vec!["Three."], vec!["end.png"]]);

        // While recording they're under it, in order, whatever else is typed there.
        let shots = [shot(2.5, "S 1"), shot(5.0, "S 2"), shot(9.0, "S 3"), shot(9.5, "S 4")];
        let mut note = "Before.\n\n![R](attachments/R.mp3)\nTyped.\n".to_string();
        for i in 0..4 { note = with_shot(&note, "Work/attachments/R.mp3", &shots[..i], &format!("attachments/S%20{}.png", i + 1)); }
        assert_eq!(note, "Before.\n\n![R](attachments/R.mp3)\n\n![](attachments/S%201.png)\n\n![](attachments/S%202.png)\n\n![](attachments/S%203.png)\n\n![](attachments/S%204.png)\n\nTyped.\n");
        // One was deleted and one moved by the time the words are there.
        let note = note.replace("![](attachments/S%202.png)\n\n", "").replace("![](attachments/S%204.png)\n\nTyped.", "Typed ![](attachments/S%204.png).");
        let new = insert(&note, "Work/attachments/R.mp3", "R transcript", &paragraphs(&said, &shots)).unwrap();
        assert_eq!(new, "Before.\n\n![R](attachments/R.mp3)\n\n[[R transcript|Transcript with timecodes]]\n\nOne.\n\n![](attachments/S%201.png)\n\nTwo.\n\nThree.\n\n![](attachments/S%203.png)\n\nTyped ![](attachments/S%204.png).\n");
        // In a block of its own, everything stays in it, and what's typed after it stays out.
        let mut note = format!("![R](attachments/R.mp3)\r\n{END}\r\n\r\nTyped.\r\n");
        for i in 0..2 { note = with_shot(&note, "Work/attachments/R.mp3", &shots[..i], &format!("attachments/S%20{}.png", i + 1)); }
        assert_eq!(note, format!("![R](attachments/R.mp3)\r\n\r\n![](attachments/S%201.png)\r\n\r\n![](attachments/S%202.png)\r\n{END}\r\n\r\nTyped.\r\n"));
        let new = insert(&note, "Work/attachments/R.mp3", "R transcript", &paragraphs(&said, &shots[..2])).unwrap();
        assert!(new.contains("timecodes]]\r\n\r\nOne.\r\n") && new.ends_with(&format!("\r\n\r\nThree.\r\n{END}\r\n\r\nTyped.\r\n")), "{new}");
        let own = timecoded("Work/A.md", "R transcript", "Work/attachments/R.mp3", &paragraphs(&said, &shots[..1]));
        assert!(own.ends_with("**0:00** One.\n\n**0:02** ![](../Work/attachments/S%201.png)\n\n**0:02** Two.  \n**0:06** Three.\n"), "{own}");
        assert_eq!(with_shot("Gone.\n", "R.mp3", &[], "attachments/S.png"), "Gone.\n\n![](attachments/S.png)\n");
    }

    #[test]
    fn the_transcript_goes_under_its_recording_and_nothing_else_changes() {
        let words = words(&[p(0.0, 1.0, "One."), p(5.0, 6.0, "2. Two.")]);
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
        let words = words(&[p(0.0, 1.0, "One."), p(1.2, 3.0, "Two."), p(3725.0, 3726.0, "Three.")]);
        // The note was renamed by another app since.
        let changed = write(&mut l, "Gone.md", "Work/attachments/R 1.mp3", &words).unwrap();
        assert_eq!(changed, ["Recordings/R 1 transcript.md", "Work/Plan.md"]);
        assert_eq!(fs::read_to_string(root.join(&changed[0])).unwrap(),
            "---\ntopics: [Recordings]\ntranscript: true\n---\nFrom [[Work/Plan]]\n\n![R 1](../Work/attachments/R%201.mp3)\n\n**0:00** One.  \n**0:01** Two.\n\n**1:02:05** Three.\n");
        assert_eq!(crate::links::resolve(&l, "R 1 transcript", "Work/Plan.md").as_deref(), Some("Recordings/R 1 transcript.md"));
        assert_eq!(crate::links::resolve(&l, "Work/Plan", &changed[0]).as_deref(), Some("Work/Plan.md"));
        assert!(l.get(&changed[0]).unwrap().transcript && !l.get("Work/Plan.md").unwrap().transcript);
        assert!(crate::images::resolve_audio(&root, &changed[0], "../Work/attachments/R%201.mp3").is_none(), "no such file here");
        assert_eq!(l.effective_topics(l.get(&changed[0]).unwrap()), ["Recordings"]);
        assert_eq!(from_transcripts("Recordings/R (1).mp3"), "R%20%281%29.mp3", "beside its recording");
        assert_eq!(write(&mut l, "Work/Plan.md", "Work/attachments/R 1.mp3", &words).unwrap().len(), 1, "a second time adds nothing");
        assert_eq!(crate::search::search(&l, "three", 9).iter().filter(|h| h.path == changed[0]).count(), 1, "search finds it");
    }
}
