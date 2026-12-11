//! "Let AI assistants use your notes": adds TinyNotes' MCP server to the settings file of AI
//! apps found on this computer, so a user never has to edit JSON. Each app keeps its MCP
//! servers in a JSON file with an `mcpServers` object; we add or update only `tinynotes`,
//! keep everything else, leave a `.bak` copy, and refuse a file we can't read as JSON.

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

type Res<T> = Result<T, String>;

#[derive(Serialize)]
pub struct Assistant {
    id: &'static str,
    name: &'static str,
    /// The app's folder exists, so it's probably installed.
    found: bool,
    /// "connected", "outdated" (points at another copy of TinyNotes) or "off".
    status: &'static str,
    /// What to do after connecting, in a few words.
    after: &'static str,
}

struct Target { id: &'static str, name: &'static str, after: &'static str, dir: Option<PathBuf>, file: &'static str }

fn targets() -> Vec<Target> {
    let home = dirs::home_dir();
    vec![
        Target { id: "claude", name: "Claude", after: "Quit and reopen Claude to finish.", dir: dirs::config_dir().map(|d| d.join("Claude")), file: "claude_desktop_config.json" },
        Target { id: "cursor", name: "Cursor", after: "Cursor picks it up in a moment.", dir: home.as_ref().map(|h| h.join(".cursor")), file: "mcp.json" },
        Target { id: "windsurf", name: "Windsurf", after: "Refresh MCP servers in Windsurf to finish.", dir: home.as_ref().map(|h| h.join(".codeium").join("windsurf")), file: "mcp_config.json" },
    ]
}

fn executable() -> Res<String> {
    std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).map_err(|_| "Could not locate the TinyNotes executable.".into())
}

fn read(path: &Path) -> Res<Option<Map<String, Value>>> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Couldn't read {}: {e}", path.display())),
    };
    if text.trim().is_empty() { return Ok(Some(Map::new())); }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => Ok(Some(map)),
        _ => Err(format!("{} isn't in a format TinyNotes can safely change. Add TinyNotes by hand with Copy setup.", path.display())),
    }
}

/// "connected", "outdated" or "off" for one settings file.
pub fn status_of(path: &Path, exe: &str) -> &'static str {
    let Ok(Some(map)) = read(path) else { return "off" };
    match map.get("mcpServers").and_then(|s| s.get("tinynotes")) {
        Some(entry) if entry.get("command").and_then(Value::as_str) == Some(exe) => "connected",
        Some(_) => "outdated",
        None => "off",
    }
}

/// Adds or updates the `tinynotes` server in one settings file, keeping everything else.
pub fn connect_file(path: &Path, exe: &str) -> Res<()> {
    let existing = read(path)?;
    let mut map = existing.clone().unwrap_or_default();
    let servers = map.entry("mcpServers").or_insert_with(|| json!({}));
    let Some(servers) = servers.as_object_mut() else {
        return Err(format!("{} has an mcpServers entry TinyNotes can't change. Add TinyNotes by hand with Copy setup.", path.display()));
    };
    servers.insert("tinynotes".into(), json!({ "command": exe, "args": ["mcp"] }));
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    if existing.is_some() {
        let backup = path.with_extension("json.bak");
        std::fs::copy(path, &backup).map_err(|e| format!("Couldn't back up {}: {e}", path.display()))?;
    }
    let text = serde_json::to_string_pretty(&Value::Object(map)).map_err(|e| e.to_string())? + "\n";
    let temp = path.with_extension("json.tinynotes-tmp");
    std::fs::write(&temp, text).map_err(|e| format!("Couldn't save {}: {e}", path.display()))?;
    std::fs::rename(&temp, path).map_err(|e| format!("Couldn't save {}: {e}", path.display()))
}

#[tauri::command]
pub fn list_assistants() -> Res<Vec<Assistant>> {
    let exe = executable()?;
    Ok(targets().into_iter().map(|t| {
        let found = t.dir.as_ref().is_some_and(|d| d.is_dir());
        let status = t.dir.as_ref().map(|d| status_of(&d.join(t.file), &exe)).unwrap_or("off");
        Assistant { id: t.id, name: t.name, found, status, after: t.after }
    }).collect())
}

#[tauri::command]
pub fn connect_assistant(id: String) -> Res<()> {
    let target = targets().into_iter().find(|t| t.id == id).ok_or("Unknown app.")?;
    let dir = target.dir.ok_or("Couldn't find your home folder.")?;
    connect_file(&dir.join(target.file), &executable()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tinynotes-assistants-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("config.json")
    }

    #[test]
    fn creates_a_missing_file() {
        let path = temp("missing");
        assert_eq!(status_of(&path, "/x/tinynotes"), "off");
        connect_file(&path, "/x/tinynotes").unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["mcpServers"]["tinynotes"]["args"][0], "mcp");
        assert_eq!(status_of(&path, "/x/tinynotes"), "connected");
        assert!(!path.with_extension("json.bak").exists());
    }

    #[test]
    fn keeps_other_settings_and_backs_up() {
        let path = temp("merge");
        let before = r#"{"theme":"dark","mcpServers":{"other":{"command":"o"},"tinynotes":{"command":"/old"}}}"#;
        std::fs::write(&path, before).unwrap();
        assert_eq!(status_of(&path, "/new"), "outdated");
        connect_file(&path, "/new").unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["mcpServers"]["other"]["command"], "o");
        assert_eq!(v["mcpServers"]["tinynotes"]["command"], "/new");
        assert_eq!(std::fs::read_to_string(path.with_extension("json.bak")).unwrap(), before);
    }

    #[test]
    fn refuses_a_file_it_cannot_read() {
        let path = temp("bad");
        std::fs::write(&path, "{ not json").unwrap();
        assert!(connect_file(&path, "/x").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
        std::fs::write(&path, r#"{"mcpServers":[1]}"#).unwrap();
        assert!(connect_file(&path, "/x").is_err());
    }
}
