//! "Record here" in the menu a right-click in a note's text opens.
//!
//! That menu is the system's own, with its spelling suggestions, Cut, Copy and Paste, so the item
//! is added to it rather than drawing another menu. The page says beforehand what to offer
//! (`offer_recording`, as the pointer comes over the text), because the menu opens without waiting
//! for it. Choosing the item sends the main window the `menu` event `record-here`.
use std::sync::atomic::{AtomicU8, Ordering::SeqCst};
use tauri::{AppHandle, Emitter, Manager};

/// What's offered now: 0 nothing, 1 to record, 2 to stop.
static OFFER: AtomicU8 = AtomicU8::new(0);

pub fn offer(what: &str) {
    OFFER.store(match what { "record" => 1, "stop" => 2, _ => 0 }, SeqCst);
}

fn label() -> Option<&'static str> {
    match OFFER.load(SeqCst) { 1 => Some("Record here"), 2 => Some("Stop recording"), _ => None }
}

fn chosen(app: &AppHandle) { let _ = app.emit_to("main", "menu", "record-here"); }

/// Only the main window records.
pub fn init(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let app = app.clone();
    let _ = w.with_webview(move |v| system::attach(v, app));
}

#[cfg(target_os = "linux")]
mod system {
    use super::*;
    use gtk::gio::SimpleAction;
    use webkit2gtk::{ContextMenuExt, ContextMenuItem, WebViewExt};

    pub fn attach(v: tauri::webview::PlatformWebview, app: AppHandle) {
        let action = SimpleAction::new("record-here", None);
        action.connect_activate(move |_, _| chosen(&app));
        v.inner().connect_context_menu(move |_, menu, _, _| {
            if let Some(label) = label() {
                menu.insert(&ContextMenuItem::from_gaction(&action, label, None), 0);
                menu.insert(&ContextMenuItem::new_separator(), 1);
            }
            false // show it
        });
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler};
    use windows::core::{Interface, HSTRING};

    pub fn attach(v: tauri::webview::PlatformWebview, app: AppHandle) {
        // An older WebView2 without these keeps its menu as it is.
        let _ = (|| unsafe {
            let env: ICoreWebView2Environment9 = v.environment().cast()?;
            let view: ICoreWebView2_11 = v.controller().CoreWebView2()?.cast()?;
            let handler = ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
                let (Some(label), Some(args)) = (label(), args) else { return Ok(()) };
                let items = args.MenuItems()?;
                let item = env.CreateContextMenuItem(&HSTRING::from(label), None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)?;
                let app = app.clone();
                let mut token = 0;
                item.add_CustomItemSelected(&CustomItemSelectedEventHandler::create(Box::new(move |_, _| { chosen(&app); Ok(()) })), &mut token)?;
                items.InsertValueAtIndex(0, &item)?;
                items.InsertValueAtIndex(1, &env.CreateContextMenuItem(&HSTRING::new(), None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR)?)
            }));
            let mut token = 0;
            view.add_ContextMenuRequested(&handler, &mut token)
        })();
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use objc2::ffi::{class_addMethod, object_getClass};
    use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Imp, Sel};
    use objc2::{class, msg_send, sel};
    use std::sync::OnceLock;

    /// The main window's web view, its class before the method below was added, what the item
    /// calls, and the app.
    struct Main { view: usize, class: &'static AnyClass, target: usize, app: AppHandle }
    static MAIN: OnceLock<Main> = OnceLock::new();

    extern "C-unwind" fn record(_: &AnyObject, _: Sel, _: *mut AnyObject) {
        if let Some(m) = MAIN.get() { chosen(&m.app); }
    }

    /// AppKit calls this just before the menu shows.
    extern "C-unwind" fn will_open(this: &AnyObject, _: Sel, menu: *mut AnyObject, event: *mut AnyObject) {
        let Some(m) = MAIN.get() else { return };
        unsafe {
            if let Some(up) = m.class.superclass() { let _: () = msg_send![super(this, up), willOpenMenu: menu, withEvent: event]; }
            // Sticky notes' web views are of the same class.
            if this as *const AnyObject as usize != m.view || menu.is_null() { return; }
            let Some(label) = label() else { return };
            let Ok(label) = std::ffi::CString::new(label) else { return };
            let title: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: label.as_ptr()];
            let none: *mut AnyObject = msg_send![class!(NSString), string];
            let item: *mut AnyObject = msg_send![menu, insertItemWithTitle: title, action: sel!(record:), keyEquivalent: none, atIndex: 0isize];
            let _: () = msg_send![item, setTarget: m.target as *mut AnyObject];
            let line: *mut AnyObject = msg_send![class!(NSMenuItem), separatorItem];
            let _: () = msg_send![menu, insertItem: line, atIndex: 1isize];
        }
    }

    pub fn attach(v: tauri::webview::PlatformWebview, app: AppHandle) {
        let view = v.inner() as *mut AnyObject;
        let Some(mut b) = ClassBuilder::new(c"TinyNotesRecordItem", class!(NSObject)) else { return };
        unsafe {
            b.add_method(sel!(record:), record as extern "C-unwind" fn(_, _, _));
            let target: *mut AnyObject = msg_send![b.register(), new]; // kept for as long as the app runs
            let class = object_getClass(view);
            if class.is_null() { return; }
            if MAIN.set(Main { view: view as usize, class: &*class, target: target as usize, app }).is_err() { return; }
            let imp: Imp = std::mem::transmute(will_open as extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject, *mut AnyObject));
            class_addMethod(class as *mut AnyClass, sel!(willOpenMenu:withEvent:), imp, c"v@:@@".as_ptr());
        }
    }
}
