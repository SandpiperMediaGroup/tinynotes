//! Per-computer startup state: whether the main window opens at startup (Settings › General),
//! and whether sticky notes were hidden when the app quit. Together they let TinyNotes run as
//! sticky notes only. Saved as marker files in `~/.tinynotes`, since they're needed before any
//! window could tell us.

use std::path::PathBuf;

type Res<T> = Result<T, String>;

/// Present: start without the main window.
const HIDDEN: &str = "start-hidden";
/// Present: sticky notes are hidden, and come back hidden at startup.
const STICKIES_HIDDEN: &str = "stickies-hidden";

fn marker(name: &str) -> PathBuf {
    crate::library::data_dir().join(name)
}

fn set_marker(name: &str, present: bool) -> Res<()> {
    let file = marker(name);
    if present {
        std::fs::write(&file, b"").map_err(|e| e.to_string())
    } else if file.exists() {
        std::fs::remove_file(&file).map_err(|e| e.to_string())
    } else {
        Ok(())
    }
}

pub fn start_hidden() -> bool {
    marker(HIDDEN).exists()
}

pub fn stickies_hidden() -> bool {
    marker(STICKIES_HIDDEN).exists()
}

pub fn set_stickies_hidden(hidden: bool) -> Res<()> {
    set_marker(STICKIES_HIDDEN, hidden)
}

/// Settings › General › Open the main window at startup.
#[tauri::command]
pub fn get_open_at_start() -> bool {
    !start_hidden()
}

#[tauri::command]
pub fn set_open_at_start(on: bool) -> Res<()> {
    set_marker(HIDDEN, !on)
}
