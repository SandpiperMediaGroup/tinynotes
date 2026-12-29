//! The desktop windows and the tray icon (Windows and Linux). Holds the library in memory (so search is instant),
//! re-checks the folder every couple of seconds for changes from agents, other apps, or another
//! computer through a synced folder, and tells every window when something changed.

use crate::library::{self, Library, Organize, Res};
use crate::{launch, links, notify, search, stickies};
use std::collections::HashSet;
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::Duration;
#[cfg(not(target_os = "macos"))]
use tauri::menu::{Menu, MenuItem};
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

/// Everything is saved: the next quit goes through.
static QUIT_FLUSHED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// A quit is saving, or asking what to do. Quitting again meanwhile changes nothing.
static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// ---- saving before windows go away ----
// Quitting, closing a sticky note, stacking one onto another and switching folders all first ask
// the windows involved to save everything typed (editor, Code style text, title) and wait for
// each to answer that it did. A window that can't save, or doesn't answer, stops the step until
// the user chooses to go ahead anyway.

static FLUSH_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
/// Requests waiting for answers: request id → where each window's (label, saved) answer goes.
type Waiting = std::collections::HashMap<u64, std::sync::mpsc::Sender<(String, bool)>>;
static FLUSHES: Mutex<Option<Waiting>> = Mutex::new(None);

/// The windows that edit notes: the main window and every sticky note.
pub fn editing_windows(app: &AppHandle) -> Vec<String> {
    app.webview_windows().into_keys().filter(|l| l == "main" || stickies::is_sticky(l)).collect()
}

/// Asks these windows to save and waits for their answers. Returns the ones that couldn't save
/// or didn't answer in time. Never call it on the main thread: the answers arrive there.
pub fn flush_windows(app: &AppHandle, labels: &[String]) -> Vec<String> {
    if labels.is_empty() { return Vec::new(); }
    let id = FLUSH_SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let (tx, rx) = std::sync::mpsc::channel();
    if let Ok(mut f) = FLUSHES.lock() { f.get_or_insert_with(Default::default).insert(id, tx); }
    for label in labels { let _ = app.emit_to(label.as_str(), "flush-request", id); }
    let mut pending: HashSet<String> = labels.iter().cloned().collect();
    let mut failed = Vec::new();
    // Long enough for a slow network or cloud drive; a window that never answers counts as failed.
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    while !pending.is_empty() {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match rx.recv_timeout(left) {
            Ok((label, ok)) => { if pending.remove(&label) && !ok { failed.push(label); } }
            Err(_) => break,
        }
    }
    if let Ok(mut f) = FLUSHES.lock() { if let Some(m) = f.as_mut() { m.remove(&id); } }
    failed.extend(pending);
    failed
}

/// A window's answer to `flush-request`: whether everything it had was saved.
#[tauri::command]
fn flush_done(window: tauri::WebviewWindow, id: u64, ok: bool) {
    if let Ok(f) = FLUSHES.lock() {
        if let Some(tx) = f.as_ref().and_then(|m| m.get(&id)) { let _ = tx.send((window.label().to_string(), ok)); }
    }
}

/// Before installing an update: every window saves what was typed, and the quit that follows
/// doesn't ask again. Not on the main thread. If something can't be saved, nothing is installed.
pub fn save_before_update(app: &AppHandle) -> Res<()> {
    if crate::recording::active() { return Err("TinyNotes is recording. Stop the recording, then update.".into()); }
    let failed = flush_windows(app, &editing_windows(app));
    if !failed.is_empty() {
        return Err("Some edits couldn't be saved, so TinyNotes didn't update. Save them and try again.".into());
    }
    QUIT_FLUSHED.store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

/// The update didn't install after all: quitting asks windows to save again.
pub fn update_cancelled() {
    QUIT_FLUSHED.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// Asks before a step that would throw away edits that couldn't be saved. Not on the main thread.
pub fn confirm_unsaved(app: &AppHandle, message: &str, go: &str) -> bool {
    confirm(app, "Some edits aren't saved", message, go)
}

fn confirm(app: &AppHandle, title: &str, message: &str, go: &str) -> bool {
    use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind};
    show(app);
    app.dialog().message(message).title(title).kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(go.to_string(), "Cancel".to_string()))
        .blocking_show()
}

#[derive(Default)]
struct Shared(Mutex<Option<Library>>);

impl Shared {
    /// Runs `f` on the current library, loading it if needed (or if the chosen folder changed).
    fn with<R>(&self, f: impl FnOnce(&mut Library) -> Res<R>) -> Res<R> {
        self.with_in(None, f)
    }

    /// Like `with`, for a change to a note a window loaded from `library` (the folder it came
    /// from, as `read_note` reported it). If the notes folder has changed since, the change is
    /// refused rather than written to a note with the same path in the other folder.
    fn with_in<R>(&self, library: Option<&str>, f: impl FnOnce(&mut Library) -> Res<R>) -> Res<R> {
        let root = library::require_root()?;
        if library.is_some_and(|l| l != root.to_string_lossy()) {
            return Err("This note is from a notes folder that is no longer open, so the change wasn't made.".into());
        }
        let mut guard = self.0.lock().map_err(|_| "TinyNotes is busy. Try again.".to_string())?;
        if guard.as_ref().is_none_or(|l| l.root != root) {
            *guard = Some(Library::load(&root));
        }
        f(guard.as_mut().unwrap())
    }
}

/// Runs `f` on the library at `root`, also when another notes folder is open by now.
pub fn in_library<R>(app: &AppHandle, root: &std::path::Path, f: impl FnOnce(&mut Library) -> Res<R>) -> Res<R> {
    if library::root().is_some_and(|r| r == root) { return app.state::<Shared>().with(f); }
    if !root.is_dir() { return Err("The notes folder can’t be found.".into()); }
    f(&mut Library::load(root))
}

pub fn run(background: bool) {
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    // On Windows a new web view takes the keyboard even while its window is hidden. When nothing
    // is going to show (an agent started TinyNotes), leave it where the user is typing.
    #[cfg(windows)]
    if background || crate::startup::start_hidden() {
        for w in &mut context.config_mut().app.windows { w.focus = false; }
    }
    notify::init_process();
    let builder = tauri::Builder::default()
        // Must be first: a second launch just focuses the running app (or does nothing
        // when an agent's MCP server starts it quietly).
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if launch::quiet_requested() {
                launch::clear_quiet_request();
            } else if !args.iter().any(|a| a == "--background") {
                show(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // What's on the screen, for the window that marks an area of it. From memory: it's never a file.
        .register_uri_scheme_protocol("screen", |ctx, _| {
            let found = crate::capture::picture(ctx.webview_label());
            let status = if found.is_some() { 200 } else { 404 };
            tauri::http::Response::builder().status(status).header("Content-Type", "image/bmp").body(found.unwrap_or_default()).unwrap()
        })
        // Hovering the header's maximize button opens Windows 11's snap layouts, as with a system title bar.
        .plugin(tauri_plugin_snap_layout::init().button_id("win-max").build());
    #[cfg(not(windows))]
    let builder = builder.plugin(tauri_plugin_notification::init());
    builder
        .manage(Shared::default())
        .invoke_handler(tauri::generate_handler![
            stickies::open_sticky_notes, crate::startup::get_open_at_start, crate::startup::set_open_at_start, get_show_tray, set_show_tray,
            flush_done, library_state, pick_library, set_organize, agent_prompt, list_notes, list_topics, search, read_note,
            resolve_link, create_note, save_note, merge_text, set_title, set_note_topics, set_starred, set_color, trash_note, untrash_note, discard_note,
            create_topic, rename_topic, remove_topic, set_topic_icon, open_sticky, new_sticky, close_note, drag_note, reveal_note, reveal_library, open_note_file, note_file_path, resolve_image, save_image, resolve_audio, remove_recording, restore_recording, reveal_recording, offer_recording,
            crate::recording::start_recording, crate::recording::control_recording, crate::recording::recording_state, crate::recording::microphones, crate::recording::set_microphone,
            crate::capture::snip, crate::capture::pick_ready, crate::capture::cancel_screenshot, crate::capture::finish_screenshot, crate::capture::record_clip, crate::capture::stop_clip, resolve_clip,
            crate::hotkey::record_hotkey, crate::hotkey::set_record_hotkey, crate::hotkey::snip_hotkey, crate::hotkey::set_snip_hotkey, show_main,
            transcribe, crate::speech::speech_state, crate::speech::download_model, crate::speech::cancel_download, crate::speech::locate_model, crate::speech::remove_model,
            open_link, open_settings, close_settings, open_basics, close_basics, open_welcome, close_welcome, app_info, open_about_link, star_card_due, star_card_close, check_for_updates, crate::selfupdate::install_update, crate::otherapps::other_apps, crate::otherapps::open_other_app, crate::menu::sync_menu, crate::menu::show_app_menu, crate::menu::quit_app, crate::appicon::set_app_icon,
            crate::clipboard::copy_rich, crate::clipboard::image_data, crate::assistants::ai_access, crate::assistants::set_ai_access, crate::assistants::set_assistant,
            crate::arrange::sticky_paths, crate::arrange::arrange_stickies, crate::arrange::set_stickies_visible, crate::arrange::stickies_hidden, crate::arrange::collapse_note,
            crate::stacks::stack_state, crate::stacks::drag_start, crate::stacks::drag_to, crate::stacks::drag_end, crate::stacks::stack_front, crate::stacks::unstack
        ])
        .setup(move |app| {
            launch::clear_quiet_request();
            launch::heartbeat();
            let identity_just_registered = notify::init(app.handle());
            crate::layers::init(app.handle());
            crate::notemenu::init(app.handle());
            crate::appicon::init(app.handle());
            // Windows and Linux: a tray icon brings back the hidden main window. macOS has the
            // Dock for that, so TinyNotes adds nothing to the menu bar.
            #[cfg(not(target_os = "macos"))]
            {
                let menu = Menu::with_items(app, &[
                    &MenuItem::with_id(app, "show", "Show TinyNotes", true, None::<&str>)?,
                    &MenuItem::with_id(app, "new", "New note", true, None::<&str>)?,
                    &tauri::menu::PredefinedMenuItem::separator(app)?,
                    &MenuItem::with_id(app, "stickies-copy", "Copy all sticky notes", true, None::<&str>)?,
                    &MenuItem::with_id(app, "stickies-arrange", "Arrange sticky notes", true, None::<&str>)?,
                    &MenuItem::with_id(app, "stickies-toggle", "Hide or show sticky notes", true, None::<&str>)?,
                    &tauri::menu::PredefinedMenuItem::separator(app)?,
                    &MenuItem::with_id(app, "quit", "Quit TinyNotes", true, None::<&str>)?,
                ])?;
                let icon = app.default_window_icon().cloned();
                let mut tray = TrayIconBuilder::with_id("main")
                    .tooltip("TinyNotes")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, e| match e.id.as_ref() {
                        "show" => show(app),
                        "new" => { show(app); let _ = app.emit_to("main", "new-note", ()); }
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, e| {
                        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                            show(tray.app_handle());
                        }
                    });
                if let Some(icon) = icon { tray = tray.icon(icon); }
                let tray = tray.build(app)?;
                if !tray_wanted() { let _ = tray.set_visible(false); }
            }
            crate::menu::install(app.handle())?;
            // Windows and Linux: the header is the title bar, with its own window buttons.
            #[cfg(not(target_os = "macos"))]
            if let Some(w) = app.get_webview_window("main") { let _ = w.set_decorations(false); }
            if let Some(r) = library::root() { crate::menu::set_folder(app.handle(), &r.to_string_lossy()); }
            // Settings can start TinyNotes without the main window, for using it as sticky notes
            // only. The tray (Windows, Linux), the Dock (macOS) or opening TinyNotes again brings
            // it back. Before a notes folder is chosen, the window always shows.
            let start_hidden = crate::startup::start_hidden() && library::root().is_some();
            if !background && !start_hidden { show(app.handle()); }
            // Bring back the sticky notes that were open when TinyNotes last quit. If the notes
            // folder isn't there yet (a cloud drive still mounting), the watcher does it later.
            let restored = restore_stickies(app.handle());
            // Never start with nothing to show and no tray icon to come back from: that looks like
            // TinyNotes didn't open. macOS always has the Dock.
            if !background && start_hidden && !cfg!(target_os = "macos")
                && !tray_wanted() && !crate::arrange::any_visible(app.handle()) {
                show(app.handle());
            }
            watch(app.handle().clone(), identity_just_registered, restored);
            crate::agent_stickies::serve(app.handle().clone());
            crate::transcripts::init(app.handle());
            crate::recording::init(app.handle());
            crate::capture::init();
            crate::hotkey::init(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            let quitting = QUITTING.load(std::sync::atomic::Ordering::SeqCst) || QUIT_FLUSHED.load(std::sync::atomic::Ordering::SeqCst);
            if window.label() == "main" && matches!(event, WindowEvent::Focused(_)) { crate::capture::refresh(window.app_handle()); }
            match event {
                // Closing the main window tucks it away: the Dock (macOS) or the tray brings it back.
                WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                // Closing a sticky note (X, Cmd+W, Alt+F4) means it shouldn't come back after a
                // restart. Quitting keeps them, like Windows Sticky Notes. The note saves first;
                // if it can't, the window stays unless the user chooses to close it anyway.
                WindowEvent::CloseRequested { api, .. } if stickies::is_sticky(window.label()) && !quitting => {
                    api.prevent_close();
                    let app = window.app_handle().clone();
                    let label = window.label().to_string();
                    std::thread::spawn(move || {
                        let failed = flush_windows(&app, std::slice::from_ref(&label));
                        if !failed.is_empty() && !confirm_unsaved(&app, "This sticky note has edits that couldn't be saved. Close it anyway and lose them?", "Close anyway") { return; }
                        if let Some(w) = app.get_webview_window(&label) {
                            stickies::forget_window(&w);
                            let _ = w.destroy();
                        }
                    });
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) if stickies::is_sticky(window.label()) && !quitting => {
                    if let Some(w) = window.app_handle().get_webview_window(window.label()) { stickies::remember(&w); }
                }
                WindowEvent::Destroyed if stickies::is_sticky(window.label()) => {
                    stickies::closed(window.label());
                    stickies::changed(window.app_handle());
                }
                WindowEvent::Focused(true) => crate::layers::focused(window.app_handle(), window.label()),
                _ => {}
            }
        })
        .build(context)
        .expect("error while building TinyNotes")
        .run(|_app, event| match event {
            // Before quitting (tray, Cmd+Q), every window saves what was typed and says so. If one
            // can't, TinyNotes stays open unless the user chooses to quit anyway.
            tauri::RunEvent::ExitRequested { api, .. } if !QUIT_FLUSHED.load(std::sync::atomic::Ordering::SeqCst) => {
                api.prevent_exit();
                if QUITTING.swap(true, std::sync::atomic::Ordering::SeqCst) { return; }
                let app = _app.clone();
                std::thread::spawn(move || {
                    if crate::recording::active() {
                        if !confirm(&app, "TinyNotes is recording", "Stop the recording, save it and quit?", "Stop and quit") {
                            QUITTING.store(false, std::sync::atomic::Ordering::SeqCst);
                            return;
                        }
                        crate::recording::stop_and_wait();
                    }
                    let failed = flush_windows(&app, &editing_windows(&app));
                    if failed.is_empty() || confirm_unsaved(&app, "Some edits couldn't be saved. Quit anyway and lose them?", "Quit anyway") {
                        QUIT_FLUSHED.store(true, std::sync::atomic::Ordering::SeqCst);
                        app.exit(0);
                    } else {
                        QUITTING.store(false, std::sync::atomic::Ordering::SeqCst);
                    }
                });
            }
            // However we exit (tray, Cmd+Q, logoff), tell agents we're gone so they relaunch us.
            tauri::RunEvent::Exit => launch::stopped(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show(_app),
            _ => {}
        });
}

/// The tray icon (Windows and Linux) can be turned off in Settings. Saved per computer as a
/// marker file in `~/.tinynotes`, since the tray is built before any window could tell us.
fn tray_off_file() -> std::path::PathBuf {
    library::data_dir().join("tray-off")
}

fn tray_wanted() -> bool {
    !tray_off_file().exists()
}

#[tauri::command]
fn get_show_tray() -> bool {
    tray_wanted()
}

/// With the tray off, the window still comes back by opening TinyNotes again (the second
/// launch focuses this one).
#[tauri::command]
fn set_show_tray(app: AppHandle, on: bool) -> Res<()> {
    let file = tray_off_file();
    if on {
        if file.exists() { std::fs::remove_file(&file).map_err(|e| e.to_string())?; }
    } else {
        std::fs::write(&file, b"").map_err(|e| e.to_string())?;
    }
    if let Some(tray) = app.tray_by_id("main") { let _ = tray.set_visible(on); }
    Ok(())
}

#[tauri::command]
fn show_main(app: AppHandle) { show(&app); }

pub fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Reopens the sticky notes saved for the current library. False when the library can't be
/// read yet, so nothing was restored or forgotten and it's worth trying again.
fn restore_stickies(app: &AppHandle) -> bool {
    let Ok(titles) = app.state::<Shared>().with(|l| Ok(l.notes.iter().map(|n| (n.path.clone(), n.title.clone())).collect::<std::collections::HashMap<_, _>>())) else { return false };
    stickies::restore(app, |p| titles.get(p).cloned(), !crate::startup::stickies_hidden())
}

/// Background thread: re-scans the folder's file times and sizes (works on synced and network
/// drives where change notifications don't) and tells the windows what moved. The walk and the
/// reading of changed files happen without holding the library, so opening, searching and saving
/// notes never wait on a slow drive; only taking in the result does.
fn watch(app: AppHandle, identity_just_registered: bool, mut restored: bool) {
    std::thread::spawn(move || {
        if identity_just_registered {
            std::thread::sleep(Duration::from_secs(4)); // let Windows index the new shortcut
        }
        let mut ticks = 0u32;
        // The first look also announces agents' notes that arrived while TinyNotes was closed.
        let mut announced = false;
        loop {
            ticks += 1;
            if ticks % 3 == 0 {
                launch::heartbeat(); // ~every 4.5s; lets agents know we're running
            }
            let state = app.state::<Shared>();
            let mut fresh = Vec::new();
            let mut changes = library::Changes::default();
            if let Some(root) = library::root().filter(|r| r.is_dir()) {
                let stamps = state.0.lock().ok().and_then(|g| g.as_ref().filter(|l| l.root == root).map(|l| l.stamps()));
                match stamps {
                    Some(stamps) => {
                        let scanned = library::scan_changes(&root, &stamps);
                        if let Ok(mut guard) = state.0.lock() {
                            if let Some(l) = guard.as_mut().filter(|l| l.root == root) {
                                changes = l.apply(scanned);
                                let missed = l.take_unreported();
                                for p in missed.paths { if !changes.paths.contains(&p) { changes.paths.push(p); } }
                                changes.settings |= missed.settings;
                                changes.renamed.extend(missed.renamed);
                            }
                        }
                    }
                    None => {
                        let lib = Library::load(&root);
                        if let Ok(mut guard) = state.0.lock() {
                            if guard.as_ref().is_none_or(|l| l.root != root) {
                                changes = library::Changes { paths: lib.notes.iter().map(|n| n.path.clone()).collect(), settings: true, ..Default::default() };
                                *guard = Some(lib);
                            }
                        }
                    }
                }
                if changes.any() || !announced {
                    announced = true;
                    if let Ok(guard) = state.0.lock() { if let Some(l) = guard.as_ref() { fresh = unseen(l); } }
                }
                if !restored { restored = restore_stickies(&app); }
            }
            if !fresh.is_empty() { notify::new_notes(&app, &fresh); }
            // A note's file renamed outside TinyNotes: windows showing it follow it, as for a new title.
            for (old, new) in &changes.renamed {
                stickies::renamed(old, new);
                crate::recording::renamed(old, new);
                crate::transcripts::renamed(old, new);
                let _ = app.emit("notes-changed", json!({ "paths": [old, new], "renamed": [old, new] }));
            }
            if changes.any() { changed_notes(&app, &changes.paths, changes.settings); }
            std::thread::sleep(Duration::from_millis(1500));
        }
    });
}

/// Notes agents added that this computer hasn't announced yet. Remembered per computer (in
/// `~/.tinynotes/notified`), so with a synced folder each machine notifies once.
fn unseen(lib: &Library) -> Vec<library::Note> {
    let state = library::data_dir().join("notified");
    let folder = lib.root.to_string_lossy().into_owned();
    let saved = std::fs::read_to_string(&state).unwrap_or_default();
    let mut lines = saved.lines();
    let from_agents: Vec<&library::Note> = lib.notes.iter().filter(|n| !n.agent.is_empty()).collect();
    let seen: HashSet<String> = if lines.next() == Some(folder.as_str()) {
        lines.map(String::from).collect()
    } else {
        // A new folder: don't announce its whole history, only what just arrived.
        let recent = library::now_ms() - 120_000;
        from_agents.iter().filter(|n| n.modified < recent).map(|n| n.path.clone()).collect()
    };
    let new: Vec<library::Note> = from_agents.iter().filter(|n| !seen.contains(&n.path)).map(|n| (*n).clone()).collect();
    let all: Vec<String> = from_agents.iter().map(|n| n.path.clone()).collect();
    let out = std::iter::once(folder).chain(all).collect::<Vec<_>>().join("\n");
    if out != saved {
        let _ = std::fs::write(&state, out);
    }
    new
}

/// Tells every window that something in the library changed (topics, the folder, settings).
fn changed(app: &AppHandle) {
    let _ = app.emit("notes-changed", json!({ "paths": null }));
}

/// Tells every window which notes changed, so a sticky note showing another note can skip it,
/// and the main window can update without re-reading everything. `all` means more than these
/// notes changed (topic colors, the organize mode), so everything is read again.
pub fn changed_notes(app: &AppHandle, paths: &[String], all: bool) {
    let _ = app.emit("notes-changed", json!({ "paths": if all { Value::Null } else { json!(paths) } }));
}

// ---- library ----

#[tauri::command]
fn library_state(state: State<Shared>) -> Value {
    let Some(root) = library::root() else {
        return json!({"chosen": false});
    };
    let short: Vec<String> = root.components().rev().take(2).map(|c| c.as_os_str().to_string_lossy().trim_end_matches(['\\', '/']).to_string()).collect();
    let short = short.into_iter().rev().collect::<Vec<_>>().join(" › ");
    if !root.is_dir() {
        return json!({"chosen": true, "missing": true, "root": root, "short": short});
    }
    let (count, organize) = state.with(|l| Ok((l.notes.iter().filter(|n| !n.transcript).count(), l.organize))).unwrap_or((0, None));
    json!({
        "chosen": true, "missing": false, "root": root, "short": short, "noteCount": count,
        "organize": organize, "isVault": root.join(".obsidian").is_dir(),
    })
}

#[tauri::command]
async fn pick_library(app: AppHandle, window: tauri::WebviewWindow, state: State<'_, Shared>) -> Res<Option<Value>> {
    let mut dialog = app.dialog().file().set_title("Choose your notes folder");
    // Attach the picker to the window that asked, as a sheet. A free-floating panel can
    // open without keyboard focus on macOS, so its New Folder name can't be typed.
    let _ = window.set_focus();
    dialog = dialog.set_parent(&window);
    if let Some(r) = library::root() { dialog = dialog.set_directory(r); }
    let Some(dir) = dialog.blocking_pick_folder().and_then(|p| p.into_path().ok()) else { return Ok(None) };
    if !dir.is_dir() { return Err(format!("{} isn't a folder.", dir.display())); }
    // Everything typed in the current folder is saved there before the folder changes.
    let failed = flush_windows(&app, &editing_windows(&app));
    if !failed.is_empty() && !confirm_unsaved(&app, "Some edits couldn't be saved. Switch folders anyway and lose them?", "Switch anyway") {
        return Ok(None);
    }
    library::set_root(&dir)?;
    crate::menu::set_folder(&app, &dir.to_string_lossy());
    if let Ok(mut g) = state.0.lock() { *g = Some(Library::load(&dir)); }
    // Sticky notes belong to the old library; they come back when it's chosen again.
    for (label, window) in app.webview_windows() {
        if stickies::is_sticky(&label) { let _ = window.destroy(); }
    }
    changed(&app);
    let _ = app.emit_to("main", "library-switched", ());
    Ok(Some(library_state(state)))
}

#[tauri::command]
fn set_organize(app: AppHandle, state: State<Shared>, mode: Organize) -> Res<Value> {
    state.with(|l| { library::set_organize(&l.root, mode)?; l.refresh(); Ok(()) })?;
    changed(&app);
    Ok(library_state(state))
}

#[tauri::command]
fn agent_prompt() -> Res<String> {
    Ok(library::agent_prompt(&library::require_root()?))
}

// ---- reading ----

#[tauri::command]
fn list_notes(state: State<Shared>) -> Res<Vec<Value>> {
    state.with(|l| Ok(l.notes.iter().map(|n| json!({
        "path": n.path, "title": n.title, "preview": n.preview, "topics": l.effective_topics(n),
        "ownTopics": n.topics, "tags": n.tags, "starred": n.starred, "color": n.color, "agent": n.agent, "transcript": n.transcript, "modified": n.modified,
    })).collect()))
}

#[tauri::command]
fn list_topics(state: State<Shared>) -> Res<Vec<library::Topic>> {
    state.with(|l| Ok(l.topics()))
}

#[tauri::command]
fn search(state: State<Shared>, query: String) -> Res<Vec<search::Hit>> {
    state.with(|l| Ok(search::search(l, &query, 200)))
}

#[tauri::command]
fn read_note(state: State<Shared>, path: String) -> Res<Value> {
    state.with(|l| {
        library::check_rel(&path)?;
        let (raw, revision, editable) = l.read_for_display(&path)?;
        let n = l.get(&path).ok_or("That note is gone.")?;
        let props: Vec<(String, String)> = crate::frontmatter::split(&raw).block.map(crate::frontmatter::props).unwrap_or_default()
            .into_iter().map(|p| (p.key, p.text)).collect();
        Ok(json!({
            "path": n.path, "title": n.title, "raw": raw, "props": props, "topics": l.effective_topics(n),
            "revision": revision, "readOnly": !editable, "library": l.root.to_string_lossy(),
            "ownTopics": n.topics, "starred": n.starred, "color": n.color, "agent": n.agent, "transcript": n.transcript, "modified": n.modified,
            "backlinks": links::backlinks(l, &path),
        }))
    })
}

/// The note a link in `from` points to: a `[[wikilink]]`, or with `markdown` a Markdown link's
/// destination, relative to `from`'s folder.
#[tauri::command]
fn resolve_link(state: State<Shared>, target: String, from: String, markdown: Option<bool>) -> Res<String> {
    state.with(|l| {
        let found = if markdown == Some(true) { links::resolve_md(l, &target, &from) } else { links::resolve(l, &target, &from) };
        found.ok_or_else(|| format!("There's no note called {target} yet."))
    })
}

// ---- writing ----

#[tauri::command]
fn create_note(app: AppHandle, state: State<Shared>, title: String, topics: Vec<String>, body: Option<String>) -> Res<Value> {
    let path = state.with(|l| l.create(&title, body.as_deref().unwrap_or(""), &topics, None))?;
    changed_notes(&app, std::slice::from_ref(&path), false);
    read_note(state, path)
}

/// Saves the editor's text. `expected_revision` is the revision the window loaded (or last
/// saved); `library` is the folder it came from.
#[tauri::command]
fn save_note(app: AppHandle, state: State<Shared>, path: String, raw: String, expected_revision: Option<String>, base: Option<String>, library: Option<String>) -> Res<Value> {
    let saved = state.with_in(library.as_deref(), |l| l.save(&path, &raw, expected_revision.as_deref(), base.as_deref(), None))?;
    if saved.conflict.is_none() { changed_notes(&app, std::slice::from_ref(&path), false); }
    Ok(json!({"path": path, "modified": saved.modified, "revision": saved.revision, "notice": saved.notice, "text": saved.text, "conflict": saved.conflict}))
}

/// Puts two versions' changes together line by line (see merge.rs): the text, or null when they
/// changed the same lines. Windows use it for text that arrives while they have unsaved typing.
#[tauri::command]
fn merge_text(base: String, mine: String, theirs: String) -> Option<String> {
    crate::merge::merge3(&base, &mine, &theirs)
}

#[tauri::command]
fn set_title(app: AppHandle, state: State<Shared>, path: String, title: String, expected_title: Option<String>, library: Option<String>) -> Res<Value> {
    let old = path.clone();
    let (path, modified) = state.with_in(library.as_deref(), |l| {
        // Retitled somewhere else since this window showed it: don't put the old title back.
        if let Some(exp) = &expected_title {
            let now = l.get(&path).map(|n| n.title.clone()).ok_or("That note is gone.")?;
            if &now != exp && now != title.trim() { return Err(format!("This note was retitled “{now}” somewhere else.")); }
        }
        let p = l.set_title(&path, &title)?; let m = l.modified_of(&p); Ok((p, m))
    })?;
    stickies::renamed(&old, &path);
    crate::recording::renamed(&old, &path);
    crate::transcripts::renamed(&old, &path);
    // Other windows showing the note (a sticky note, the main window) follow it to its new path.
    let _ = app.emit("notes-changed", json!({ "paths": [&old, &path], "renamed": [&old, &path] }));
    Ok(json!({"path": path, "modified": modified}))
}

#[tauri::command]
fn set_note_topics(app: AppHandle, state: State<Shared>, path: String, topics: Vec<String>, library: Option<String>) -> Res<Value> {
    let modified = state.with_in(library.as_deref(), |l| { l.set_topics(&path, &topics, None)?; Ok(l.modified_of(&path)) })?;
    changed_notes(&app, std::slice::from_ref(&path), false);
    Ok(json!({"path": path, "modified": modified}))
}

#[tauri::command]
fn set_starred(app: AppHandle, state: State<Shared>, path: String, starred: bool, library: Option<String>) -> Res<Value> {
    let modified = state.with_in(library.as_deref(), |l| { l.set_starred(&path, starred, None)?; Ok(l.modified_of(&path)) })?;
    changed_notes(&app, std::slice::from_ref(&path), false);
    Ok(json!({"path": path, "modified": modified}))
}

#[tauri::command]
fn set_color(app: AppHandle, state: State<Shared>, path: String, color: Option<String>, library: Option<String>) -> Res<Value> {
    let modified = state.with_in(library.as_deref(), |l| { l.set_color(&path, color.as_deref())?; Ok(l.modified_of(&path)) })?;
    changed(&app);
    Ok(json!({"path": path, "modified": modified}))
}

#[tauri::command]
fn trash_note(app: AppHandle, state: State<Shared>, path: String, library: Option<String>) -> Res<String> {
    let trashed = state.with_in(library.as_deref(), |l| l.trash(&path))?;
    note_gone(&app, &path);
    Ok(trashed)
}

/// Undoes `trash_note`: `trashed` is what it returned. Returns the note's path.
#[tauri::command]
fn untrash_note(app: AppHandle, state: State<Shared>, trashed: String, path: String, library: Option<String>) -> Res<String> {
    let path = state.with_in(library.as_deref(), |l| l.untrash(&trashed, &path))?;
    changed_notes(&app, std::slice::from_ref(&path), false);
    Ok(path)
}

/// Removes a new note its window leaves with nothing in it (see `Library::discard_empty`).
#[tauri::command]
fn discard_note(app: AppHandle, state: State<Shared>, path: String, revision: String, library: Option<String>) -> Res<bool> {
    let gone = state.with_in(library.as_deref(), |l| l.discard_empty(&path, &revision))?;
    if gone { note_gone(&app, &path); }
    Ok(gone)
}

/// A note's file went away on purpose: its sticky note closes and every window hears about it.
fn note_gone(app: &AppHandle, path: &str) {
    if !crate::stacks::let_go(app, path) {
        if let Some(w) = stickies::window_for(app, path) { let _ = w.close(); }
    }
    changed_notes(app, &[path.to_string()], false);
}

#[tauri::command]
fn create_topic(app: AppHandle, state: State<Shared>, name: String) -> Res<Vec<library::Topic>> {
    let t = state.with(|l| { l.create_topic(&name)?; Ok(l.topics()) })?;
    changed(&app);
    Ok(t)
}

#[tauri::command]
fn rename_topic(app: AppHandle, state: State<Shared>, name: String, new_name: String) -> Res<Vec<library::Topic>> {
    let t = state.with(|l| { l.rename_topic(&name, &new_name)?; Ok(l.topics()) })?;
    changed(&app);
    Ok(t)
}

#[tauri::command]
fn set_topic_icon(app: AppHandle, state: State<Shared>, name: String, icon: Option<String>) -> Res<Vec<library::Topic>> {
    let t = state.with(|l| { l.set_topic_icon(&name, icon.as_deref())?; Ok(l.topics()) })?;
    changed(&app);
    Ok(t)
}

#[tauri::command]
fn remove_topic(app: AppHandle, state: State<Shared>, name: String) -> Res<Vec<library::Topic>> {
    let t = state.with(|l| { l.remove_topic(&name)?; Ok(l.topics()) })?;
    changed(&app);
    Ok(t)
}

// ---- windows ----

#[tauri::command]
async fn open_sticky(app: AppHandle, state: State<'_, Shared>, path: String) -> Res<()> {
    let title = state.with(|l| { library::check_rel(&path)?; Ok(l.get(&path).ok_or("That note is gone.")?.title.clone()) })?;
    stickies::open(&app, &path, &title, stickies::Place::Default)
}

/// The + on a sticky note: a new note, in the same topics, as a sticky note beside this one.
#[tauri::command]
async fn new_sticky(app: AppHandle, window: tauri::WebviewWindow, state: State<'_, Shared>, topics: Vec<String>) -> Res<()> {
    if !stickies::is_sticky(window.label()) { return Err("Only sticky notes can do this.".into()); }
    let (path, title) = state.with(|l| { let p = l.create("Untitled", "", &topics, None)?; let t = l.get(&p).map(|n| n.title.clone()).unwrap_or_default(); Ok((p, t)) })?;
    changed_notes(&app, std::slice::from_ref(&path), false);
    stickies::open(&app, &path, &title, stickies::Place::Beside(window))
}

#[tauri::command]
fn close_note(app: AppHandle, window: tauri::WebviewWindow) -> Res<()> {
    if !window.label().starts_with("note-") { return Err("Only sticky notes can be closed here.".into()); }
    // In a stack, X closes only the front note; the nearest note behind comes forward.
    if let Some(front) = stickies::path_of(&window) {
        if !stickies::behind(window.label()).is_empty() && crate::stacks::let_go(&app, &front) { return Ok(()); }
    }
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn drag_note(window: tauri::WebviewWindow) -> Res<()> {
    if !window.label().starts_with("note-") { return Err("Only sticky notes can be moved here.".into()); }
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn reveal_library() -> Res<()> {
    let root = library::require_root()?;
    open::that_detached(root).map_err(|e| e.to_string())
}

#[tauri::command]
fn reveal_note(path: String) -> Res<()> {
    let root = library::require_root()?;
    library::check_rel(&path)?;
    reveal(&root, &root.join(&path))
}

#[tauri::command]
fn reveal_recording(file: String) -> Res<()> {
    let root = library::require_root()?;
    let path = crate::images::resolve_audio(&root, "", &file).ok_or("The recording can’t be found.")?;
    reveal(&root, &path)
}

fn reveal(root: &std::path::Path, file: &std::path::Path) -> Res<()> {
    // Select the note itself in Finder or File Explorer; elsewhere open its folder.
    #[cfg(not(target_os = "linux"))]
    let _ = root;
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg("-R").arg(file).spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(windows)]
    {
        let mut arg = std::ffi::OsString::from("/select,");
        arg.push(file);
        std::process::Command::new("explorer").arg(arg).spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    {
        let dir = file.parent().unwrap_or(root).to_path_buf();
        open::that_detached(dir).map_err(|e| e.to_string())
    }
}

/// Where an image embed in a note points: a URL the webview can load, or None if not found.
#[tauri::command]
fn resolve_image(app: AppHandle, note: String, target: String) -> Res<Option<String>> {
    let t = target.trim();
    if t.starts_with("https://") || t.starts_with("http://") { return Ok(Some(t.to_string())); }
    let root = library::require_root()?;
    library::check_rel(&note)?;
    let Some(path) = crate::images::resolve(&root, &note, t) else { return Ok(None) };
    let _ = app.asset_protocol_scope().allow_file(&path);
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// What a playbar needs: the recording's file, its length and its shape if they're known.
/// None if the file isn't there.
#[tauri::command]
fn resolve_audio(app: AppHandle, state: State<Shared>, note: String, target: String) -> Res<Option<Value>> {
    let root = library::require_root()?;
    library::check_rel(&note)?;
    let Some(path) = crate::images::resolve_audio(&root, &note, target.trim()) else { return Ok(None) };
    let _ = app.asset_protocol_scope().allow_file(&path);
    let file = rel_path(&root, &path);
    let transcript = state.with(|l| Ok(links::resolve(l, &crate::transcripts::name_for(&file), &note).is_some()))?;
    let wave = std::fs::read(crate::recorder::waveform_file(&root, &path.file_name().unwrap_or_default().to_string_lossy())).ok();
    let wave = wave.and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or_default();
    // `recorded`: made here, so a transcript is worth offering. Any other sound just plays.
    Ok(Some(json!({ "path": path.to_string_lossy(), "file": file, "secs": wave["secs"], "peaks": wave["peaks"],
        "recorded": wave.is_object(), "hasTranscript": transcript, "transcript": crate::transcripts::state_of(&file) })))
}

/// A clip's file, and the narration that goes with it if it was made during a recording. None if the
/// file isn't there.
#[tauri::command(async)]
fn resolve_clip(app: AppHandle, note: String, target: String) -> Res<Option<Value>> {
    let root = library::require_root()?;
    library::check_rel(&note)?;
    let Some(path) = crate::images::resolve_video(&root, &note, target.trim()) else { return Ok(None) };
    let _ = app.asset_protocol_scope().allow_file(&path);
    let made = crate::recorder::narration(&root, &path.file_name().unwrap_or_default().to_string_lossy());
    let sound = made.and_then(|(name, t)| {
        let target = name.replace('%', "%25").replace('#', "%23").replace('?', "%3F");
        let audio = crate::images::resolve_audio(&root, &format!("{}/x.md", crate::transcripts::FOLDER), &target)?;
        let _ = app.asset_protocol_scope().allow_file(&audio);
        Some(json!({ "path": audio.to_string_lossy(), "t": t }))
    });
    Ok(Some(json!({ "path": path.to_string_lossy(), "narration": sound })))
}

/// What a right-click in the note offers: "record", "stop" or nothing.
#[tauri::command]
fn offer_recording(offer: String) { crate::notemenu::offer(&offer); }

/// A recording was taken out of its note: its file and transcript go to the trash, unless a note
/// still uses them. Returns what went, for `restore_recording`.
#[tauri::command]
fn remove_recording(app: AppHandle, state: State<Shared>, file: String, library: Option<String>) -> Res<Vec<library::Trashed>> {
    let gone = state.with_in(library.as_deref(), |l| l.trash_recording(&file))?;
    if !gone.is_empty() { crate::transcripts::forget(&app, &file); }
    for t in gone.iter().filter(|t| library::is_md(&t.path)) { note_gone(&app, &t.path); }
    Ok(gone)
}

#[tauri::command]
fn restore_recording(app: AppHandle, state: State<Shared>, items: Vec<library::Trashed>, library: Option<String>) -> Res<()> {
    state.with_in(library.as_deref(), |l| l.untrash_recording(&items))?;
    let notes: Vec<String> = items.into_iter().map(|t| t.path).filter(|p| library::is_md(p)).collect();
    changed_notes(&app, &notes, false);
    Ok(())
}

fn rel_path(root: &std::path::Path, path: &std::path::Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

/// Makes a recording's transcript when asked: after the first model download, or to try again.
#[tauri::command]
fn transcribe(app: AppHandle, note: String, target: String) -> Res<()> {
    let root = library::require_root()?;
    library::check_rel(&note)?;
    let path = crate::images::resolve_audio(&root, &note, target.trim()).ok_or("The recording can’t be found.")?;
    crate::transcripts::add(&app, &crate::transcripts::Job { file: rel_path(&root, &path), library: root, note })
}

/// Saves a pasted or dropped image beside the note and returns the link to insert.
#[tauri::command]
fn save_image(note: String, name: String, data: String, library: Option<String>) -> Res<String> {
    use base64::Engine;
    let root = library::require_root()?;
    if library.is_some_and(|l| l != root.to_string_lossy()) {
        return Err("This note is from a notes folder that is no longer open, so the image wasn't saved.".into());
    }
    library::check_rel(&note)?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    if bytes.len() > 50 * 1024 * 1024 { return Err("That image is over 50 MB.".into()); }
    crate::images::save(&root, &note, &name, &bytes)
}

#[tauri::command]
fn open_note_file(path: String) -> Res<()> {
    let root = library::require_root()?;
    library::check_rel(&path)?;
    open::that_detached(root.join(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn note_file_path(path: String) -> Res<String> {
    let root = library::require_root()?;
    library::check_rel(&path)?;
    Ok(root.join(&path).to_string_lossy().into_owned())
}

/// Links in notes may come from anywhere (agents, imported vaults), so only web links and deep
/// links into everyday apps are opened, never arbitrary protocol handlers or files.
const LINK_SCHEMES: &[&str] = &[
    "https", "http", "mailto", "claude", "cursor", "vscode", "vscode-insiders", "windsurf",
    "zed", "slack", "linear", "notion", "figma", "obsidian", "msteams", "discord",
];

#[tauri::command]
fn open_link(url: String) -> Res<()> {
    let scheme = url.split_once(':').map(|(s, _)| s.to_ascii_lowercase()).unwrap_or_default();
    if !LINK_SCHEMES.contains(&scheme.as_str()) || url.chars().any(char::is_control) {
        return Err(format!("Won't open {scheme}: links."));
    }
    open::that_detached(&url).map_err(|e| e.to_string())
}

/// The main window asks now and then whether to show its "Star on GitHub" card.
#[tauri::command]
fn star_card_due(window: tauri::WebviewWindow) -> Res<bool> {
    if window.label() != "main" { return Ok(false); }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?;
    crate::starcard::due(&crate::library::data_dir().join("star-card.json"), now.as_secs() as i64)
}

#[tauri::command]
fn star_card_close() -> Res<()> {
    crate::starcard::close(&crate::library::data_dir().join("star-card.json"))
}

#[tauri::command]
fn open_about_link(destination: &str) -> Res<()> {
    let url = match destination {
        "source" => "https://github.com/SandpiperMediaGroup/tinynotes",
        "credits" => "https://github.com/SandpiperMediaGroup/tinynotes/blob/main/THIRD-PARTY-NOTICES.txt",
        "releases" => crate::updates::RELEASES_URL,
        "agent-setup" => "https://github.com/SandpiperMediaGroup/tinynotes/blob/main/docs/agent-setup.md",
        "feedback" => "https://github.com/SandpiperMediaGroup/tinynotes/issues/new",
        _ => return Err("Unknown About link.".into()),
    };
    open::that_detached(url).map_err(|e| e.to_string())
}

#[tauri::command]
fn app_info(app: AppHandle) -> Res<Value> {
    let executable = std::env::current_exe().map_err(|_| "Could not locate the TinyNotes executable.".to_string())?;
    Ok(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "updates": crate::selfupdate::info(&app),
        "library": library::root(),
        "mcp": { "mcpServers": { "tinynotes": { "command": executable, "args": ["mcp"] } } }
    }))
}

#[tauri::command]
async fn check_for_updates(app: AppHandle, force: bool) -> Res<crate::updates::Status> {
    let status = tauri::async_runtime::spawn_blocking(move || crate::updates::check(force))
        .await.map_err(|_| "The update check could not finish.".to_string())??;
    let _ = app.emit("updates-changed", &status);
    Ok(status)
}

#[tauri::command]
async fn open_basics(app: AppHandle) -> Res<()> {
    if let Some(window) = app.get_webview_window("basics") {
        window.unminimize().map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let builder = tauri::WebviewWindowBuilder::new(&app, "basics", tauri::WebviewUrl::App("basics.html".into()))
        .title("TinyNotes basics").inner_size(440.0, 600.0).min_inner_size(320.0, 300.0)
        .center().disable_drag_drop_handler();
    // Windows and Linux: the page draws a slim title bar with its own close button.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

/// The first-start guide: choose a folder, then how to organize it. Its own window, like Settings.
#[tauri::command]
async fn open_welcome(app: AppHandle) -> Res<()> {
    if let Some(window) = app.get_webview_window("welcome") {
        let _ = window.emit("welcome-refresh", ());
        window.unminimize().map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let builder = tauri::WebviewWindowBuilder::new(&app, "welcome", tauri::WebviewUrl::App("welcome.html".into()))
        .title("Welcome to TinyNotes")
        .inner_size(600.0, 720.0)
        .min_inner_size(400.0, 460.0)
        .center()
        .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(16.0, 25.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn close_welcome(window: tauri::WebviewWindow) -> Res<()> {
    if window.label() != "welcome" { return Err("Only the welcome window can be closed here.".into()); }
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn close_basics(window: tauri::WebviewWindow) -> Res<()> {
    if window.label() != "basics" { return Err("Only Basics can be closed here.".into()); }
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
async fn open_settings(app: AppHandle, section: Option<String>) -> Res<()> {
    let section = section.filter(|s| s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    if let Some(window) = app.get_webview_window("settings") {
        if let Some(section) = &section { let _ = window.emit("settings-section", section.clone()); }
        window.unminimize().map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let page = match &section { Some(s) => format!("settings.html#{s}"), None => "settings.html".into() };
    let builder = tauri::WebviewWindowBuilder::new(&app, "settings", tauri::WebviewUrl::App(page.into()))
        .title("Settings — TinyNotes")
        .inner_size(780.0, 600.0)
        .min_inner_size(460.0, 400.0)
        .center()
        .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(16.0, 25.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn close_settings(window: tauri::WebviewWindow) -> Res<()> {
    if window.label() != "settings" { return Err("Only Settings can be closed here.".into()); }
    window.close().map_err(|e| e.to_string())
}
