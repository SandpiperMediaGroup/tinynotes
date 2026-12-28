//! The speech model: whether it's here, downloading it when asked, and running the helper program
//! that uses it (`speech/`). The only place in TinyNotes that knows which model that is.
use crate::library::{self, Res};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Deserialize)]
struct Model { id: String, name: String, engine: String, base: String, files: Vec<ModelFile> }
#[derive(Deserialize, Clone)]
struct ModelFile { name: String, size: u64, sha256: String }

impl Model {
    fn dir(&self) -> PathBuf { library::data_dir().join("models").join(&self.id) }
    fn size(&self) -> u64 { self.files.iter().map(|f| f.size).sum() }
    /// Files get their final name only once their checksum matched, so the size is enough here.
    fn downloaded(&self) -> bool {
        self.files.iter().all(|f| fs::metadata(self.dir().join(&f.name)).is_ok_and(|m| m.len() == f.size))
    }
    /// The user's own copy, used where it is and never changed.
    fn located(&self) -> Option<PathBuf> {
        let dir = PathBuf::from(fs::read_to_string(located_file()).ok()?.trim_end_matches(['\r', '\n']));
        self.is_in(&dir).then_some(dir)
    }
    /// Where the files are, if they're all there.
    fn place(&self) -> Option<PathBuf> { self.located().or_else(|| self.downloaded().then(|| self.dir())) }
    /// Whether `dir` has a version of this model. Versions differ by a few percent in size; other
    /// models with the same file names (Parakeet v2) have a much shorter list of words.
    fn is_in(&self, dir: &Path) -> bool {
        self.files.iter().all(|f| fs::metadata(dir.join(&f.name)).is_ok_and(|m| m.is_file() && m.len() > f.size / 2))
    }
    /// `dir`, or a folder right inside it, that has the model.
    fn find(&self, dir: &Path) -> Option<PathBuf> {
        let inside = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
        std::iter::once(dir.to_path_buf()).chain(inside).find(|d| self.is_in(d))
    }
}

fn located_file() -> PathBuf { library::data_dir().join("speech-model") }

/// The model in use: the first in the table, until there's a choice to make.
fn model() -> Model {
    let all: Vec<Model> = serde_json::from_str(include_str!("../speech/models.json")).expect("speech/models.json");
    all.into_iter().next().expect("a speech model")
}

/// A sentence or less, as the helper prints it. Pieces that aren't final may still change.
#[derive(Clone, Debug, Deserialize)]
pub struct Piece { pub start: f64, pub end: f64, pub text: String, #[serde(rename = "final")] pub last: bool }

/// The helper beside the app. None where it's missing or can't start: Intel Macs, macOS before
/// 13.4, and builds without it.
fn helper() -> Option<PathBuf> {
    static HELPER: OnceLock<Option<PathBuf>> = OnceLock::new();
    HELPER.get_or_init(|| {
        let p = std::env::var_os("TINYNOTES_SPEECH").map(PathBuf::from).or_else(|| Some(std::env::current_exe().ok()?
            .with_file_name(if cfg!(windows) { "tinynotes-speech.exe" } else { "tinynotes-speech" })))?;
        (p.is_file() && command(&p).arg("--check").status().is_ok_and(|s| s.success())).then_some(p)
    }).clone()
}

fn command(helper: &Path) -> Command {
    let mut c = Command::new(helper);
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000 | 0x0000_4000); // no console, below normal priority
    c
}

pub fn ready() -> bool { helper().is_some() && model().place().is_some() }

/// Transcribes a recording. `progress` hears a number from 0 to 1, and stops the work with false.
pub fn transcribe(file: &Path, mut progress: impl FnMut(f64) -> bool) -> Res<Vec<Piece>> {
    let model = model();
    let place = model.place().ok_or("The speech model can’t be found.")?;
    let mut child = command(&helper().ok_or("This computer can’t make transcripts.")?)
        .arg(file).arg(&model.engine).arg(place).stdout(Stdio::piped()).spawn().map_err(|e| format!("The transcript couldn’t be started: {e}"))?;
    let mut pieces = Vec::new();
    let mut end = Err("The transcript stopped before it was done.".to_string());
    for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(e) = v["error"].as_str() { end = Err(e.to_string()); }
        else if v["done"] == true { end = Ok(()); }
        else if let Some(p) = v["progress"].as_f64() { if !progress(p) { let _ = child.kill(); end = Err("Stopped.".into()); break; } }
        else if let Ok(p) = serde_json::from_value::<Piece>(v) { if p.last { pieces.push(p); } }
    }
    let _ = child.wait();
    end.map(|()| pieces)
}

// ---- the download ----

#[derive(Default)]
struct Download { running: bool, have: u64, error: String }
static DOWNLOAD: Mutex<Download> = Mutex::new(Download { running: false, have: 0, error: String::new() });
static CANCEL: AtomicBool = AtomicBool::new(false);

fn with<R>(f: impl FnOnce(&mut Download) -> R) -> R { f(&mut DOWNLOAD.lock().unwrap_or_else(|e| e.into_inner())) }

#[tauri::command(async)]
pub fn speech_state() -> Value {
    let m = model();
    let (running, have, error) = with(|d| (d.running, d.have, d.error.clone()));
    let located = m.located().map(|d| d.file_name().map_or_else(|| d.display().to_string(), |n| n.to_string_lossy().into_owned()));
    json!({ "available": helper().is_some(), "installed": located.is_some() || m.downloaded(), "located": located, "name": m.name, "size": m.size(),
        "downloading": running, "progress": have as f64 / m.size() as f64, "error": error })
}

fn tell(app: &AppHandle) { let _ = app.emit("speech", speech_state()); }

/// Starts the download, or goes on with one that was cut off.
#[tauri::command]
pub fn download_model(app: AppHandle) {
    if with(|d| std::mem::replace(d, Download { running: true, have: 0, error: String::new() }).running) { return; }
    CANCEL.store(false, SeqCst);
    std::thread::spawn(move || {
        let m = model();
        let mut shown = u64::MAX;
        let done = fetch(&m.base, &m.files, &m.dir(), &mut |have| {
            with(|d| d.have = have);
            if have * 200 / m.size() != shown { shown = have * 200 / m.size(); tell(&app); }
            !CANCEL.load(SeqCst)
        });
        with(|d| { d.running = false; d.error = match done { Err(e) if !CANCEL.load(SeqCst) => e, _ => String::new() }; });
        tell(&app);
        crate::transcripts::wake();
    });
    // The caller's window draws its answer from the event.
}

#[tauri::command]
pub fn cancel_download(app: AppHandle) {
    CANCEL.store(true, SeqCst);
    crate::transcripts::forget_waiting(&app);
}

/// Asks for a folder that has the model already, and uses it from there. False if none was chosen.
#[tauri::command]
pub async fn locate_model(app: AppHandle, window: tauri::WebviewWindow) -> Res<bool> {
    use tauri_plugin_dialog::DialogExt;
    let m = model();
    let mut dialog = app.dialog().file().set_title(format!("Choose the folder with {}", m.name)).set_parent(&window);
    // Handy is an app many people have this model from.
    if let Some(d) = dirs::data_dir().map(|d| d.join("com.pais.handy").join("models")).filter(|d| d.is_dir()) { dialog = dialog.set_directory(d); }
    let Some(dir) = dialog.blocking_pick_folder().and_then(|p| p.into_path().ok()) else { return Ok(false) };
    let found = m.find(&dir).ok_or_else(|| {
        let names: Vec<&str> = m.files.iter().map(|f| f.name.as_str()).collect();
        format!("That folder doesn’t have {}. It needs these files: {}.", m.name, names.join(", "))
    })?;
    let helper = helper().ok_or("This computer can’t make transcripts.")?;
    let opens = command(&helper).arg("--check").arg(&m.engine).arg(&found).status().is_ok_and(|s| s.success());
    if !opens { return Err(format!("The {} files in that folder can’t be opened. They may be damaged.", m.name)); }
    library::atomic_write(&located_file(), &found.to_string_lossy())?;
    with(|d| d.error.clear());
    tell(&app);
    crate::transcripts::wake();
    Ok(true)
}

/// Deletes the downloaded model, or stops using the user's own copy, which stays.
#[tauri::command]
pub fn remove_model(app: AppHandle) -> Res<()> {
    if model().located().is_some() {
        fs::remove_file(located_file()).map_err(|e| e.to_string())?;
        tell(&app);
        return Ok(());
    }
    let dir = model().dir();
    if dir.exists() { fs::remove_dir_all(dir).map_err(|e| format!("The speech model couldn’t be removed: {e}"))?; }
    tell(&app);
    Ok(())
}

/// Downloads what's missing. `progress` hears the bytes here so far, and stops with false.
fn fetch(base: &str, files: &[ModelFile], dir: &Path, progress: &mut dyn FnMut(u64) -> bool) -> Res<()> {
    fs::create_dir_all(dir).map_err(|e| format!("Couldn’t save the speech model: {e}"))?;
    let client = reqwest::blocking::Client::builder()
        .user_agent(concat!("TinyNotes/", env!("CARGO_PKG_VERSION"))).https_only(!cfg!(test))
        .connect_timeout(Duration::from_secs(20)).timeout(None).build().map_err(|e| e.to_string())?;
    let mut before = 0;
    for f in files {
        let done = dir.join(&f.name);
        if !fs::metadata(&done).is_ok_and(|m| m.len() == f.size) {
            let part = dir.join(format!("{}.part", f.name));
            let mut tries = 0;
            loop {
                match fetch_part(&client, &format!("{base}{}", f.name), f, &part, &mut |n| progress(before + n)) {
                    Ok(()) => break,
                    Err((again, e)) if !again || tries == 4 => return Err(e),
                    Err(_) => { tries += 1; std::thread::sleep(Duration::from_secs(if cfg!(test) { 0 } else { 2 * tries })); }
                }
            }
            if sum(&part)? != f.sha256 {
                let _ = fs::remove_file(&part);
                return Err("The speech model was damaged on the way. Try again.".into());
            }
            fs::rename(&part, &done).map_err(|e| format!("Couldn’t save the speech model: {e}"))?;
        }
        before += f.size;
    }
    Ok(())
}

fn sum(file: &Path) -> Res<String> {
    let (mut hash, mut b) = (Sha256::new(), vec![0; 1 << 20]);
    let mut f = fs::File::open(file).map_err(|e| e.to_string())?;
    loop {
        let n = f.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 { return Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect()); }
        hash.update(&b[..n]);
    }
}

/// One attempt, from where the last one ended. The error says whether another may help.
fn fetch_part(client: &reqwest::blocking::Client, url: &str, f: &ModelFile, part: &Path, progress: &mut dyn FnMut(u64) -> bool) -> Result<(), (bool, String)> {
    let disk = |e: std::io::Error| (false, format!("Couldn’t save the speech model: {e}"));
    let net = |_: &dyn std::fmt::Display| (true, "The download was cut off. Try again to go on from there.".to_string());
    let mut have = fs::metadata(part).map_or(0, |m| m.len());
    if have > f.size { fs::remove_file(part).map_err(disk)?; have = 0; }
    if have == f.size { return Ok(()); }
    let mut r = client.get(url).header("Range", format!("bytes={have}-")).send().map_err(|e| net(&e))?;
    match r.status().as_u16() {
        206 => {}
        200 => have = 0, // the server sends it all again
        s if s >= 500 || s == 429 => return Err(net(&s)),
        s => return Err((false, format!("The speech model couldn’t be downloaded (error {s})."))),
    }
    let mut out = fs::OpenOptions::new().create(true).append(have > 0).write(true).truncate(have == 0).open(part).map_err(disk)?;
    let mut b = vec![0; 1 << 17];
    loop {
        let n = r.read(&mut b).map_err(|e| net(&e))?;
        if n == 0 { break; }
        out.write_all(&b[..n]).map_err(disk)?;
        have += n as u64;
        if have > f.size { drop(out); let _ = fs::remove_file(part); return Err((false, "The speech model couldn’t be downloaded: it isn’t the expected file.".into())); }
        if !progress(have) { return Err((false, "Stopped.".into())); }
    }
    out.sync_all().map_err(disk)?;
    if have == f.size { Ok(()) } else { Err(net(&"")) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// Serves `data` with ranges. The first answer breaks off halfway.
    fn serve(data: Vec<u8>) -> (String, std::sync::mpsc::Receiver<usize>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/", l.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || for (i, s) in l.incoming().enumerate() {
            let (mut s, mut b) = (s.unwrap(), [0; 4096]);
            let n = s.read(&mut b).unwrap();
            let ask = String::from_utf8_lossy(&b[..n]).to_lowercase();
            let from: usize = ask.split("range: bytes=").nth(1).and_then(|r| r.split('-').next()?.parse().ok()).unwrap_or(0);
            let _ = tx.send(from);
            let to = if i == 0 { data.len() / 2 } else { data.len() };
            let _ = write!(s, "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", data.len() - from);
            let _ = s.write_all(&data[from..to]);
        });
        (base, rx)
    }

    #[test]
    fn a_download_goes_on_where_it_broke_off_and_is_checked() {
        let dir = std::env::temp_dir().join(format!("tn-model-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let data: Vec<u8> = (0..900_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let sha256: String = Sha256::digest(&data).iter().map(|b| format!("{b:02x}")).collect();
        let file = |sha256: &str| vec![ModelFile { name: "a.onnx".into(), size: 900_000, sha256: sha256.into() }];
        let (base, asked) = serve(data.clone());
        assert!(fetch(&base, &file("00"), &dir, &mut |_| true).unwrap_err().contains("damaged"));
        assert_eq!(asked.try_iter().collect::<Vec<_>>(), [0, 450_000]);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0, "nothing damaged is kept");
        assert_eq!(fetch(&base, &file(&sha256), &dir, &mut |n| n < 300_000).unwrap_err(), "Stopped.");
        assert!(dir.join("a.onnx.part").exists() && !dir.join("a.onnx").exists());
        asked.try_iter().count();
        fetch(&base, &file(&sha256), &dir, &mut |_| true).unwrap();
        assert!(asked.recv().unwrap() >= 300_000, "went on from there");
        assert_eq!(fs::read(dir.join("a.onnx")).unwrap(), data);
        fetch("http://127.0.0.1:1/", &file(&sha256), &dir, &mut |_| true).unwrap(); // already here: no network
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_folder_with_the_model_is_found() {
        let file = |name: &str, size| ModelFile { name: name.into(), size, sha256: String::new() };
        let m = Model { id: "m".into(), name: "M".into(), engine: "e".into(), base: String::new(), files: vec![file("vocab.txt", 100), file("a.onnx", 1000)] };
        let dir = std::env::temp_dir().join(format!("tn-locate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("older")).unwrap();
        fs::write(dir.join("older/a.onnx"), [0; 1100]).unwrap();
        assert_eq!(m.find(&dir), None, "a file is missing");
        fs::write(dir.join("older/vocab.txt"), [0; 9]).unwrap();
        assert_eq!(m.find(&dir), None, "another model's words");
        fs::write(dir.join("older/vocab.txt"), [0; 98]).unwrap();
        assert_eq!(m.find(&dir), Some(dir.join("older")));
        assert_eq!(m.find(&dir.join("older")), Some(dir.join("older")));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_model_table_reads() { assert!(model().size() > 600_000_000); }
}
