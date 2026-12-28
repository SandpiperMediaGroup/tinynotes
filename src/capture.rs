//! Over other apps while recording: a small bar with the recording's time and buttons, and the
//! picker that takes a screenshot of a screen or an area of it.
//!
//! The bar shows whenever the main window isn't in front. The picker reads every screen the moment
//! Screenshot is clicked and shows those pictures to mark an area in, so what's in the note is what
//! was there then, menus and all. Neither is ever in a picture.
use crate::library::Res;
use crate::recorder::{Plan, Shot};
use crate::screen::{self, Area, Picture};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const BAR: &str = "recorder-bar";
const WIDTH: f64 = 390.0;
const HEIGHT: f64 = 48.0;
/// From the top of the screen.
const TOP: f64 = 22.0;

// ---- the bar ----

/// One look at a time, and the last one asked for counts.
static LOOK: Mutex<()> = Mutex::new(());
static ASKED: AtomicU64 = AtomicU64::new(0);

/// A recording began or ended, or the main window came forward or went back.
pub fn refresh(app: &AppHandle) {
    let mine = ASKED.fetch_add(1, SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150)); // a click often moves the focus twice
        let _one = LOOK.lock().unwrap_or_else(|e| e.into_inner());
        if ASKED.load(SeqCst) == mine { look(&app); }
    });
}

fn look(app: &AppHandle) {
    let bar = app.get_webview_window(BAR);
    if !crate::recording::active() {
        if let Some(w) = bar { screen::close(&w); }
        return;
    }
    let in_front = app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(true));
    let wanted = !in_front && !picking();
    match bar {
        Some(w) if wanted => screen::show(&w, false),
        Some(w) => screen::hide(&w),
        None if wanted => { if let Err(e) = open(app) { eprintln!("the recording bar: {e}"); } }
        None => {}
    }
}

fn open(app: &AppHandle) -> Res<()> {
    let w = WebviewWindowBuilder::new(app, BAR, WebviewUrl::App("bar.html".into()))
        .title("TinyNotes recording").inner_size(WIDTH, HEIGHT)
        // GTK makes a fixed window at least 200 high.
        .resizable(cfg!(target_os = "linux")).maximizable(false).minimizable(false)
        .decorations(false).shadow(true).always_on_top(true).visible_on_all_workspaces(true).skip_taskbar(true)
        .focusable(false).focused(false).accept_first_mouse(true).content_protected(true).visible(false)
        .disable_drag_drop_handler().build().map_err(|e| e.to_string())?;
    if let Some(m) = monitor(app) {
        let (p, z, s) = (*m.position(), *m.size(), m.scale_factor());
        let _ = w.set_position(PhysicalPosition::new(p.x + ((z.width as f64 - WIDTH * s) / 2.0) as i32, p.y + (TOP * s) as i32));
    }
    screen::float(&w, false);
    screen::show(&w, false);
    Ok(())
}

/// The screen with the pointer: that's where someone is working.
fn monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    app.cursor_position().ok().and_then(|c| app.monitor_from_point(c.x, c.y).ok().flatten()).or_else(|| app.primary_monitor().ok().flatten())
}

// ---- the picker ----

struct Pick { dir: PathBuf, plan: Plan, t: f64, screens: HashMap<String, Picture>, front: isize }
static PICK: Mutex<Option<Pick>> = Mutex::new(None);
/// From the click until it's done or cancelled.
static PICKING: AtomicBool = AtomicBool::new(false);

fn pick<R>(f: impl FnOnce(&mut Option<Pick>) -> R) -> R { f(&mut PICK.lock().unwrap_or_else(|e| e.into_inner())) }
fn picking() -> bool { PICKING.load(SeqCst) }

/// Screenshot was clicked. Returns once the picker is on its way.
#[tauri::command(async)]
pub fn take_screenshot(app: AppHandle) -> Res<()> {
    let (dir, plan, t) = crate::recording::current().ok_or("Nothing is being recorded.")?;
    if PICKING.swap(true, SeqCst) { return Ok(()); }
    let begun = begin(&app, dir, plan, t);
    if begun.is_err() { end(&app); }
    begun
}

fn begin(app: &AppHandle, dir: PathBuf, plan: Plan, t: f64) -> Res<()> {
    screen::allowed()?;
    let front = screen::front();
    // Windows leaves the bar out of pictures by itself; elsewhere it has to be gone first.
    if let Some(bar) = app.get_webview_window(BAR) {
        screen::hide(&bar);
        if !cfg!(windows) { std::thread::sleep(Duration::from_millis(120)); }
    }
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let mut screens = HashMap::new();
    for (i, m) in monitors.iter().enumerate() { screens.insert(format!("pick-{i}"), screen::read(app, m)?); }
    if screens.is_empty() { return Err("The screen couldn’t be read.".into()); }
    pick(|p| *p = Some(Pick { dir, plan, t, screens, front }));
    for (i, m) in monitors.iter().enumerate() {
        let (p, z, s) = (*m.position(), *m.size(), m.scale_factor());
        let w = WebviewWindowBuilder::new(app, format!("pick-{i}"), WebviewUrl::App("pick.html".into()))
            .title("Screenshot").inner_size(z.width as f64 / s, z.height as f64 / s).position(p.x as f64 / s, p.y as f64 / s)
            .decorations(false).shadow(false).always_on_top(true).visible_on_all_workspaces(true).skip_taskbar(true)
            .accept_first_mouse(true).visible(false).disable_drag_drop_handler().build().map_err(|e| e.to_string())?;
        // Again in the screen's own pixels: the first may have been read at another screen's scale.
        let _ = w.set_position(p);
        let _ = w.set_size(z);
        screen::float(&w, true);
    }
    Ok(())
}

/// The picture for a picker window, for `screen://` in it. Nothing for any other window.
pub fn picture(label: &str) -> Option<Vec<u8>> { pick(|p| Some(p.as_ref()?.screens.get(label)?.bmp())) }

/// A picker has drawn its picture, so showing it changes nothing but the light.
#[tauri::command(async)]
pub fn pick_ready(window: WebviewWindow) {
    if !picking() { return; }
    let app = window.app_handle();
    let here = monitor(app).is_some_and(|m| window.outer_position().is_ok_and(|p| p == *m.position()));
    let only = pick(|p| p.as_ref().is_some_and(|p| p.screens.len() == 1));
    screen::show(&window, true);
    if here || only { return; }
    // The keyboard goes to the one with the pointer, whichever was ready first.
    let there = app.webview_windows().into_values().find(|w| w.label().starts_with("pick-") && w.is_visible().unwrap_or(false)
        && monitor(app).is_some_and(|m| w.outer_position().is_ok_and(|p| p == *m.position())));
    if let Some(w) = there { screen::show(&w, true); }
}

#[tauri::command(async)]
pub fn cancel_screenshot(app: AppHandle) { end(&app); }

/// Closes the picker, and gives back what was marked in.
fn end(app: &AppHandle) -> Option<Pick> {
    let pick = pick(Option::take);
    if let Some(p) = &pick { screen::give_back(app, p.front); }
    for (label, w) in app.webview_windows() { if label.starts_with("pick-") { screen::close(&w); } }
    PICKING.store(false, SeqCst);
    refresh(app);
    pick
}

/// Takes `area` of the window's screen, or all of it, into the note. `name` is the file's name; the
/// window knows the local time.
#[tauri::command(async)]
pub fn finish_screenshot(app: AppHandle, window: WebviewWindow, area: Option<Area>, name: String) {
    let label = window.label().to_string();
    let Some(mut pick) = end(&app) else { return };
    let Some(picture) = pick.screens.remove(&label) else { return };
    if let Err(e) = keep(&app, &pick, &picture, area, &name) { let _ = app.emit("screenshot-failed", e); }
}

fn keep(app: &AppHandle, pick: &Pick, picture: &Picture, area: Option<Area>, name: &str) -> Res<()> {
    let png = picture.png(area)?;
    // The note may have been renamed since the recording began.
    let plan = Plan::read(&pick.dir).unwrap_or_else(|_| pick.plan.clone());
    let (link, file) = crate::app::in_library(app, &plan.library, |l| {
        let link = crate::images::save(&l.root, &plan.note, &format!("{name}.png"), &png)?;
        let folder = plan.note.rsplit_once('/').map_or(String::new(), |(d, _)| format!("{d}/"));
        let file = format!("{folder}{}", crate::images::percent_decode(&link));
        Ok((link, file))
    })?;
    let before = crate::recorder::shots(&pick.dir, &plan);
    crate::recorder::add_shot(&pick.dir, &plan, &Shot { t: pick.t, file })?;
    let changed = crate::app::in_library(app, &plan.library, |l| crate::transcripts::add_shot(l, &plan.note, &plan.file, &before, &link))?;
    crate::app::changed_notes(app, &changed, false);
    Ok(())
}

