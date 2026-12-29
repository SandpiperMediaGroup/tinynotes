//! The window's side of a recording: starts the recorder (see `recorder`), passes on Pause, Resume and
//! Stop, and tells the windows how it's going with a `recording` event ten times a second.
//!
//! A recording ends with TinyNotes. If TinyNotes or the recorder was killed, what was recorded until
//! then is finished into its note on the next start.
use crate::library::{self, Res};
use crate::recorder::{hold, Address, Plan, Stage};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

struct Active { dir: PathBuf, plan: Plan, out: Option<TcpStream>, last: Value, /** When `last` came. */ heard: Instant }

static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);
/// Held while one is starting, so that two clicks don't start two.
static STARTING: Mutex<()> = Mutex::new(());

#[derive(Deserialize)]
struct Status { state: Stage, #[serde(default)] error: String }

fn sessions() -> PathBuf { library::data_dir().join("recordings") }

fn with<R>(f: impl FnOnce(&mut Option<Active>) -> R) -> R {
    f(&mut ACTIVE.lock().unwrap_or_else(|e| e.into_inner()))
}

pub fn active() -> bool { with(|a| a.is_some()) }

/// The recording under way, and the time in it. None while it's being saved.
pub fn current() -> Option<(PathBuf, Plan, f64)> {
    with(|a| a.as_ref().filter(|a| a.last["state"] == "recording" || a.last["state"] == "paused")
        .map(|a| (a.dir.clone(), a.plan.clone(), a.last["t"].as_f64().unwrap_or(0.0))))
}

/// The time now, and whether it's going on: not in a pause, or while the microphone is gone. None
/// once it's being saved.
pub fn time() -> Option<(f64, bool)> {
    with(|a| {
        let a = a.as_ref().filter(|a| a.last["state"] == "recording" || a.last["state"] == "paused")?;
        let going = a.last["state"] == "recording" && a.last["error"].as_str().is_none_or(str::is_empty);
        // Heard ten times a second. Without news for longer, it may have stopped.
        let since = if going { a.heard.elapsed().as_secs_f64().min(0.3) } else { 0.0 };
        Some((a.last["t"].as_f64().unwrap_or(0.0) + since, going))
    })
}

/// The last status, with the note and file it belongs to.
fn described(plan: &Plan, status: &Value) -> Value {
    let mut v = if status.is_null() { json!({}) } else { status.clone() };
    v["library"] = json!(plan.library);
    v["note"] = json!(plan.note);
    v["file"] = json!(plan.file);
    v["clip"] = json!(crate::capture::clip_began().map(|t| (v["t"].as_f64().unwrap_or(t) - t).max(0.0)));
    v
}

/// For a window that just opened.
#[tauri::command]
pub fn recording_state() -> Option<Value> { with(|a| a.as_ref().map(|a| described(&a.plan, &a.last))) }

/// Starts a recording for `note` and returns once sound is coming in. The caller puts `link` in
/// the note. `name` is the file's name without its extension; the window knows the local time.
#[tauri::command(async)]
pub fn start_recording(app: AppHandle, note: String, name: String, library: Option<String>) -> Res<Value> {
    let Ok(_starting) = STARTING.try_lock() else { return Err("A recording is already starting.".into()) };
    if active() { return Err("A recording is already running.".into()); }
    let root = library::require_root()?;
    if library.is_some_and(|l| l != root.to_string_lossy()) {
        return Err("This note is from a notes folder that is no longer open, so nothing was recorded.".into());
    }
    library::check_rel(&note)?;
    #[cfg(target_os = "macos")]
    if !mac::allowed() { return Err(crate::recorder::NOT_ALLOWED.into()); }

    let (file, link) = free_name(&root, &note, &name)?;
    let dir = sessions().join(library::now_ms().to_string());
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let plan = Plan { library: root, note, file, mic: chosen_mic() };
    let begun = begin(&app, &dir, plan);
    if begun.is_err() && hold(&dir).is_some() { let _ = fs::remove_dir_all(&dir); }
    begun.map(|v| { let mut v = v; v["link"] = json!(link); v })
}

fn begin(app: &AppHandle, dir: &Path, plan: Plan) -> Res<Value> {
    write_plan(dir, &plan)?;
    let mut child = recorder(dir, false)?;
    let until = Instant::now() + Duration::from_secs(15);
    let stream = loop {
        if let Some(c) = connect(dir) { break c; }
        if child.try_wait().ok().flatten().is_some() || Instant::now() > until {
            let _ = child.kill();
            return Err("The recorder didn’t start.".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let mut lines = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?).lines();
    let first = loop {
        let line = lines.next().and_then(Result::ok).ok_or("The recorder stopped.")?;
        let v: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
        let s: Status = serde_json::from_value(v.clone()).map_err(|e| e.to_string())?;
        match s.state {
            Stage::Starting if Instant::now() < until => {}
            Stage::Starting => { let _ = child.kill(); return Err("The microphone didn’t answer.".into()); }
            Stage::Failed => return Err(s.error),
            _ => break v,
        }
    };
    std::thread::spawn(move || child.wait()); // no zombie when it ends
    let told = described(&plan, &first);
    with(|a| *a = Some(Active { dir: dir.to_path_buf(), plan, out: Some(stream), last: first, heard: Instant::now() }));
    crate::capture::refresh(app);
    let app = app.clone();
    std::thread::spawn(move || follow(&app, lines));
    Ok(told)
}

#[tauri::command]
pub fn control_recording(action: String) -> Res<()> {
    if !["pause", "resume", "stop"].contains(&action.as_str()) { return Err("Unknown action.".into()); }
    // A clip is saved first, so that it's there when the transcript is written.
    if action == "stop" && crate::capture::clipping() {
        std::thread::spawn(move || { crate::capture::finish_clip(); let _ = tell(&action); });
        return Ok(());
    }
    tell(&action)
}

fn tell(action: &str) -> Res<()> {
    with(|a| {
        let out = a.as_mut().and_then(|a| a.out.as_mut()).ok_or("Nothing is being recorded.")?;
        out.write_all(format!("{action}\n").as_bytes()).map_err(|e| e.to_string())
    })
}

/// Before quitting. Waits for the file to be made. If the recorder doesn't react, or somehow never
/// ends, it stops by itself once TinyNotes is gone, and the next start saves the recording.
pub fn stop_and_wait() {
    let _ = control_recording("stop".into());
    let start = Instant::now();
    while active() && start.elapsed() < Duration::from_secs(120) {
        if start.elapsed() > Duration::from_secs(8) && current().is_some() { return; }
        std::thread::sleep(Duration::from_millis(100));
    }
}

// ---- which microphone ----

fn mic_file() -> PathBuf { library::data_dir().join("microphone") }
/// None is the system's default one.
fn chosen_mic() -> Option<String> { fs::read_to_string(mic_file()).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) }

#[tauri::command(async)]
pub fn microphones() -> Value {
    json!({ "chosen": chosen_mic(), "all": crate::recorder::mics().into_iter().map(|(id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>() })
}

#[tauri::command]
pub fn set_microphone(id: Option<String>) -> Res<()> {
    match id.filter(|i| !i.is_empty()) {
        Some(id) => library::atomic_write(&mic_file(), &id),
        None if mic_file().exists() => fs::remove_file(mic_file()).map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// The note got a new path while recording into it.
pub fn renamed(old: &str, new: &str) {
    with(|a| if let Some(a) = a.as_mut().filter(|a| a.plan.note == old) {
        a.plan.note = new.to_string();
        let _ = write_plan(&a.dir, &a.plan);
    });
}

/// Passes on what the recorder says until it ends.
fn follow(app: &AppHandle, mut lines: impl Iterator<Item = std::io::Result<String>>) {
    loop {
        for line in lines.by_ref().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let Ok(s) = serde_json::from_value::<Status>(v.clone()) else { continue };
            let ended = matches!(s.state, Stage::Done | Stage::Failed | Stage::Kept);
            let told = with(|a| {
                let told = a.as_mut().map(|a| { (a.last, a.heard) = (v.clone(), Instant::now()); described(&a.plan, &v) });
                if ended { *a = None; }
                told
            });
            if s.state == Stage::Done { if let Some(t) = &told { transcribe(app, t); } }
            if let Some(t) = told { let _ = app.emit("recording", t); }
            if ended { crate::capture::refresh(app); return; }
        }
        // The connection broke without an ending. The recorder may still be there.
        let Some((dir, plan)) = with(|a| a.as_mut().map(|a| { a.out = None; (a.dir.clone(), a.plan.clone()) })) else { return };
        if hold(&dir).is_none() {
            if let Some(c) = connect(&dir) {
                if let Ok(r) = c.try_clone() {
                    with(|a| if let Some(a) = a.as_mut() { a.out = Some(c); });
                    // Boxed once per reconnection, which is rare.
                    let boxed: Box<dyn Iterator<Item = std::io::Result<String>>> = Box::new(BufReader::new(r).lines());
                    return follow(app, boxed);
                }
            }
            std::thread::sleep(Duration::from_millis(500));
            continue;
        }
        let _ = app.emit("recording", described(&plan, &json!({ "state": Stage::Saving, "t": 0, "level": 0, "silent": false, "error": "" })));
        rescue(app, &dir, &plan);
        with(|a| *a = None);
        crate::capture::refresh(app);
        return;
    }
}

/// Finishes a recording whose recorder is gone, and says so. Nothing is said if it can't be done
/// yet because the notes folder isn't there; the next start tries again.
fn rescue(app: &AppHandle, dir: &Path, plan: &Plan) {
    let plan = &match settle(app, dir, plan) { Ok(p) => p, Err(_) => plan.clone() };
    let done = recorder(dir, true).and_then(|mut c| c.wait().map_err(|e| e.to_string()));
    let kept = done.is_err() || dir.exists();
    let secs = fs::read(crate::recorder::waveform_file(&plan.library, &plan.file)).ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["secs"].as_f64());
    let saved = !kept && plan.library.join(&plan.file).is_file();
    let state = if saved { Stage::Done } else if kept { Stage::Kept } else { Stage::Failed };
    if kept && !plan.library.is_dir() { return; }
    let error = if kept { "Your last recording couldn’t be saved into its note yet. It’s kept on this computer, and TinyNotes will try again." } else { "" };
    if saved { transcribe(app, &described(plan, &Value::Null)); }
    let _ = app.emit("recording", described(plan, &json!({ "state": state, "t": secs.unwrap_or(0.0), "level": 0, "silent": false, "error": error, "rescued": true })));
}

/// A recording is named before it's made. If this version or this computer can't make that kind of
/// file (1.4.0 made MP3s), it gets the extension of what it will be, in its note too.
fn settle(app: &AppHandle, dir: &Path, plan: &Plan) -> Res<Plan> {
    let new = match plan.file.rsplit_once('.') {
        Some((at, old)) if old != crate::sound::extension() && plan.library.is_dir() => format!("{at}.{}", crate::sound::extension()),
        _ => return Ok(plan.clone()),
    };
    // The note first: if this is cut short, the next start does it again.
    let changed = crate::app::in_library(app, &plan.library, |l| relink(l, &plan.file, &new))?;
    crate::app::changed_notes(app, &changed, false);
    let plan = Plan { file: new, ..plan.clone() };
    write_plan(dir, &plan)?;
    Ok(plan)
}

/// Points every note that has the recording `old` at `new`, and changes nothing else in it.
fn relink(l: &mut library::Library, old: &str, new: &str) -> Res<Vec<String>> {
    l.refresh();
    let name = |f: &str| f.rsplit('/').next().unwrap_or(f).to_string();
    let (old_name, new_name) = (name(old), name(new));
    let homes: Vec<String> = l.notes.iter().filter(|n| crate::transcripts::has_recording(&n.body, old)).map(|n| n.path.clone()).collect();
    for home in &homes {
        for _ in 0..5 {
            let (raw, revision, _) = l.read_for_display(home)?;
            let text = raw.replace(&escaped(&old_name), &escaped(&new_name)).replace(&old_name, &new_name);
            if text == raw || l.save(home, &text, Some(&revision), Some(&raw), None)?.conflict.is_none() { break; }
        }
    }
    Ok(homes)
}

/// On start: finishes recordings that were cut short.
pub fn init(app: &AppHandle) {
    let found: Vec<(PathBuf, Plan)> = fs::read_dir(sessions()).into_iter().flatten().flatten()
        .filter_map(|e| Some((e.path(), Plan::read(&e.path()).ok()?))).collect();
    if found.is_empty() { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2)); // the window is there to hear about it
        for (dir, plan) in found {
            // After a quick restart its recorder may still be stopping, or saving a finished one.
            while dir.exists() && hold(&dir).is_none() { std::thread::sleep(Duration::from_millis(200)); }
            if dir.exists() { rescue(&app, &dir, &plan); }
        }
    });
}

/// A finished recording gets its transcript without asking, once there's a speech model.
fn transcribe(app: &AppHandle, told: &Value) {
    if !crate::speech::ready() { return; }
    if let Ok(job) = serde_json::from_value(told.clone()) { let _ = crate::transcripts::add(app, &job); }
}

fn write_plan(dir: &Path, plan: &Plan) -> Res<()> {
    let text = serde_json::to_string(plan).map_err(|e| e.to_string())?;
    library::atomic_write(&dir.join("session.json"), &text)
}

fn recorder(dir: &Path, finish: bool) -> Res<Child> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut c = Command::new(exe);
    c.arg("record").arg(dir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    if finish { c.arg("--finish"); }
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000 | 0x0000_0200); // no console, own group
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut c, 0);
    c.spawn().map_err(|e| format!("The recorder didn’t start: {e}"))
}

fn connect(dir: &Path) -> Option<TcpStream> {
    let a: Address = serde_json::from_slice(&fs::read(dir.join("live.json")).ok()?).ok()?;
    let mut c = TcpStream::connect_timeout(&([127, 0, 0, 1], a.port).into(), Duration::from_secs(2)).ok()?;
    c.write_all(format!("{}\n", a.token).as_bytes()).ok()?;
    Some(c)
}

fn escaped(file: &str) -> String { file.replace('%', "%25").replace(' ', "%20") }

/// A name no file and no unfinished recording has: (path in the library, link from the note).
fn free_name(root: &Path, note: &str, name: &str) -> Res<(String, String)> {
    let clean: String = name.chars().map(|c| if c.is_alphanumeric() || " -_.".contains(c) { c } else { '-' }).collect();
    let clean = clean.trim().trim_start_matches('.');
    let clean = if clean.is_empty() { "Recording" } else { clean };
    let folder = crate::transcripts::FOLDER;
    let dir = root.join(folder);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if !crate::images::really_inside(root, &dir) { return Err("The Recordings folder leads outside the notes folder, so nothing was recorded.".into()); }
    let taken: Vec<String> = fs::read_dir(sessions()).into_iter().flatten().flatten().filter_map(|e| Some(Plan::read(&e.path()).ok()?.file)).collect();
    // Without looking at the extension: two recordings of one name would share a transcript.
    let stem = |f: &str| f.rsplit_once('.').map_or(f, |x| x.0).to_lowercase();
    let taken: Vec<String> = taken.iter().map(|f| stem(f.rsplit('/').next().unwrap_or(f)))
        .chain(fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|f| crate::images::is_audio(f)).map(|f| stem(&f))).collect();
    let name = (1..).map(|n| if n == 1 { clean.to_string() } else { format!("{clean} {n}") }).find(|n| !taken.contains(&n.to_lowercase())).unwrap_or_default();
    let file = format!("{name}.{}", crate::sound::extension());
    let link = format!("{}{folder}/{}", "../".repeat(note.matches('/').count()), escaped(&file));
    Ok((format!("{folder}/{file}"), link))
}

/// The recorder is a child of TinyNotes, so macOS asks in TinyNotes' name and remembers one answer
/// for both. It must be asked here: a recorder without permission would only record silence.
#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};

    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" { static AVMediaTypeAudio: *const AnyObject; }

    /// Not on the main thread: waits for the user's answer the first time.
    pub fn allowed() -> bool {
        const NOT_ASKED: isize = 0;
        const ALLOWED: isize = 3;
        let status: isize = unsafe { msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: AVMediaTypeAudio] };
        if status != NOT_ASKED { return status == ALLOWED; }
        let (tx, rx) = std::sync::mpsc::channel();
        let answer = block2::RcBlock::new(move |ok: Bool| { let _ = tx.send(ok.as_bool()); });
        unsafe { let _: () = msg_send![class!(AVCaptureDevice), requestAccessForMediaType: AVMediaTypeAudio, completionHandler: &*answer]; }
        rx.recv().unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_clean_and_new() {
        let root = library::tests::temp_library(&[("Work/A.md", "a")]);
        let (file, link) = free_name(&root, "Work/A.md", "Recording 2026-12-28 10:42/..").unwrap();
        let kind = crate::sound::extension();
        assert_eq!(file, format!("Recordings/Recording 2026-12-28 10-42-...{kind}"));
        assert_eq!(link, format!("../Recordings/Recording%202026-12-28%2010-42-...{kind}"));
        fs::write(root.join("Recordings/R.mp3"), "x").unwrap();
        assert_eq!(free_name(&root, "Work/A.md", "R").unwrap().0, format!("Recordings/R 2.{kind}"), "never the same name twice, whatever the kind");
        assert_eq!(free_name(&root, "B.md", "New").unwrap().1, format!("Recordings/New.{kind}"));
    }

    #[test]
    fn a_recording_from_an_older_version_gets_its_new_name_in_the_note() {
        let raw = "---\ntopics: [A]\n---\nBefore R 1.mp4\r\n\n![R 1](../Recordings/R%201.mp3)\n<!-- /recording -->\n![R 2](../Recordings/R%202.mp3)\n";
        let root = library::tests::temp_library(&[("Work/A.md", raw), ("B.md", "R 1.mp3\n")]);
        let mut l = library::Library::load(&root);
        assert_eq!(relink(&mut l, "Recordings/R 1.mp3", "Recordings/R 1.m4a").unwrap(), ["Work/A.md"]);
        assert_eq!(fs::read_to_string(root.join("Work/A.md")).unwrap(), raw.replace("R%201.mp3", "R%201.m4a"));
        assert_eq!(fs::read_to_string(root.join("B.md")).unwrap(), "R 1.mp3\n", "only where the recording is");
    }
}
