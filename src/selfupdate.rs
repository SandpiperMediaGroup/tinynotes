//! Downloading and installing a new version from inside the app, with Tauri's updater.
//!
//! Shared word for word by TinyTasks and TinyNotes: both apps read `latest.json` from their own
//! newest GitHub release and accept only updates signed with Sandpiper's one update key, whose
//! public half is `plugins.updater.pubkey` in tauri.conf.json (docs/RELEASING.md has the setup).
//! The app supplies `crate::app::save_before_update`, which saves everything open and stops the
//! normal quit from asking again.
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

type Res<T> = Result<T, String>;

/// Whether this copy can install updates itself. Without a public key in the build, or on a
/// platform we don't ship updates for, the app offers the download page instead.
pub fn can_install(app: &AppHandle) -> bool {
    let key = app.config().plugins.0.get("updater").and_then(|u| u.get("pubkey")).and_then(|k| k.as_str()).unwrap_or("");
    !key.trim().is_empty() && cfg!(any(target_os = "macos", target_os = "windows"))
}

#[derive(Clone, Serialize)]
struct Progress { stage: &'static str, percent: Option<u8> }

fn progress(app: &AppHandle, stage: &'static str, percent: Option<u8>) {
    let _ = app.emit("update-progress", Progress { stage, percent });
}

/// Downloads the newest version, saves everything open, installs it and restarts. On Windows the
/// installer takes over and opens the new version itself when it's done.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Res<()> {
    if crate::testcopy::ON || !can_install(&app) { return Err("This copy can't update itself. Use the download page instead.".into()); }
    let name = app.package_info().name.clone();
    let updater = app.updater().map_err(|_| "The updater isn't available.".to_string())?;
    let update = updater.check().await.map_err(|_| "Couldn't check for the new version. Please try again.".to_string())?
        .ok_or_else(|| format!("{name} is up to date."))?;

    progress(&app, "downloading", Some(0));
    let mut received: u64 = 0;
    let mut shown: Option<u8> = None;
    let bytes = update.download(
        |chunk, total| {
            received += chunk as u64;
            let percent = total.filter(|t| *t > 0).map(|t| (received.saturating_mul(100) / t).min(100) as u8);
            if percent != shown { shown = percent; progress(&app, "downloading", percent); }
        },
        || {},
    ).await.map_err(|_| "The download didn't finish. Please try again.".to_string())?;

    // Saving waits for answers from the windows, so it runs off the async worker.
    progress(&app, "saving", None);
    let saver = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::app::save_before_update(&saver))
        .await.map_err(|_| "Couldn't save before updating.".to_string())??;

    progress(&app, "installing", None);
    if let Err(err) = update.install(bytes) {
        crate::app::update_cancelled();
        return Err(format!("Couldn't install the update ({err}). You can download it instead."));
    }
    // Reached on macOS. Restarting from this worker thread goes through the normal exit, which
    // no longer asks to save because save_before_update already did.
    app.restart();
}

/// For the About page: whether Download installs in place or opens the download page.
pub fn info(app: &AppHandle) -> serde_json::Value {
    serde_json::json!({ "can_install": can_install(app), "app": app.package_info().name })
}
