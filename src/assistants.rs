//! "Let AI assistants use your notes". One switch turns AI access on or off for every app (the
//! `tinynotes mcp` server refuses tool calls while it's off), and each AI app found on this
//! computer has its own switch, which adds or removes TinyNotes in that app's MCP settings file.
//! We change only the `tinynotes` entry, keep everything else, leave a `.bak` copy, and refuse a
//! file we can't parse.

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

type Res<T> = Result<T, String>;

const OFF_MESSAGE: &str = "AI access to TinyNotes is turned off. The user can turn it on in TinyNotes Settings › Agents.";

/// Whether AI apps may use the notes at all. Off is stored as `~/.tinynotes/ai-access` = "off";
/// no file means the default, on. Anything else (a file that can't be read, or says something
/// other than "on" or "off") counts as off: a setting the user may have turned off must never
/// turn back on by accident.
pub fn access_on() -> bool {
    access_state().unwrap_or(false)
}

/// The AI access setting, or why it can't be read.
pub fn access_state() -> Res<bool> {
    let path = crate::library::data_dir().join("ai-access");
    match std::fs::read(&path) {
        Ok(bytes) => match std::str::from_utf8(&bytes).map(str::trim) {
            Ok("off") => Ok(false),
            Ok("on") => Ok(true),
            _ => Err(format!("{} doesn't say on or off.", path.display())),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(format!("Couldn't read {}: {e}", path.display())),
    }
}

/// What the MCP server says instead of running a tool while access is off.
pub fn off_message() -> String {
    match access_state() {
        Err(e) => format!("AI access to TinyNotes is off because its setting can't be read ({e}). The user can turn it on again in TinyNotes Settings › Agents."),
        _ => OFF_MESSAGE.to_string(),
    }
}

#[derive(Clone, Copy)]
enum Format {
    /// A JSON file with servers under this key; `typed` adds `"type": "stdio"` (VS Code).
    Json { key: &'static str, typed: bool },
    /// Codex's `config.toml`, with a `[mcp_servers.tinynotes]` table.
    Toml,
}

struct Target { id: &'static str, name: &'static str, after: &'static str, found: Option<PathBuf>, file: Option<PathBuf>, format: Format }

fn targets() -> Vec<Target> {
    let home = dirs::home_dir();
    let config = dirs::config_dir();
    let h = |p: &str| home.as_ref().map(|d| d.join(p));
    let c = |p: &str| config.as_ref().map(|d| d.join(p));
    let mcp = Format::Json { key: "mcpServers", typed: false };
    vec![
        Target { id: "claude", name: "Claude", after: "Quit and reopen Claude to finish.", found: c("Claude"), file: c("Claude/claude_desktop_config.json"), format: mcp },
        Target { id: "claude-code", name: "Claude Code", after: "New Claude Code sessions will have it.", found: h(".claude"), file: h(".claude.json"), format: mcp },
        Target { id: "codex", name: "Codex", after: "New Codex sessions will have it.", found: h(".codex"), file: h(".codex/config.toml"), format: Format::Toml },
        Target { id: "cursor", name: "Cursor", after: "Cursor picks it up in a moment.", found: h(".cursor"), file: h(".cursor/mcp.json"), format: mcp },
        Target { id: "vscode", name: "VS Code", after: "Start the TinyNotes server from VS Code's MCP list to finish.", found: c("Code/User"), file: c("Code/User/mcp.json"), format: Format::Json { key: "servers", typed: true } },
        Target { id: "windsurf", name: "Windsurf", after: "Refresh MCP servers in Windsurf to finish.", found: h(".codeium/windsurf"), file: h(".codeium/windsurf/mcp_config.json"), format: mcp },
        Target { id: "gemini", name: "Gemini CLI", after: "New Gemini CLI sessions will have it.", found: h(".gemini"), file: h(".gemini/settings.json"), format: mcp },
    ]
}

fn executable() -> Res<String> {
    std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).map_err(|_| "Could not locate the TinyNotes executable.".into())
}

fn read_text(path: &Path) -> Res<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Couldn't read {}: {e}", path.display())),
    }
}

fn unreadable(path: &Path) -> String {
    format!("{} isn't in a format TinyNotes can safely change. Add TinyNotes by hand with the setup below.", path.display())
}

fn read_json(path: &Path) -> Res<Option<Map<String, Value>>> {
    let Some(text) = read_text(path)? else { return Ok(None) };
    if text.trim().is_empty() { return Ok(Some(Map::new())); }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => Ok(Some(map)),
        _ => Err(unreadable(path)),
    }
}

fn read_toml(path: &Path) -> Res<Option<toml_edit::DocumentMut>> {
    let Some(text) = read_text(path)? else { return Ok(None) };
    text.parse::<toml_edit::DocumentMut>().map(Some).map_err(|_| unreadable(path))
}

/// The command TinyNotes is registered with in this file, if it is.
fn registered(path: &Path, format: Format) -> Option<String> {
    match format {
        Format::Json { key, .. } => {
            let map = read_json(path).ok()??;
            let entry = map.get(key)?.get("tinynotes")?;
            Some(entry.get("command").and_then(Value::as_str).unwrap_or("").to_string())
        }
        Format::Toml => {
            let doc = read_toml(path).ok()??;
            let entry = doc.get("mcp_servers")?.get("tinynotes")?;
            Some(entry.get("command").and_then(|c| c.as_str()).unwrap_or("").to_string())
        }
    }
}

/// "on", "outdated" (points at another copy of TinyNotes) or "off" for one settings file.
fn status_of(path: &Path, format: Format, exe: &str) -> &'static str {
    match registered(path, format) {
        Some(cmd) if cmd == exe => "on",
        Some(_) => "outdated",
        None => "off",
    }
}

fn save(path: &Path, existed: bool, text: String) -> Res<()> {
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    if existed {
        let mut backup = path.as_os_str().to_owned();
        backup.push(".bak");
        std::fs::copy(path, PathBuf::from(backup)).map_err(|e| format!("Couldn't back up {}: {e}", path.display()))?;
    }
    // These files can hold other apps' secrets: a new temporary file starts private, takes the
    // original's permissions, and only then replaces it.
    crate::library::atomic_write_with(path, text.as_bytes(), 0o600)
}

/// Adds (`Some(exe)`) or removes (`None`) TinyNotes in one settings file, keeping everything else.
fn set_file(path: &Path, format: Format, exe: Option<&str>) -> Res<()> {
    match format {
        Format::Json { key, typed } => {
            let existing = read_json(path)?;
            if existing.is_none() && exe.is_none() { return Ok(()); }
            let mut map = existing.clone().unwrap_or_default();
            let servers = map.entry(key).or_insert_with(|| json!({}));
            let Some(servers) = servers.as_object_mut() else { return Err(unreadable(path)) };
            match exe {
                Some(exe) => {
                    let mut entry = json!({ "command": exe, "args": ["mcp"] });
                    if typed { entry["type"] = json!("stdio"); }
                    servers.insert("tinynotes".into(), entry);
                }
                None => { if servers.remove("tinynotes").is_none() { return Ok(()); } }
            }
            save(path, existing.is_some(), serde_json::to_string_pretty(&Value::Object(map)).map_err(|e| e.to_string())? + "\n")
        }
        Format::Toml => {
            let existing = read_toml(path)?;
            if existing.is_none() && exe.is_none() { return Ok(()); }
            let mut doc = existing.clone().unwrap_or_default();
            if doc.get("mcp_servers").is_some_and(|s| !s.is_table_like()) { return Err(unreadable(path)); }
            match exe {
                Some(exe) => {
                    if doc.get("mcp_servers").is_none() {
                        let mut t = toml_edit::Table::new();
                        t.set_implicit(true);
                        doc["mcp_servers"] = toml_edit::Item::Table(t);
                    }
                    let mut entry = toml_edit::Table::new();
                    entry["command"] = toml_edit::value(exe);
                    let mut args = toml_edit::Array::new();
                    args.push("mcp");
                    entry["args"] = toml_edit::value(args);
                    doc["mcp_servers"]["tinynotes"] = toml_edit::Item::Table(entry);
                }
                None => {
                    let removed = doc.get_mut("mcp_servers").and_then(|s| s.as_table_like_mut()).and_then(|t| t.remove("tinynotes"));
                    if removed.is_none() { return Ok(()); }
                }
            }
            save(path, existing.is_some(), doc.to_string())
        }
    }
}

#[derive(Serialize)]
pub struct Assistant {
    id: &'static str,
    name: &'static str,
    /// The app seems to be installed (its settings folder exists).
    found: bool,
    /// "on", "outdated" (points at another copy of TinyNotes) or "off".
    status: &'static str,
    /// What to do after turning it on, in a few words.
    after: &'static str,
}

#[derive(Serialize)]
pub struct AiAccess { on: bool, error: Option<String>, apps: Vec<Assistant> }

#[tauri::command]
pub async fn ai_access() -> Res<AiAccess> {
    let exe = executable()?;
    let apps = targets().into_iter().map(|t| {
        let status = t.file.as_ref().map(|f| status_of(f, t.format, &exe)).unwrap_or("off");
        let found = t.found.as_ref().is_some_and(|d| d.exists()) || status != "off";
        Assistant { id: t.id, name: t.name, found, status, after: t.after }
    }).collect();
    let state = access_state();
    Ok(AiAccess { on: *state.as_ref().unwrap_or(&false), error: state.err(), apps })
}

// These commands run off the main thread (async), so a slow disk can't stall the windows while
// the switch waits for its answer.
#[tauri::command]
pub async fn set_ai_access(on: bool) -> Res<()> {
    write_ai_access(on)
}

fn write_ai_access(on: bool) -> Res<()> {
    let path = crate::library::data_dir().join("ai-access");
    crate::library::atomic_write(&path, if on { "on\n" } else { "off\n" })
}

#[tauri::command]
pub async fn set_assistant(id: String, on: bool) -> Res<()> {
    if crate::testcopy::ON { return Err("The test copy doesn't change your AI apps' settings.".into()); }
    let target = targets().into_iter().find(|t| t.id == id).ok_or("Unknown app.")?;
    let file = target.file.ok_or("Couldn't find your home folder.")?;
    let exe = executable()?;
    set_file(&file, target.format, on.then_some(exe.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    const MCP: Format = Format::Json { key: "mcpServers", typed: false };

    fn temp(name: &str, file: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tinynotes-assistants-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(file)
    }
    fn bak(path: &Path) -> PathBuf { PathBuf::from(format!("{}.bak", path.display())) }

    #[test]
    fn ai_access_fails_closed() {
        let dir = std::env::temp_dir().join("tinynotes-test-data");
        std::env::set_var("TINYNOTES_DATA_DIR", &dir);
        let file = crate::library::data_dir().join("ai-access");
        let _ = std::fs::remove_file(&file);
        assert!(access_on(), "on by default");
        write_ai_access(false).unwrap();
        assert!(!access_on());
        write_ai_access(true).unwrap();
        assert!(access_on());
        // Anything but a clear on or off, like a half-written file, counts as off.
        for junk in ["", "of", "\u{0}\u{0}"] {
            std::fs::write(&file, junk).unwrap();
            assert!(!access_on(), "{junk:?} should count as off");
            assert!(access_state().is_err());
        }
        std::fs::write(&file, [0xff, 0xfe]).unwrap();
        assert!(!access_on());
        // A folder where the file should be can't be read: off, not on.
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir_all(&file).unwrap();
        assert!(!access_on());
        std::fs::remove_dir(&file).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn settings_files_keep_their_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let path = temp("perms", "config.json");
        std::fs::write(&path, "{\"other\": {\"token\": \"secret\"}}").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        set_file(&path, MCP, Some("/x/tinynotes")).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(bak(&path)).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn creates_a_missing_file_and_removes_again() {
        let path = temp("missing", "config.json");
        assert_eq!(status_of(&path, MCP, "/x/tinynotes"), "off");
        set_file(&path, MCP, None).unwrap();
        assert!(!path.exists(), "turning off doesn't create a file");
        set_file(&path, MCP, Some("/x/tinynotes")).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["mcpServers"]["tinynotes"]["args"][0], "mcp");
        assert_eq!(status_of(&path, MCP, "/x/tinynotes"), "on");
        assert!(!bak(&path).exists());
        set_file(&path, MCP, None).unwrap();
        assert_eq!(status_of(&path, MCP, "/x/tinynotes"), "off");
    }

    #[test]
    fn keeps_other_settings_and_backs_up() {
        let path = temp("merge", "config.json");
        let before = r#"{"theme":"dark","mcpServers":{"other":{"command":"o"},"tinynotes":{"command":"/old"}}}"#;
        std::fs::write(&path, before).unwrap();
        assert_eq!(status_of(&path, MCP, "/new"), "outdated");
        set_file(&path, MCP, Some("/new")).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["mcpServers"]["other"]["command"], "o");
        assert_eq!(v["mcpServers"]["tinynotes"]["command"], "/new");
        assert_eq!(std::fs::read_to_string(bak(&path)).unwrap(), before);
    }

    #[test]
    fn vscode_entries_say_stdio() {
        let path = temp("vscode", "mcp.json");
        let f = Format::Json { key: "servers", typed: true };
        set_file(&path, f, Some("/x")).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["servers"]["tinynotes"]["type"], "stdio");
    }

    #[test]
    fn codex_toml_keeps_comments_and_other_servers() {
        let path = temp("codex", "config.toml");
        let before = "# my settings\nmodel = \"o3\"\n\n[mcp_servers.other]\ncommand = \"o\"\n";
        std::fs::write(&path, before).unwrap();
        set_file(&path, Format::Toml, Some("/x/tinynotes")).unwrap();
        let after = std::fs::read_to_string(&path).unwrap();
        assert!(after.starts_with("# my settings\nmodel = \"o3\"\n"));
        assert!(after.contains("[mcp_servers.other]\ncommand = \"o\""));
        assert!(after.contains("[mcp_servers.tinynotes]\ncommand = \"/x/tinynotes\"\nargs = [\"mcp\"]"), "{after}");
        assert_eq!(status_of(&path, Format::Toml, "/x/tinynotes"), "on");
        set_file(&path, Format::Toml, None).unwrap();
        assert_eq!(status_of(&path, Format::Toml, "/x/tinynotes"), "off");
        assert!(std::fs::read_to_string(&path).unwrap().contains("[mcp_servers.other]"));
    }

    #[test]
    fn refuses_a_file_it_cannot_read() {
        let path = temp("bad", "config.json");
        std::fs::write(&path, "{ not json").unwrap();
        assert!(set_file(&path, MCP, Some("/x")).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
        std::fs::write(&path, r#"{"mcpServers":[1]}"#).unwrap();
        assert!(set_file(&path, MCP, Some("/x")).is_err());
        let toml = temp("badtoml", "config.toml");
        std::fs::write(&toml, "this is = = not toml").unwrap();
        assert!(set_file(&toml, Format::Toml, Some("/x")).is_err());
    }
}
