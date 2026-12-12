//! Startup settings, per computer: start with the main window hidden, and whether the sticky
//! notes come out at startup. Together they let TinyNotes run as sticky notes only. Saved as
//! marker files in `~/.tinynotes`, since they're needed before any window could tell us.

use std::path::PathBuf;

type Res<T> = Result<T, String>;

/// Present: start without the main window.
const HIDDEN: &str = "start-hidden";
/// Present: sticky notes come back at startup but stay hidden until shown.
const STICKIES_TUCKED: &str = "start-stickies-hidden";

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

pub fn stickies_at_start() -> bool {
    !marker(STICKIES_TUCKED).exists()
}

#[derive(serde::Serialize)]
pub struct Startup {
    hidden: bool,
    stickies: bool,
}

#[tauri::command]
pub fn get_startup() -> Startup {
    Startup { hidden: start_hidden(), stickies: stickies_at_start() }
}

#[tauri::command]
pub fn set_startup(hidden: Option<bool>, stickies: Option<bool>) -> Res<()> {
    if let Some(on) = hidden { set_marker(HIDDEN, on)?; }
    if let Some(on) = stickies { set_marker(STICKIES_TUCKED, !on)?; }
    Ok(())
}
