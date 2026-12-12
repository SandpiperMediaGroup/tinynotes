//! Double-clicking any corner of a sticky note puts it back to its default size. On Windows the
//! corner you can grab sits in the window's invisible resize border, outside the page, so the
//! page never sees that double-click; this catches it there and tells the page. Elsewhere the
//! page's own corners handle it.
//!
//! Pressing a resize border starts Windows' sizing loop, which can swallow the double-click
//! message, so two presses on the corner in quick succession count as one too.

#[cfg(windows)]
struct Corner {
    app: tauri::AppHandle,
    label: String,
    /// When and where the corner was last pressed (message time in ms, screen point).
    last: std::cell::Cell<Option<(u32, i32, i32)>>,
}

#[cfg(windows)]
pub fn watch(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::SetWindowSubclass;
    let Ok(hwnd) = window.hwnd() else { return };
    let data = Box::into_raw(Box::new(Corner {
        app: tauri::Manager::app_handle(window).clone(),
        label: window.label().to_string(),
        last: std::cell::Cell::new(None),
    }));
    let ok = unsafe { SetWindowSubclass(HWND(hwnd.0), Some(corner_proc), 0x5354_4b59, data as usize) };
    if !ok.as_bool() { drop(unsafe { Box::from_raw(data) }); }
}

#[cfg(not(windows))]
pub fn watch(_window: &tauri::WebviewWindow) {}

/// Whether the pointer is on one of the window's corners: a press there is on a resize border
/// (the top border comes through as plain "top", even at its ends, so the point decides).
#[cfg(windows)]
fn on_corner(hwnd: windows::Win32::Foundation::HWND, hit: usize) -> Option<(i32, i32)> {
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::UI::WindowsAndMessaging::*;
    let border = [HTTOP, HTBOTTOM, HTLEFT, HTRIGHT, HTTOPLEFT, HTTOPRIGHT, HTBOTTOMLEFT, HTBOTTOMRIGHT];
    if !border.iter().any(|h| *h as usize == hit) { return None; }
    let (mut p, mut r) = (POINT::default(), RECT::default());
    unsafe { GetCursorPos(&mut p).ok()?; GetWindowRect(hwnd, &mut r).ok()?; }
    let near = 40;
    let x_end = p.x <= r.left + near || p.x >= r.right - near;
    let y_end = p.y <= r.top + near || p.y >= r.bottom - near;
    (x_end && y_end).then_some((p.x, p.y))
}

#[cfg(windows)]
unsafe extern "system" fn corner_proc(
    hwnd: windows::Win32::Foundation::HWND, msg: u32, wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM, id: usize, data: usize,
) -> windows::Win32::Foundation::LRESULT {
    use tauri::Emitter;
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::UI::Input::KeyboardAndMouse::GetDoubleClickTime;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{GetMessageTime, WM_NCDESTROY, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN};
    let corner = data as *mut Corner;
    let reset = |c: &Corner| { c.last.set(None); let _ = c.app.emit("size-reset", c.label.clone()); };
    match msg {
        WM_NCLBUTTONDBLCLK if on_corner(hwnd, wparam.0).is_some() => {
            reset(unsafe { &*corner });
            return LRESULT(0);
        }
        WM_NCLBUTTONDOWN if on_corner(hwnd, wparam.0).is_some() => {
            let c = unsafe { &*corner };
            let Some((x, y)) = on_corner(hwnd, wparam.0) else { return unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) } };
            let now = unsafe { GetMessageTime() } as u32;
            if let Some((t, px, py)) = c.last.get() {
                if now.wrapping_sub(t) <= unsafe { GetDoubleClickTime() } && (x - px).abs() <= 8 && (y - py).abs() <= 8 {
                    reset(c);
                    return LRESULT(0);
                }
            }
            c.last.set(Some((now, x, y)));
        }
        WM_NCDESTROY => unsafe {
            let _ = RemoveWindowSubclass(hwnd, Some(corner_proc), id);
            drop(Box::from_raw(corner));
        },
        _ => {}
    }
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}
