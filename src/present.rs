//! Presenting Marp slide decks (notes with `marp: true`) in their own full-screen window.
//! The window (ui/present.html) renders the note with Marp and never writes to it.
//!
//! Agents ask for a presentation through the MCP server, which runs in another process: it
//! leaves a request file in the data folder, and the running app picks it up on its next look
//! at the library (about a second and a half).

use crate::library::{self, data_dir, Res};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};

pub const LABEL: &str = "present";
/// A request older than this is stale (the app wasn't running and the user didn't start it).
const FRESH_MS: i64 = 120_000;

fn request_file() -> PathBuf {
    data_dir().join("present-request.json")
}

/// Called by the MCP server: present `path` (relative to `library`) in the running app.
pub fn request(path: &str, library: &str) -> Res<()> {
    let body = json!({ "path": path, "library": library, "at": library::now_ms() });
    std::fs::write(request_file(), body.to_string()).map_err(|e| format!("Couldn't ask TinyNotes to present: {e}"))
}

/// Called by the app's watcher: a waiting request for the open library, if there is one.
pub fn take_request(root: &std::path::Path) -> Option<String> {
    let file = request_file();
    let text = std::fs::read_to_string(&file).ok()?;
    let _ = std::fs::remove_file(&file);
    let v: Value = serde_json::from_str(&text).ok()?;
    if library::now_ms() - v["at"].as_i64()? > FRESH_MS { return None; }
    if v["library"].as_str()? != root.to_string_lossy() { return None; }
    let path = v["path"].as_str()?.to_string();
    library::check_rel(&path).ok()?;
    Some(path)
}

pub fn open(app: &AppHandle, path: &str) -> Res<()> {
    library::check_rel(path)?;
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.emit("present-note", path);
        let _ = window.unminimize();
        let _ = window.show();
        return window.set_focus().map_err(|e| e.to_string());
    }
    let url = format!("present.html#{}", urlencode(path));
    let builder = tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App(url.into()))
        .title("Slides — TinyNotes")
        .inner_size(1280.0, 720.0)
        .min_inner_size(480.0, 270.0)
        .center()
        .fullscreen(true)
        .focused(true)
        .disable_drag_drop_handler();
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) { out.push(b as char); } else { out.push_str(&format!("%{b:02X}")); }
    }
    out
}

/// Presents a slide deck full screen. Async: commands that create windows deadlock on Windows otherwise.
#[tauri::command]
pub async fn open_presentation(app: AppHandle, path: String) -> Res<()> {
    open(&app, &path)
}

#[tauri::command]
pub fn close_presentation(window: tauri::WebviewWindow) -> Res<()> {
    if window.label() != LABEL { return Err("Only the slide window can be closed here.".into()); }
    window.close().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn paths_survive_the_url() {
        assert_eq!(super::urlencode("Talks/Q1 plan & ideas.md"), "Talks/Q1%20plan%20%26%20ideas.md");
    }
}
