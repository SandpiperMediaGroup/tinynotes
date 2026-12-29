//! Two hotkeys that work in every app: one starts a recording in the open note and stops it, the other
//! marks a screenshot or clip while one runs. Off until keys are chosen in Settings, and saved per
//! computer in `~/.tinynotes`. The second is only taken during a recording, so its keys are free for
//! other apps the rest of the time.
use crate::library::{self, Res};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const RECORD: &str = "record-hotkey";
const SNIP: &str = "snip-hotkey";
/// The snip keys as long as they're taken.
static SNIPPING: Mutex<Option<String>> = Mutex::new(None);

fn file(which: &str) -> PathBuf { library::data_dir().join(which) }

fn chosen(which: &str) -> Option<String> {
    std::fs::read_to_string(file(which)).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn save(which: &str, keys: &Option<String>) -> Res<()> {
    match keys {
        Some(k) => library::atomic_write(&file(which), k),
        None => std::fs::remove_file(file(which)).map_err(|e| e.to_string()),
    }
}

#[tauri::command]
pub fn record_hotkey() -> Option<String> { chosen(RECORD) }

#[tauri::command]
pub fn snip_hotkey() -> Option<String> { chosen(SNIP) }

fn register(app: &AppHandle, keys: &str, pressed: fn(&AppHandle)) -> Res<()> {
    app.global_shortcut().on_shortcut(keys, move |app, _, e| if e.state == ShortcutState::Pressed { pressed(app); })
        .map_err(|_| "Those keys can’t be used. Another app may have them.".to_string())
}

fn unregister(app: &AppHandle, keys: &str) { let _ = app.global_shortcut().unregister(keys); }

fn record(app: &AppHandle) {
    if crate::capture::clipping() { crate::capture::stop_clip(); }
    else if crate::recording::active() { let _ = crate::recording::control_recording("stop".into()); }
    else { let _ = app.emit_to("main", "record-hotkey", ()); }
}

/// Marks an area, and stops a clip that's running. Never the recording.
fn snip(app: &AppHandle) {
    if crate::capture::clipping() { return crate::capture::stop_clip(); }
    let app = app.clone();
    std::thread::spawn(move || { if let Err(e) = crate::capture::snip(app.clone()) { let _ = app.emit("screenshot-failed", e); } });
}

fn free(keys: &Option<String>, other: &str) -> Res<()> {
    if keys.is_some() && *keys == chosen(other) { Err("TinyNotes already uses those keys.".into()) } else { Ok(()) }
}

/// `keys` such as `Control+Alt+KeyR`; None turns it off. If they can't be had, the old ones stay.
#[tauri::command(async)]
pub fn set_record_hotkey(app: AppHandle, keys: Option<String>) -> Res<()> {
    let old = record_hotkey();
    if keys == old { return Ok(()); }
    free(&keys, SNIP)?;
    if let Some(k) = &keys { register(&app, k, record)?; }
    if let Some(o) = &old { unregister(&app, o); }
    save(RECORD, &keys)
}

#[tauri::command(async)]
pub fn set_snip_hotkey(app: AppHandle, keys: Option<String>) -> Res<()> {
    if keys == snip_hotkey() { return Ok(()); }
    free(&keys, RECORD)?;
    // Taken for a moment, to say so now if another app has them.
    if let Some(k) = &keys { register(&app, k, snip)?; unregister(&app, k); }
    save(SNIP, &keys)?;
    snip_while(&app, crate::recording::active());
    Ok(())
}

/// Takes the snip keys while something is being recorded, and gives them back after.
pub fn snip_while(app: &AppHandle, recording: bool) {
    let mut taken = SNIPPING.lock().unwrap_or_else(|e| e.into_inner());
    let wanted = snip_hotkey().filter(|_| recording);
    if *taken == wanted { return; }
    if let Some(old) = taken.take() { unregister(app, &old); }
    if let Some(k) = wanted { if register(app, &k, snip).is_ok() { *taken = Some(k); } }
}

pub fn init(app: &AppHandle) {
    if let Some(k) = record_hotkey() { let _ = register(app, &k, record); }
}
