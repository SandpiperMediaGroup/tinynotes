//! "Our other apps" in About: Sandpiper's other apps, and whether each is already installed.
//!
//! Shared word for word by TinyTasks and TinyNotes. An installed app opens; any other opens its
//! website, where the download buttons are. Finding an app only looks for it in the usual places,
//! so a copy kept somewhere else shows Download, which is harmless.
use serde::Serialize;
use std::path::PathBuf;

type Res<T> = Result<T, String>;

struct App { id: &'static str, name: &'static str, binary: &'static str, site: &'static str, line: &'static str }

const APPS: &[App] = &[
    App { id: "tinytasks", name: "TinyTasks", binary: "tinytasks", site: "https://tinytasks.dev/", line: "A task list for you and your agents" },
    App { id: "tinynotes", name: "TinyNotes", binary: "tinynotes", site: "https://tinynotes.dev/", line: "Notes for you and your agents" },
    App { id: "timecal", name: "TimeCal", binary: "timecal", site: "https://trytimecal.com/", line: "Your calendar on a zoomable timeline" },
];

#[derive(Serialize)]
pub struct OtherApp { id: &'static str, name: &'static str, line: &'static str, installed: bool }

fn this_app() -> &'static str { env!("CARGO_PKG_NAME") }

/// Where an installed copy would be: the app bundle on macOS, the program on Windows.
fn installed_path(app: &App) -> Option<PathBuf> {
    let mut places: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        let bundle = format!("{}.app", app.name);
        places.push(PathBuf::from("/Applications").join(&bundle));
        if let Some(home) = std::env::var_os("HOME") { places.push(PathBuf::from(home).join("Applications").join(&bundle)); }
    } else if cfg!(windows) {
        let exe = format!("{}.exe", app.binary);
        // The installer puts a per-user copy in Local AppData, and an all-users copy in Program Files.
        for var in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(dir) = std::env::var_os(var) { places.push(PathBuf::from(dir).join(app.name).join(&exe)); }
        }
    }
    places.into_iter().find(|p| p.exists())
}

#[tauri::command]
pub fn other_apps() -> Vec<OtherApp> {
    APPS.iter().filter(|a| a.id != this_app())
        .map(|a| OtherApp { id: a.id, name: a.name, line: a.line, installed: installed_path(a).is_some() })
        .collect()
}

/// Opens the app if it's installed, otherwise its website.
#[tauri::command]
pub fn open_other_app(id: String) -> Res<()> {
    let app = APPS.iter().find(|a| a.id == id && a.id != this_app()).ok_or("Unknown app.")?;
    if let Some(path) = installed_path(app) {
        return open::that_detached(path).map_err(|e| e.to_string());
    }
    let url = format!("{}?utm_source={}&utm_medium=app&utm_campaign=other-apps", app.site, this_app());
    open::that_detached(url).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_the_other_apps_but_not_this_one() {
        let ids: Vec<_> = other_apps().iter().map(|a| a.id).collect();
        assert_eq!(ids.len(), 2);
        assert!(!ids.contains(&this_app()));
        assert!(ids.contains(&"timecal"));
    }

    #[test]
    fn refuses_unknown_apps_and_itself() {
        assert!(open_other_app("nope".into()).is_err());
        assert!(open_other_app(this_app().into()).is_err());
    }
}
