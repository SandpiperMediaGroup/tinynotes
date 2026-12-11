//! Paints the app icon in the current theme's sticky color while the app runs: the Dock
//! icon on macOS, the window and taskbar icons on Windows and Linux, and the tray icon.
//! The installed icon (Finder, Start menu, app lists) stays Parchment yellow.
//! The images come from `python scripts/make_icons.py`.

use std::sync::Mutex;
use tauri::image::Image;
use tauri::{AppHandle, Manager};

/// One icon per theme, as drawn by scripts/make_icons.py.
const ICONS: [(&str, &[u8]); 12] = [
    ("parchment", include_bytes!("../icons/themes/parchment.png")),
    ("midnight", include_bytes!("../icons/themes/midnight.png")),
    ("forest", include_bytes!("../icons/themes/forest.png")),
    ("solarized", include_bytes!("../icons/themes/solarized.png")),
    ("paper", include_bytes!("../icons/themes/paper.png")),
    ("newsprint", include_bytes!("../icons/themes/newsprint.png")),
    ("harbor", include_bytes!("../icons/themes/harbor.png")),
    ("dusk", include_bytes!("../icons/themes/dusk.png")),
    ("graphite", include_bytes!("../icons/themes/graphite.png")),
    ("seaglass", include_bytes!("../icons/themes/seaglass.png")),
    ("tomato", include_bytes!("../icons/themes/tomato.png")),
    ("snowfall", include_bytes!("../icons/themes/snowfall.png")),
];

/// The icon's color per theme (the first color of a gradient). Keep in step with THEMES in scripts/make_icons.py.
pub const STICKY: [(&str, [u8; 3]); 12] = [
    ("parchment", [255, 214, 92]),
    ("midnight", [183, 169, 244]),
    ("forest", [175, 208, 154]),
    ("solarized", [127, 203, 196]),
    ("paper", [241, 241, 239]),
    ("newsprint", [232, 38, 27]),
    ("harbor", [20, 40, 74]),
    ("dusk", [255, 201, 168]),
    ("graphite", [43, 50, 60]),
    ("seaglass", [159, 227, 214]),
    ("tomato", [216, 64, 43]),
    ("snowfall", [31, 90, 67]),
];

static CURRENT: Mutex<Option<String>> = Mutex::new(None);

/// The theme the icon was last painted for (Parchment until the UI says otherwise).
pub fn theme() -> String {
    CURRENT.lock().ok().and_then(|t| t.clone()).unwrap_or_else(|| "parchment".into())
}

/// The sticky color for the current theme.
#[allow(dead_code)]
pub fn sticky() -> [u8; 3] {
    let t = theme();
    STICKY.iter().find(|(id, _)| *id == t).map(|(_, c)| *c).unwrap_or(STICKY[0].1)
}

fn png(theme: &str) -> &'static [u8] {
    ICONS.iter().find(|(id, _)| *id == theme).map(|(_, b)| *b).unwrap_or(ICONS[0].1)
}

/// Every window calls this when it loads and when the theme changes. A new window just
/// takes the current icon; a theme change repaints everything.
#[tauri::command]
pub fn set_app_icon(app: AppHandle, window: tauri::WebviewWindow, theme: String) {
    if !ICONS.iter().any(|(id, _)| *id == theme) { return; }
    let changed = {
        let Ok(mut current) = CURRENT.lock() else { return };
        let changed = current.as_deref() != Some(theme.as_str());
        *current = Some(theme.clone());
        changed
    };
    let Ok(icon) = Image::from_bytes(png(&theme)) else { return };
    #[cfg(not(target_os = "macos"))]
    {
        if changed { for w in app.webview_windows().values() { let _ = w.set_icon(icon.clone()); } }
        else { let _ = window.set_icon(icon.clone()); }
    }
    #[cfg(target_os = "macos")]
    let _ = &window;
    if !changed { return; }
    #[cfg(target_os = "macos")]
    {
        // Parchment is the installed icon, so hand the Dock back to it.
        let bytes = if theme == "parchment" { None } else { Some(png(&theme)) };
        let _ = app.run_on_main_thread(move || dock(bytes));
    }
    if let Some(tray) = app.tray_by_id("main") { let _ = tray.set_icon(Some(icon)); }
}

#[cfg(target_os = "macos")]
fn dock(png: Option<&'static [u8]>) {
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    unsafe {
        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let image: Option<Retained<AnyObject>> = png.and_then(|b| {
            let data: *mut AnyObject = msg_send![class!(NSData), dataWithBytes: b.as_ptr().cast::<std::ffi::c_void>(), length: b.len()];
            let alloc: Allocated<AnyObject> = msg_send![class!(NSImage), alloc];
            msg_send![alloc, initWithData: data]
        });
        let _: () = msg_send![app, setApplicationIconImage: image.as_deref()];
    }
}
