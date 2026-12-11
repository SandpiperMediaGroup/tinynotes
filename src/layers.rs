//! Keeps sticky notes apart from the main window when the app comes to the front.
//!
//! On macOS, activating an app (clicking its window, the Dock icon or Cmd+Tab) raises every one of
//! its windows, so opening the main window used to pull every sticky note over other apps too.
//! Just before TinyNotes becomes active we note which other app's window sat right above each
//! sticky note. If the main window is the one that came forward, each sticky note goes back under
//! that window. Clicking a sticky note brings only that note's window forward, as before.
//! Windows and Linux already raise only the window that was clicked, so this is macOS only.
//! It also rounds the corners of sticky note windows on macOS.

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::ffi::{c_void, CString};
    use std::ptr::NonNull;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use tauri::{AppHandle, Manager};

    use crate::stickies::is_sticky;

    /// Sticky windows from front to back, each with the other app's window just above it.
    static BELOW: Mutex<Vec<(String, isize)>> = Mutex::new(Vec::new());
    /// Set while the app is becoming active and no window has taken focus yet.
    static ACTIVATING: AtomicBool = AtomicBool::new(false);

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
    }
    const ON_SCREEN_ONLY: u32 = 1 << 0;
    const EXCLUDE_DESKTOP: u32 = 1 << 4;
    const NS_WINDOW_BELOW: isize = -1;
    /// macOS window corner radius, in points.
    const RADIUS: f64 = 10.0;

    fn ns_string(s: &str) -> Retained<AnyObject> {
        let c = CString::new(s).unwrap();
        unsafe { Retained::retain(msg_send![class!(NSString), stringWithUTF8String: c.as_ptr()]).unwrap() }
    }

    fn number(dict: &AnyObject, key: &AnyObject) -> Option<isize> {
        let n: *mut AnyObject = unsafe { msg_send![dict, objectForKey: key] };
        if n.is_null() { return None; }
        Some(unsafe { msg_send![n, integerValue] })
    }

    fn window_number(w: &tauri::WebviewWindow) -> Option<isize> {
        let ns = w.ns_window().ok()? as *mut AnyObject;
        if ns.is_null() { return None; }
        Some(unsafe { msg_send![ns, windowNumber] })
    }

    /// Records, front to back, which other app's window sits right above each sticky note.
    fn snapshot(app: &AppHandle) {
        let ours: Vec<(String, isize)> = app.webview_windows().into_iter()
            .filter(|(l, w)| is_sticky(l) && w.is_visible().unwrap_or(false))
            .filter_map(|(l, w)| window_number(&w).map(|n| (l, n))).collect();
        let mut below = Vec::new();
        if !ours.is_empty() {
            let pid = std::process::id() as isize;
            let list = unsafe { CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP, 0) };
            if !list.is_null() {
                let array = list as *mut AnyObject; // a CFArray is an NSArray (toll-free bridged)
                let (k_num, k_layer, k_pid) = (ns_string("kCGWindowNumber"), ns_string("kCGWindowLayer"), ns_string("kCGWindowOwnerPID"));
                let count: usize = unsafe { msg_send![array, count] };
                let mut above: Option<isize> = None;
                for i in 0..count {
                    let dict: *mut AnyObject = unsafe { msg_send![array, objectAtIndex: i] };
                    let Some(dict) = (unsafe { dict.as_ref() }) else { continue };
                    if number(dict, &k_layer) != Some(0) { continue; }
                    let Some(num) = number(dict, &k_num) else { continue };
                    if number(dict, &k_pid) != Some(pid) {
                        above = Some(num);
                    } else if let (Some((label, _)), Some(other)) = (ours.iter().find(|(_, n)| *n == num), above) {
                        below.push((label.clone(), other));
                    }
                }
                unsafe { CFRelease(list) };
            }
        }
        if let Ok(mut b) = BELOW.lock() { *b = below; }
    }

    /// Puts sticky notes back under the other apps' windows they were under.
    fn sink(app: &AppHandle) {
        let below = BELOW.lock().map(|b| b.clone()).unwrap_or_default();
        // Back to front, so the front-most note ends up just under the window above it.
        for (label, other) in below.iter().rev() {
            let Some(w) = app.get_webview_window(label) else { continue };
            let Ok(ns) = w.ns_window() else { continue };
            let ns = ns as *mut AnyObject;
            if ns.is_null() { continue; }
            unsafe { let _: () = msg_send![ns, orderWindow: NS_WINDOW_BELOW, relativeTo: *other]; }
        }
    }

    pub fn init(app: &AppHandle) {
        let handle = app.clone();
        let block = block2::RcBlock::new(move |_note: NonNull<AnyObject>| {
            snapshot(&handle);
            ACTIVATING.store(true, Ordering::SeqCst);
        });
        unsafe {
            let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
            let queue: *mut AnyObject = msg_send![class!(NSOperationQueue), mainQueue];
            let name = ns_string("NSApplicationWillBecomeActiveNotification");
            let token: *mut AnyObject = msg_send![center, addObserverForName: &*name, object: std::ptr::null_mut::<AnyObject>(), queue: queue, usingBlock: &*block];
            // Keep the observer for the life of the app.
            let _: *mut AnyObject = msg_send![token, retain];
        }
        std::mem::forget(block);
    }

    /// Gives a sticky note's frameless window rounded corners, like other macOS windows.
    /// Frameless windows are square on macOS, while Windows 11 already rounds them.
    pub fn round(window: &tauri::WebviewWindow) {
        let w = window.clone();
        // AppKit calls must run on the main thread; commands may not.
        let _ = window.run_on_main_thread(move || round_now(&w));
    }

    fn round_now(window: &tauri::WebviewWindow) {
        let Ok(ns) = window.ns_window() else { return };
        let ns = ns as *mut AnyObject;
        if ns.is_null() { return; }
        unsafe {
            let clear: *mut AnyObject = msg_send![class!(NSColor), clearColor];
            let _: () = msg_send![ns, setOpaque: false];
            let _: () = msg_send![ns, setBackgroundColor: clear];
            let view: *mut AnyObject = msg_send![ns, contentView];
            if view.is_null() { return; }
            let _: () = msg_send![view, setWantsLayer: true];
            let layer: *mut AnyObject = msg_send![view, layer];
            if layer.is_null() { return; }
            let _: () = msg_send![layer, setCornerRadius: RADIUS];
            let _: () = msg_send![layer, setMasksToBounds: true];
            let _: () = msg_send![ns, invalidateShadow];
        }
    }

    /// A window took focus: if the app just became active through the main window, the sticky
    /// notes go back where they were.
    pub fn focused(app: &AppHandle, label: &str) {
        if !ACTIVATING.swap(false, Ordering::SeqCst) { return; }
        if label == "main" { sink(app); }
    }
}

#[cfg(target_os = "macos")]
pub use mac::{focused, init, round};

#[cfg(not(target_os = "macos"))]
pub fn init(_app: &tauri::AppHandle) {}

#[cfg(not(target_os = "macos"))]
pub fn focused(_app: &tauri::AppHandle, _label: &str) {}

#[cfg(not(target_os = "macos"))]
pub fn round(_window: &tauri::WebviewWindow) {}
