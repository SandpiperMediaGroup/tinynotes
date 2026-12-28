//! Sticky note stacks: several notes in one sticky window. The front note is the one being
//! edited; the notes behind it show as title strips above it. Made by dragging one sticky note
//! onto another (sticky notes are moved by their own drag, here, so the drop can be seen).
//! Which notes are stacked is remembered in stickies.json with the window, never in the notes.

use crate::library::Res;
use crate::stickies::{self, is_sticky, path_of, Place};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow};

/// A drag in progress: window label → (start position, current drop target).
static DRAGS: Mutex<BTreeMap<String, ((i32, i32), Option<String>)>> = Mutex::new(BTreeMap::new());

fn sticky(window: &WebviewWindow) -> Res<()> {
    if is_sticky(window.label()) { Ok(()) } else { Err("Only sticky notes can do this.".into()) }
}

/// The front note and the notes behind it (furthest first).
#[tauri::command]
pub fn stack_state(window: WebviewWindow) -> Res<Value> {
    sticky(&window)?;
    Ok(json!({ "front": path_of(&window), "behind": stickies::behind(window.label()) }))
}

#[tauri::command]
pub fn drag_start(window: WebviewWindow) -> Res<()> {
    sticky(&window)?;
    let p = window.outer_position().map_err(|e| e.to_string())?;
    if let Ok(mut m) = DRAGS.lock() { m.insert(window.label().to_string(), ((p.x, p.y), None)); }
    Ok(())
}

/// Moves the window by (dx, dy) logical pixels from where the drag started, and outlines the
/// sticky note it would stack onto.
#[tauri::command]
pub fn drag_to(app: AppHandle, window: WebviewWindow, dx: f64, dy: f64) -> Res<()> {
    let Some((start, was)) = DRAGS.lock().ok().and_then(|m| m.get(window.label()).cloned()) else { return Ok(()) };
    let scale = window.scale_factor().unwrap_or(1.0);
    let (x, y) = (start.0 + (dx * scale).round() as i32, start.1 + (dy * scale).round() as i32);
    window.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    let target = target_for(&app, &window, x, y);
    if target != was {
        if let Ok(mut m) = DRAGS.lock() { if let Some(d) = m.get_mut(window.label()) { d.1 = target.clone(); } }
        let _ = app.emit("stack-hover", target.unwrap_or_default());
    }
    Ok(())
}

/// Ends a drag: dropped on another sticky note, the dragged notes go on top of its stack.
#[tauri::command]
pub fn drag_end(app: AppHandle, window: WebviewWindow) -> Res<bool> {
    let drag = DRAGS.lock().ok().and_then(|mut m| m.remove(window.label()));
    let _ = app.emit("stack-hover", "");
    let Some((_, Some(target))) = drag else { return Ok(false) };
    if app.get_webview_window(&target).is_none() { return Ok(false) };
    // The dragged window closes for good, so what was typed in it is saved first. If that fails,
    // the notes don't stack and the window keeps its text.
    std::thread::spawn(move || {
        if !crate::app::flush_windows(&app, &[window.label().to_string()]).is_empty() { return; }
        if let Some(onto) = app.get_webview_window(&target) { let _ = stack_onto(&app, &window, &onto); }
    });
    Ok(true)
}

/// The sticky window whose area holds the middle of the dragged window's top strip.
fn target_for(app: &AppHandle, window: &WebviewWindow, x: i32, y: i32) -> Option<String> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let w = window.outer_size().ok()?.width as i32;
    let point = (x + w / 2, y + (12.0 * scale) as i32);
    app.webview_windows().into_iter()
        .filter(|(l, o)| is_sticky(l) && l != window.label() && o.is_visible().unwrap_or(false) && !o.is_minimized().unwrap_or(false))
        .find(|(_, o)| {
            let (Ok(p), Ok(s)) = (o.outer_position(), o.outer_size()) else { return false };
            contains((p.x, p.y, s.width as i32, s.height as i32), point)
        })
        .map(|(l, _)| l)
}

fn contains((x, y, w, h): (i32, i32, i32, i32), (px, py): (i32, i32)) -> bool {
    px >= x && px < x + w && py >= y && py < y + h
}

/// The order after dropping a stack (`top`, its notes behind it) on another: the dropped notes
/// go in front, the target's notes stay behind them in their order.
pub fn merged(target_front: &str, target_behind: &[String], top: &str, top_behind: &[String]) -> (String, Vec<String>) {
    let mut behind: Vec<String> = target_behind.to_vec();
    behind.push(target_front.to_string());
    behind.extend(top_behind.iter().cloned());
    behind.retain(|p| p != top);
    // A note can only be in a stack once, wherever the copies were.
    let mut seen = std::collections::HashSet::new();
    behind.retain(|p| seen.insert(p.clone()));
    (top.to_string(), behind)
}

fn stack_onto(app: &AppHandle, dragged: &WebviewWindow, onto: &WebviewWindow) -> Res<()> {
    let (Some(top), Some(front)) = (path_of(dragged), path_of(onto)) else { return Ok(()) };
    let (front, behind) = merged(&front, &stickies::behind(onto.label()), &top, &stickies::behind(dragged.label()));
    // The dragged window goes away for good; its notes now live in the other one.
    stickies::forget(&top);
    let _ = dragged.destroy();
    stickies::set_stack(onto, &front, behind);
    let _ = app.emit("stack-changed", onto.label());
    let _ = onto.set_focus();
    Ok(())
}

/// Brings a note in the stack to the front; the others keep their order.
#[tauri::command]
pub fn stack_front(window: WebviewWindow, path: String) -> Res<()> {
    sticky(&window)?;
    let Some(front) = path_of(&window) else { return Ok(()) };
    let mut behind = stickies::behind(window.label());
    if !behind.contains(&path) { return Ok(()); }
    behind.retain(|p| *p != path);
    behind.push(front);
    stickies::set_stack(&window, &path, behind);
    Ok(())
}

/// Takes a note (in front or behind) out of the stack as its own sticky note: at a screen point
/// (logical pixels) when one is given, otherwise beside the stack. Async, because it makes a
/// window: a synchronous command runs on the main thread, where making a webview can deadlock on
/// Windows.
#[tauri::command]
pub async fn unstack(app: AppHandle, window: WebviewWindow, path: String, title: String, x: Option<f64>, y: Option<f64>) -> Res<()> {
    unstack_from(app, window, path, title, x, y, true).await
}

/// `unstack`, with `focus` false for an agent's request: the new sticky note doesn't take focus.
pub async fn unstack_from(app: AppHandle, window: WebviewWindow, path: String, title: String, x: Option<f64>, y: Option<f64>, focus: bool) -> Res<()> {
    sticky(&window)?;
    let Some(mut front) = path_of(&window) else { return Ok(()) };
    let mut behind = stickies::behind(window.label());
    if front == path {
        // The front note leaves: the nearest note behind comes forward.
        let Some(next) = behind.pop() else { return Ok(()) };
        front = next;
    } else if !behind.contains(&path) {
        return Ok(());
    }
    behind.retain(|p| *p != path);
    stickies::set_stack(&window, &front, behind);
    let _ = app.emit("stack-changed", window.label());
    let scale = window.scale_factor().unwrap_or(1.0);
    let place = match (x, y) {
        (Some(x), Some(y)) => Place::At((x * scale).round() as i32, (y * scale).round() as i32),
        // Not Beside: that opens it as a new note, with its title cleared for typing.
        _ => Place::Next(window.clone()),
    };
    if focus { stickies::open(&app, &path, &title, place) } else { stickies::open_quietly(&app, &path, &title, place) }
}

/// A note in a stack went to the trash: the stack lets it go (the nearest note comes forward if
/// it was in front). Returns false when no stack holds it with other notes.
pub fn let_go(app: &AppHandle, path: &str) -> bool {
    let Some(w) = stickies::holder(app, path) else { return false };
    let mut behind = stickies::behind(w.label());
    if behind.is_empty() { return false; }
    let front = path_of(&w).unwrap_or_default();
    let new_front = if front == path { behind.pop().unwrap_or_default() } else { front };
    behind.retain(|p| p != path);
    stickies::set_stack(&w, &new_front, behind);
    let _ = app.emit("stack-changed", w.label());
    true
}

#[cfg(test)]
mod tests {
    use super::{contains, merged};

    #[test]
    fn dropped_notes_go_in_front() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(merged("b", &[], "a", &[]), ("a".into(), s(&["b"])));
        assert_eq!(merged("b", &s(&["c"]), "a", &s(&["d"])), ("a".into(), s(&["c", "b", "d"])));
        assert_eq!(merged("b", &s(&["c", "d"]), "a", &s(&["c"])), ("a".into(), s(&["c", "d", "b"])));
    }

    #[test]
    fn hit_test() {
        assert!(contains((10, 10, 100, 50), (10, 59)));
        assert!(!contains((10, 10, 100, 50), (110, 20)));
    }
}
