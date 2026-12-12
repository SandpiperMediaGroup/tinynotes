//! Double-clicking a sticky note's bottom-right corner puts it back to its default size. On
//! Windows the corner you can grab sits in the window's invisible resize border, outside the
//! page, so the page never sees that double-click; this catches it there and tells the page.
//! Elsewhere the page's own corner handles it.

#[cfg(windows)]
pub fn watch(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::SetWindowSubclass;
    let Ok(hwnd) = window.hwnd() else { return };
    let data = Box::into_raw(Box::new((tauri::Manager::app_handle(window).clone(), window.label().to_string())));
    let ok = unsafe { SetWindowSubclass(HWND(hwnd.0), Some(corner_proc), 0x5354_4b59, data as usize) };
    if !ok.as_bool() { drop(unsafe { Box::from_raw(data) }); }
}

#[cfg(not(windows))]
pub fn watch(_window: &tauri::WebviewWindow) {}

#[cfg(windows)]
unsafe extern "system" fn corner_proc(
    hwnd: windows::Win32::Foundation::HWND, msg: u32, wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM, id: usize, data: usize,
) -> windows::Win32::Foundation::LRESULT {
    use tauri::Emitter;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{HTBOTTOMRIGHT, WM_NCDESTROY, WM_NCLBUTTONDBLCLK};
    let data_ref = data as *mut (tauri::AppHandle, String);
    if msg == WM_NCLBUTTONDBLCLK && wparam.0 == HTBOTTOMRIGHT as usize {
        let (app, label) = unsafe { &*data_ref };
        let _ = app.emit("size-reset", label.clone());
        return windows::Win32::Foundation::LRESULT(0);
    }
    if msg == WM_NCDESTROY {
        unsafe {
            let _ = RemoveWindowSubclass(hwnd, Some(corner_proc), id);
            drop(Box::from_raw(data_ref));
        }
    }
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}
