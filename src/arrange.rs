//! Working with sticky notes as a group: lining them up, hiding and showing them all, collapsing
//! one to its title strip, and finding which notes are open (for copying them all at once).
//! Opening, placing and remembering sticky windows is in stickies.rs.

use crate::library::Res;
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

use crate::stickies::{is_sticky, path_of};

fn stickies(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows().into_iter().filter(|(l, _)| is_sticky(l)).map(|(_, w)| w).collect()
}

/// Open sticky notes in reading order: top to bottom, then left to right.
#[tauri::command]
pub fn sticky_paths(app: AppHandle) -> Vec<String> {
    // A stack copies top to bottom as it shows: the notes behind, then the one in front.
    let mut ws: Vec<(i32, i32, Vec<String>)> = stickies(&app).iter()
        .filter(|w| w.is_visible().unwrap_or(true))
        .filter_map(|w| {
            let p = w.outer_position().ok()?;
            let mut notes = crate::stickies::behind(w.label());
            notes.push(path_of(w)?);
            Some((p.y, p.x, notes))
        })
        .collect();
    ws.sort();
    ws.into_iter().flat_map(|(_, _, p)| p).collect()
}

/// Lines the sticky notes up in rows from the top left of the screen most of them are on,
/// keeping each one's size and their reading order.
#[tauri::command]
pub fn arrange_stickies(app: AppHandle) -> Res<()> {
    let ws = stickies(&app);
    if ws.is_empty() { return Ok(()); }
    let monitor = ws.iter().find_map(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or("Can’t find a screen to arrange on.")?;
    let area = monitor.work_area();
    let gap = (12.0 * monitor.scale_factor()).round() as i32;
    let mut items: Vec<(i32, i32, WebviewWindow, (i32, i32))> = ws.into_iter().filter_map(|w| {
        let p = w.outer_position().ok()?;
        let s = w.outer_size().ok()?;
        let _ = w.unminimize();
        let _ = w.show();
        Some((p.y, p.x, w, (s.width as i32, s.height as i32)))
    }).collect();
    items.sort_by_key(|(y, x, _, _)| (*y, *x));
    let places = grid(area.position.x, area.position.y, area.size.width as i32, area.size.height as i32, gap,
        &items.iter().map(|(_, _, _, s)| *s).collect::<Vec<_>>());
    for ((_, _, w, _), (x, y)) in items.iter().zip(places) {
        w.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Top-left corners for windows of the given sizes, in rows inside the area. When the rows run
/// past the bottom, the next pass starts again from the top, nudged down and right.
fn grid(left: i32, top: i32, width: i32, height: i32, gap: i32, sizes: &[(i32, i32)]) -> Vec<(i32, i32)> {
    let (mut x, mut y, mut row_h, mut pass) = (left + gap, top + gap, 0, 0);
    let mut out = Vec::with_capacity(sizes.len());
    for &(w, h) in sizes {
        if x + w > left + width - gap && x > left + gap + pass * gap * 2 {
            x = left + gap + pass * gap * 2;
            y += row_h + gap;
            row_h = 0;
        }
        if y + h > top + height - gap && !out.is_empty() && y > top + gap + pass * gap * 2 {
            pass += 1;
            x = left + gap + pass * gap * 2;
            y = top + gap + pass * gap * 2;
            row_h = 0;
        }
        out.push((x, y));
        x += w + gap;
        row_h = row_h.max(h);
    }
    out
}

/// Hides or shows every sticky note at once.
/// Remembered, so sticky notes hidden at quit stay hidden at the next start.
#[tauri::command]
pub fn set_stickies_visible(app: AppHandle, visible: bool) -> Res<()> {
    for w in stickies(&app) {
        if visible { let _ = w.unminimize(); w.show().map_err(|e| e.to_string())?; }
        else { w.hide().map_err(|e| e.to_string())?; }
    }
    crate::startup::set_stickies_hidden(!visible)?;
    crate::stickies::changed(&app);
    Ok(())
}

/// Whether sticky notes are hidden (the Stickies view shows an eye for it).
#[tauri::command]
pub fn stickies_hidden() -> bool {
    crate::startup::stickies_hidden()
}

/// True when at least one sticky note is open and showing.
pub fn any_visible(app: &AppHandle) -> bool {
    stickies(app).iter().any(|w| w.is_visible().unwrap_or(false))
}

/// Rolls a sticky note up to `height` (logical pixels), keeping `open_height` to come back to,
/// or opens it to `height`, no smaller than `min` (taller for a stack's title strips).
/// `width`, when given, sets the width too (the default size).
#[tauri::command]
pub fn collapse_note(window: WebviewWindow, collapsed: bool, height: f64, min: Option<f64>, open_height: Option<f64>, width: Option<f64>) -> Res<()> {
    if !is_sticky(window.label()) { return Err("Only sticky notes can be collapsed.".into()); }
    let scale = window.scale_factor().unwrap_or(1.0);
    let inner = window.inner_size().map_err(|e| e.to_string())?;
    let width = width.unwrap_or(inner.to_logical::<f64>(scale).width);
    let e = |e: tauri::Error| e.to_string();
    if collapsed {
        let open_h = open_height.map(|h| (h * scale).round() as u32).unwrap_or(inner.height);
        window.set_min_size(Some(tauri::LogicalSize::new(240.0, height))).map_err(e)?;
        window.set_size(tauri::LogicalSize::new(width, height)).map_err(e)?;
        window.set_resizable(false).map_err(e)?;
        crate::stickies::set_collapsed(&window, Some(open_h));
    } else {
        let min = min.unwrap_or(180.0);
        crate::stickies::set_collapsed(&window, None);
        window.set_resizable(true).map_err(e)?;
        window.set_min_size(Some(tauri::LogicalSize::new(240.0, min))).map_err(e)?;
        window.set_size(tauri::LogicalSize::new(width, height.max(min))).map_err(e)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::grid;

    #[test]
    fn rows_wrap_at_the_right_edge() {
        let p = grid(0, 0, 1000, 800, 10, &[(300, 200), (300, 250), (300, 200), (300, 200)]);
        assert_eq!(p, vec![(10, 10), (320, 10), (630, 10), (10, 270)]);
    }

    #[test]
    fn a_full_screen_starts_a_new_pass_offset_from_the_first() {
        let p = grid(0, 0, 400, 500, 10, &[(300, 200), (300, 200), (300, 200)]);
        assert_eq!(p, vec![(10, 10), (10, 220), (30, 30)]);
    }

    #[test]
    fn the_area_offset_is_kept() {
        let p = grid(1920, 40, 1000, 800, 10, &[(300, 200)]);
        assert_eq!(p, vec![(1930, 50)]);
    }
}
