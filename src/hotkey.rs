//! One hotkey that works in every app: it starts a recording in the open note, and stops it. Off
//! until keys are chosen in Settings, and saved per computer in `~/.tinynotes`.
use crate::library::{self, Res};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

fn file() -> PathBuf { library::data_dir().join("record-hotkey") }

#[tauri::command]
pub fn record_hotkey() -> Option<String> {
    std::fs::read_to_string(file()).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn register(app: &AppHandle, keys: &str) -> Res<()> {
    app.global_shortcut().on_shortcut(keys, |app, _, e| if e.state == ShortcutState::Pressed { pressed(app); })
        .map_err(|_| "Those keys can’t be used. Another app may have them.".to_string())
}

fn pressed(app: &AppHandle) {
    if crate::capture::clipping() { crate::capture::stop_clip(); }
    else if crate::recording::active() { let _ = crate::recording::control_recording("stop".into()); }
    else { let _ = app.emit_to("main", "record-hotkey", ()); }
}

/// `keys` such as `Control+Alt+KeyR`; None turns it off. If they can't be had, the old ones stay.
#[tauri::command(async)]
pub fn set_record_hotkey(app: AppHandle, keys: Option<String>) -> Res<()> {
    let old = record_hotkey();
    if keys == old { return Ok(()); }
    if let Some(k) = &keys { register(&app, k)?; }
    if let Some(o) = &old { let _ = app.global_shortcut().unregister(o.as_str()); }
    match &keys {
        Some(k) => library::atomic_write(&file(), k),
        None => std::fs::remove_file(file()).map_err(|e| e.to_string()),
    }
}

pub fn init(app: &AppHandle) {
    if let Some(k) = record_hotkey() { let _ = register(app, &k); }
}
