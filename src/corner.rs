//! Double-clicking a sticky note's bottom-right corner puts it back to its default size. On
//! Windows the corner you can grab sits in the window's invisible resize border, outside the
//! page, so the page never sees that double-click; this catches it there and tells the page.
//! Elsewhere the page's own corner handles it.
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

/// Whether a press with this hit-test code at this screen point is on the bottom-right corner
/// (the corner itself, or the bottom or right border close to it).
#[cfg(windows)]
fn on_corner(hwnd: windows::Win32::Foundation::HWND, hit: usize, x: i32, y: i32) -> bool {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, HTBOTTOM, HTBOTTOMRIGHT, HTRIGHT};
    if hit == HTBOTTOMRIGHT as usize { return true; }
    if hit != HTBOTTOM as usize && hit != HTRIGHT as usize { return false; }
    let mut r = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut r) }.is_err() { return false; }
    let near = 40;
    x >= r.right - near && y >= r.bottom - near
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
    let (x, y) = ((lparam.0 & 0xffff) as i16 as i32, ((lparam.0 >> 16) & 0xffff) as i16 as i32);
    let reset = |c: &Corner| { c.last.set(None); let _ = c.app.emit("size-reset", c.label.clone()); };
    match msg {
        WM_NCLBUTTONDBLCLK if on_corner(hwnd, wparam.0, x, y) => {
            reset(unsafe { &*corner });
            return LRESULT(0);
        }
        WM_NCLBUTTONDOWN if on_corner(hwnd, wparam.0, x, y) => {
            let c = unsafe { &*corner };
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
