//! What each system does its own way when TinyNotes shows something over other apps: reading the
//! screen, and windows that float without taking the keyboard from the app under them.
use crate::library::Res;
use std::io::Cursor;
use tauri::{AppHandle, Monitor, WebviewWindow};

/// A picture of one screen, in its own pixels: 4 bytes each (blue, green, red, unused), from the top.
pub struct Picture { pub width: u32, pub height: u32, pub pixels: Vec<u8>, /** Its color profile, if the system gave one. */ pub icc: Option<Vec<u8>> }

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
pub struct Area { pub x: u32, pub y: u32, pub width: u32, pub height: u32 }

impl Picture {
    /// The part of `a` that's in the picture, or all of it for None, as a PNG file.
    pub fn png(&self, a: Option<Area>) -> Res<Vec<u8>> {
        let a = a.unwrap_or(Area { x: 0, y: 0, width: self.width, height: self.height });
        let (x, y) = (a.x.min(self.width), a.y.min(self.height));
        let (w, h) = (a.width.min(self.width - x), a.height.min(self.height - y));
        if w == 0 || h == 0 { return Err("Nothing was marked.".into()); }
        let mut rgb = Vec::with_capacity((w * h * 3) as usize);
        for row in y..y + h {
            let from = ((row * self.width + x) * 4) as usize;
            for p in self.pixels[from..from + (w * 4) as usize].chunks_exact(4) { rgb.extend_from_slice(&[p[2], p[1], p[0]]); }
        }
        let mut info = png::Info::with_size(w, h);
        info.color_type = png::ColorType::Rgb;
        info.bit_depth = png::BitDepth::Eight;
        info.icc_profile = self.icc.clone().map(Into::into);
        let mut out = Vec::new();
        let fail = |e: png::EncodingError| format!("The screenshot couldn’t be made: {e}");
        let mut enc = png::Encoder::with_info(&mut out, info).map_err(fail)?;
        enc.set_compression(png::Compression::Balanced);
        enc.write_header().and_then(|mut w| { w.write_image_data(&rgb)?; w.finish() }).map_err(fail)?;
        Ok(out)
    }

    /// As a BMP file, which takes no time to make: only for showing it on the same computer.
    pub fn bmp(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(54 + self.pixels.len());
        b.extend_from_slice(b"BM");
        for v in [54 + self.pixels.len() as u32, 0, 54, 40, self.width, (self.height as i32).wrapping_neg() as u32] { b.extend_from_slice(&v.to_le_bytes()); }
        b.extend_from_slice(&[1, 0, 32, 0]);
        for v in [0, self.pixels.len() as u32, 0, 0, 0, 0] { b.extend_from_slice(&v.to_le_bytes()); }
        b.extend_from_slice(&self.pixels);
        b
    }
}

/// Reads a PNG file into a picture.
#[allow(dead_code)] // macOS gives one
pub fn from_png(file: &[u8]) -> Res<Picture> {
    let fail = |e: png::DecodingError| format!("The screen couldn’t be read: {e}");
    let mut d = png::Decoder::new(Cursor::new(file));
    d.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut r = d.read_info().map_err(fail)?;
    let mut pixels = vec![0; r.output_buffer_size().ok_or("The screen is too large.")?];
    let made = r.next_frame(&mut pixels).map_err(fail)?;
    if made.color_type != png::ColorType::Rgba { return Err("The screen couldn’t be read.".into()); }
    for p in pixels.chunks_exact_mut(4) { p.swap(0, 2); }
    Ok(Picture { width: made.width, height: made.height, pixels, icc: r.info().icc_profile.as_ref().map(|p| p.to_vec()) })
}

/// How thick the line around a clip's area is, before the screen's scale.
const LINE: f64 = 3.0;

/// The line's outer edge (x, y, width, height), as far as the screen goes.
#[cfg(not(target_os = "linux"))]
fn around(p: &crate::film::Place) -> (i32, i32, i32, i32) {
    let line = (LINE * p.scale).round() as i32;
    let (x, y) = (p.x + p.area.x as i32, p.y + p.area.y as i32);
    let (l, t) = ((x - line).max(p.x), (y - line).max(p.y));
    let (r, b) = ((x + p.area.width as i32 + line).min(p.x + p.width as i32), (y + p.area.height as i32 + line).min(p.y + p.height as i32));
    (l, t, r - l, b - t)
}

/// Runs `f` on the main thread and waits for it. Not from the main thread.
fn on_main<R: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> R + Send + 'static) -> Res<R> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || { let _ = tx.send(f()); }).map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use objc2::ffi::object_setClass;
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel};
    use std::sync::Mutex;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    /// The first time, macOS asks. A yes counts once TinyNotes is opened again.
    pub fn allowed() -> Res<()> {
        if unsafe { CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() } { return Ok(()); }
        Err("Allow Screen Recording in System Settings, then reopen TinyNotes.".into())
    }

    /// With the system's own tool, which TinyNotes' permission covers.
    pub fn read(_app: &AppHandle, m: &Monitor) -> Res<Picture> {
        let (s, p, z) = (m.scale_factor(), m.position(), m.size());
        let area = [p.x as f64 / s, p.y as f64 / s, z.width as f64 / s, z.height as f64 / s].map(|v| v.round().to_string()).join(",");
        let file = std::env::temp_dir().join(format!("tinynotes-screen-{}-{}.png", std::process::id(), area.replace(',', "_")));
        let done = std::process::Command::new("/usr/sbin/screencapture").args(["-x", "-t", "png", "-R", &area]).arg(&file).status();
        let bytes = std::fs::read(&file);
        let _ = std::fs::remove_file(&file);
        match (done, bytes) {
            (Ok(s), Ok(b)) if s.success() => from_png(&b),
            _ => Err("The screen couldn’t be read.".into()),
        }
    }

    /// x, y, width, height.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect(f64, f64, f64, f64);
    unsafe impl objc2::Encode for Rect {
        const ENCODING: objc2::Encoding = objc2::Encoding::Struct("CGRect", &[
            objc2::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]), objc2::Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING])]);
    }

    /// Windows turned into panels, each with the class it had.
    static PANELS: Mutex<Vec<(usize, usize)>> = Mutex::new(Vec::new());

    extern "C-unwind" fn yes(_: &AnyObject, _: Sel) -> Bool { Bool::YES }
    extern "C-unwind" fn no(_: &AnyObject, _: Sel) -> Bool { Bool::NO }

    fn panel(keyboard: bool) -> &'static AnyClass {
        let name = if keyboard { c"TinyNotesKeyPanel" } else { c"TinyNotesPanel" };
        AnyClass::get(name).unwrap_or_else(|| {
            let mut b = ClassBuilder::new(name, class!(NSPanel)).expect("a new class");
            unsafe {
                b.add_method(sel!(canBecomeKeyWindow), if keyboard { yes } else { no } as extern "C-unwind" fn(_, _) -> _);
                b.add_method(sel!(canBecomeMainWindow), no as extern "C-unwind" fn(_, _) -> _);
            }
            b.register()
        })
    }

    /// macOS only lets a panel be clicked without its app coming forward, and Tauri makes windows.
    /// A panel is a window with other habits, so the window becomes one.
    pub fn float(w: &WebviewWindow, keyboard: bool) {
        const NONACTIVATING: usize = 1 << 7;
        const ON_EVERY_SPACE: usize = 1 << 0 | 1 << 4 | 1 << 6 | 1 << 8; // all spaces, stationary, not in Cmd+`, over full screen
        let Ok(ns) = w.ns_window() else { return };
        let ns = ns as usize;
        let _ = on_main(tauri::Manager::app_handle(w), move || unsafe {
            let o = ns as *mut AnyObject;
            let before = object_setClass(o, panel(keyboard));
            PANELS.lock().unwrap_or_else(|e| e.into_inner()).push((ns, before as usize));
            let style: usize = msg_send![o, styleMask];
            let _: () = msg_send![o, setStyleMask: style | NONACTIVATING];
            let _: () = msg_send![o, setCollectionBehavior: ON_EVERY_SPACE];
            let _: () = msg_send![o, setHidesOnDeactivate: Bool::NO];
            let _: () = msg_send![o, setLevel: if keyboard { 1000isize } else { 25 }]; // over the menu bar; with it
            if !keyboard {
                let clear: *mut AnyObject = msg_send![class!(NSColor), clearColor];
                let _: () = msg_send![o, setOpaque: Bool::NO];
                let _: () = msg_send![o, setBackgroundColor: clear];
                let view: *mut AnyObject = msg_send![o, contentView];
                let _: () = msg_send![view, setWantsLayer: Bool::YES];
                let layer: *mut AnyObject = msg_send![view, layer];
                let _: () = msg_send![layer, setCornerRadius: 10.0f64];
                let _: () = msg_send![layer, setMasksToBounds: Bool::YES];
            }
        });
    }

    pub fn show(w: &WebviewWindow, keyboard: bool) {
        let Ok(ns) = w.ns_window() else { return };
        let ns = ns as usize;
        let _ = on_main(tauri::Manager::app_handle(w), move || unsafe {
            let o = ns as *mut AnyObject;
            let _: () = msg_send![o, orderFrontRegardless];
            if keyboard { let _: () = msg_send![o, makeKeyWindow]; }
            let _: () = msg_send![o, invalidateShadow];
        });
    }

    pub fn hide(w: &WebviewWindow) {
        let Ok(ns) = w.ns_window() else { return };
        let ns = ns as usize;
        let _ = on_main(tauri::Manager::app_handle(w), move || unsafe { let _: () = msg_send![ns as *mut AnyObject, orderOut: std::ptr::null::<AnyObject>()]; });
    }

    /// Tauri closes it as the window it made.
    pub fn close(w: &WebviewWindow) {
        if let Ok(ns) = w.ns_window() {
            let ns = ns as usize;
            let _ = on_main(tauri::Manager::app_handle(w), move || {
                let mut all = PANELS.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(i) = all.iter().position(|(n, _)| *n == ns) {
                    let (_, class) = all.swap_remove(i);
                    unsafe {
                        let _: () = msg_send![ns as *mut AnyObject, orderOut: std::ptr::null::<AnyObject>()];
                        object_setClass(ns as *mut AnyObject, class as *const AnyClass);
                    }
                }
            });
        }
        let _ = w.destroy();
    }

    pub struct Outline(usize);
    /// A frame that clicks go through.
    pub fn outline(app: &AppHandle, p: &crate::film::Place) -> Res<Outline> {
        const POPS_UP_EVERYWHERE: usize = 1 << 0 | 1 << 4 | 1 << 6 | 1 << 8;
        let (r, s) = (around(p), p.scale);
        on_main(app, move || unsafe {
            // Points from the bottom of the first screen.
            let screens: *mut AnyObject = msg_send![class!(NSScreen), screens];
            let first: *mut AnyObject = msg_send![screens, firstObject];
            let whole: Rect = msg_send![first, frame];
            let (w, h) = (r.2 as f64 / s, r.3 as f64 / s);
            let at = Rect(r.0 as f64 / s, whole.3 - r.1 as f64 / s - h, w, h);
            let win: *mut AnyObject = msg_send![class!(NSWindow), alloc];
            let win: *mut AnyObject = msg_send![win, initWithContentRect: at, styleMask: 0usize, backing: 2usize, defer: Bool::NO];
            let _: () = msg_send![win, setReleasedWhenClosed: Bool::NO];
            let clear: *mut AnyObject = msg_send![class!(NSColor), clearColor];
            let _: () = msg_send![win, setOpaque: Bool::NO];
            let _: () = msg_send![win, setBackgroundColor: clear];
            let _: () = msg_send![win, setHasShadow: Bool::NO];
            let _: () = msg_send![win, setIgnoresMouseEvents: Bool::YES];
            let _: () = msg_send![win, setSharingType: 0usize];
            let _: () = msg_send![win, setLevel: 25isize];
            let _: () = msg_send![win, setCollectionBehavior: POPS_UP_EVERYWHERE];
            // A box draws a border without any view code.
            let b: *mut AnyObject = msg_send![class!(NSBox), alloc];
            let b: *mut AnyObject = msg_send![b, initWithFrame: Rect(0.0, 0.0, w, h)];
            let red: *mut AnyObject = msg_send![class!(NSColor), colorWithSRGBRed: 0.847f64, green: 0.224f64, blue: 0.169f64, alpha: 1.0f64];
            let _: () = msg_send![b, setBoxType: 4usize]; // custom
            let _: () = msg_send![b, setTitlePosition: 0usize];
            let _: () = msg_send![b, setBorderWidth: LINE];
            let _: () = msg_send![b, setBorderColor: red];
            let _: () = msg_send![b, setFillColor: clear];
            let _: () = msg_send![win, setContentView: b];
            let _: () = msg_send![b, release];
            let _: () = msg_send![win, orderFrontRegardless];
            Outline(win as usize)
        })
    }
    pub fn end_outline(app: &AppHandle, o: Outline) {
        let _ = on_main(app, move || unsafe {
            let win = o.0 as *mut AnyObject;
            let _: () = msg_send![win, close];
            let _: () = msg_send![win, release];
        });
    }

    /// The system's numbers of TinyNotes' own windows, by label.
    pub fn numbers(app: &AppHandle, wanted: impl Fn(&str) -> bool) -> Vec<isize> {
        let ns: Vec<usize> = tauri::Manager::webview_windows(app).iter().filter(|(l, _)| wanted(l)).filter_map(|(_, w)| Some(w.ns_window().ok()? as usize)).collect();
        on_main(app, move || ns.into_iter().map(|w| unsafe { msg_send![w as *mut AnyObject, windowNumber] }).collect()).unwrap_or_default()
    }

    /// The other app stays the active one throughout.
    pub fn front() -> isize { 0 }
    pub fn give_back(_app: &AppHandle, _front: isize) {}
}

#[cfg(windows)]
mod system {
    use super::*;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::*;
    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::*;

    pub fn allowed() -> Res<()> { Ok(()) }

    pub fn read(_app: &AppHandle, m: &Monitor) -> Res<Picture> {
        let (p, z) = (*m.position(), *m.size());
        let (w, h) = (z.width as i32, z.height as i32);
        let mut pixels = vec![0u8; (z.width * z.height * 4) as usize];
        let mut info = BITMAPINFO { bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default()
        }, ..Default::default() };
        let ok = unsafe {
            let screen = GetDC(None);
            let memory = CreateCompatibleDC(Some(screen));
            let bitmap = CreateCompatibleBitmap(screen, w, h);
            let before = SelectObject(memory, bitmap.into());
            let copied = BitBlt(memory, 0, 0, w, h, Some(screen), p.x, p.y, SRCCOPY | CAPTUREBLT).is_ok();
            SelectObject(memory, before);
            let lines = GetDIBits(memory, bitmap, 0, z.height, Some(pixels.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS);
            let _ = DeleteObject(bitmap.into());
            let _ = DeleteDC(memory);
            ReleaseDC(None, screen);
            copied && lines == h
        };
        if ok { Ok(Picture { width: z.width, height: z.height, pixels, icc: None }) } else { Err("The screen couldn’t be read.".into()) }
    }

    pub struct Outline(isize);
    /// A frame that clicks go through and that's never in a picture. 
    pub fn outline(app: &AppHandle, p: &crate::film::Place) -> Res<Outline> {
        let r = around(p);
        let line = (LINE * p.scale).round() as i32;
        let made = on_main(app, move || unsafe {
            extern "system" fn plain(w: HWND, m: u32, a: WPARAM, b: LPARAM) -> LRESULT { unsafe { DefWindowProcW(w, m, a, b) } }
            let name = w!("TinyNotesOutline");
            let class = WNDCLASSW { lpfnWndProc: Some(plain), lpszClassName: name, hbrBackground: CreateSolidBrush(COLORREF(0x002B39D8)), ..Default::default() };
            RegisterClassW(&class); // fails when it's there already, which is fine
            let w = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TRANSPARENT, name, w!(""), WS_POPUP, r.0, r.1, r.2, r.3, None, None, None, None)?;
            SetLayeredWindowAttributes(w, COLORREF(0), 255, LWA_ALPHA)?;
            let _ = SetWindowDisplayAffinity(w, WDA_EXCLUDEFROMCAPTURE);
            let (frame, hole) = (CreateRectRgn(0, 0, r.2, r.3), CreateRectRgn(line, line, r.2 - line, r.3 - line));
            CombineRgn(Some(frame), Some(frame), Some(hole), RGN_DIFF);
            let _ = DeleteObject(hole.into());
            SetWindowRgn(w, Some(frame), false); // keeps the region
            let _ = ShowWindow(w, SW_SHOWNOACTIVATE);
            Ok::<isize, windows::core::Error>(w.0 as isize)
        })?;
        made.map(Outline).map_err(|e| e.message())
    }
    pub fn end_outline(app: &AppHandle, o: Outline) {
        let _ = on_main(app, move || unsafe { let _ = DestroyWindow(HWND(o.0 as *mut _)); });
    }

    /// Only macOS needs them.
    pub fn numbers(_app: &AppHandle, _wanted: impl Fn(&str) -> bool) -> Vec<isize> { Vec::new() }

    /// `focusable(false)` does it for the bar, and the picker takes the keyboard as any window does.
    pub fn float(_w: &WebviewWindow, _keyboard: bool) {}

    /// Showing a window Tauri's way always activates it.
    pub fn show(w: &WebviewWindow, keyboard: bool) {
        if keyboard { let _ = w.show(); let _ = w.set_focus(); return; }
        if let Ok(h) = w.hwnd() { unsafe { let _ = ShowWindow(HWND(h.0), SW_SHOWNOACTIVATE); } }
    }
    pub fn hide(w: &WebviewWindow) {
        if let Ok(h) = w.hwnd() { unsafe { let _ = ShowWindow(HWND(h.0), SW_HIDE); } }
    }
    pub fn close(w: &WebviewWindow) { let _ = w.destroy(); }

    /// The window in front, which gets the keyboard back once the picker is gone. Windows would
    /// give it to another window of TinyNotes.
    pub fn front() -> isize { unsafe { GetForegroundWindow().0 as isize } }
    pub fn give_back(app: &AppHandle, front: isize) {
        // Allowed only to the app that's in front, so from a window of ours, before it closes.
        let _ = on_main(app, move || unsafe { let _ = SetForegroundWindow(HWND(front as *mut _)); });
    }
}

#[cfg(target_os = "linux")]
mod system {
    use super::*;
    use gtk::gdk;
    use gtk::gdk::prelude::*;

    pub fn allowed() -> Res<()> {
        if std::env::var_os("WAYLAND_DISPLAY").is_some() && std::env::var("GDK_BACKEND").as_deref() != Ok("x11") {
            return Err("Screenshots need an X11 session for now.".into());
        }
        Ok(())
    }

    pub fn read(app: &AppHandle, m: &Monitor) -> Res<Picture> {
        let (s, p, z) = (m.scale_factor(), *m.position(), *m.size());
        let at = move |v: f64| (v / s).round() as i32;
        on_main(app, move || {
            let shot = gdk::Window::default_root_window().pixbuf(at(p.x as f64), at(p.y as f64), at(z.width as f64), at(z.height as f64))?;
            let (w, h, n, stride) = (shot.width() as usize, shot.height() as usize, shot.n_channels() as usize, shot.rowstride() as usize);
            let bytes = shot.read_pixel_bytes();
            let pixels = (0..h).flat_map(|y| bytes[y * stride..y * stride + w * n].chunks_exact(n).flat_map(|p| [p[2], p[1], p[0], 255])).collect();
            Some(Picture { width: w as u32, height: h as u32, pixels, icc: None })
        })?.ok_or_else(|| "The screen couldn’t be read.".into())
    }

    /// The area as it is now, `w` × `h` pixels. Only on GTK's thread.
    pub fn read_area(p: &crate::film::Place, w: u32, h: u32) -> Option<Vec<u8>> {
        let at = |v: i32| (v as f64 / p.scale).round() as i32;
        let a = p.area;
        let shot = gdk::Window::default_root_window().pixbuf(at(p.x + a.x as i32), at(p.y + a.y as i32), at(a.width as i32).max(1), at(a.height as i32).max(1))?;
        let shot = if (shot.width() - w as i32).abs() < 2 && (shot.height() - h as i32).abs() < 2 && shot.width() >= w as i32 && shot.height() >= h as i32 { shot }
            else { shot.scale_simple(w as i32, h as i32, gtk::gdk_pixbuf::InterpType::Bilinear)? };
        let (n, stride, bytes) = (shot.n_channels() as usize, shot.rowstride() as usize, shot.read_pixel_bytes());
        Some((0..h as usize).flat_map(|y| bytes[y * stride..y * stride + w as usize * n].chunks_exact(n).flat_map(|p| [p[2], p[1], p[0], 255])).collect())
    }

    /// Only macOS needs them.
    pub fn numbers(_app: &AppHandle, _wanted: impl Fn(&str) -> bool) -> Vec<isize> { Vec::new() }

    pub struct Outline(());
    thread_local! { static OUTLINE: std::cell::RefCell<Option<gtk::Window>> = const { std::cell::RefCell::new(None) }; }
    /// Around the area, not over it: here it would be in the clip.
    pub fn outline(app: &AppHandle, p: &crate::film::Place) -> Res<Outline> {
        use gtk::cairo::{RectangleInt, Region};
        use gtk::prelude::*;
        let p = *p;
        on_main(app, move || {
            let at = |v: i32| (v as f64 / p.scale).round() as i32;
            let (x, y, w, h) = (at(p.x + p.area.x as i32), at(p.y + p.area.y as i32), at(p.area.width as i32), at(p.area.height as i32));
            let line = LINE as i32;
            let win = gtk::Window::new(gtk::WindowType::Popup);
            win.set_app_paintable(true);
            win.connect_draw(|_, c| { c.set_source_rgb(0.847, 0.224, 0.169); let _ = c.paint(); gtk::glib::Propagation::Stop });
            win.move_(x - line, y - line);
            win.resize(w + 2 * line, h + 2 * line);
            win.realize();
            if let Some(g) = win.window() {
                let frame = Region::create_rectangle(&RectangleInt::new(0, 0, w + 2 * line, h + 2 * line));
                let _ = frame.subtract_rectangle(&RectangleInt::new(line, line, w, h));
                g.shape_combine_region(Some(&frame), 0, 0);
                g.input_shape_combine_region(&Region::create(), 0, 0);
            }
            win.show_all();
            OUTLINE.with(|o| if let Some(old) = o.replace(Some(win)) { unsafe { old.destroy() } });
        })?;
        Ok(Outline(()))
    }
    pub fn end_outline(app: &AppHandle, _o: Outline) {
        use gtk::prelude::*;
        let _ = on_main(app, || OUTLINE.with(|o| if let Some(w) = o.take() { unsafe { w.destroy() } }));
    }

    pub fn float(_w: &WebviewWindow, _keyboard: bool) {}
    pub fn show(w: &WebviewWindow, keyboard: bool) {
        let _ = w.show();
        if keyboard { let _ = w.set_fullscreen(true); let _ = w.set_focus(); }
    }
    pub fn hide(w: &WebviewWindow) { let _ = w.hide(); }
    pub fn close(w: &WebviewWindow) { let _ = w.destroy(); }

    /// The window manager chooses what comes forward.
    pub fn front() -> isize { 0 }
    pub fn give_back(_app: &AppHandle, _front: isize) {}
}

pub use system::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_area_is_cut_out_and_kept_inside() {
        // 4 × 3 pixels, each with its place in it.
        let pixels = (0..12u8).flat_map(|i| [i, 100 + i, 200 + i, 0]).collect();
        let p = Picture { width: 4, height: 3, pixels, icc: Some(vec![7; 200]) };
        let back = from_png(&p.png(Some(Area { x: 1, y: 1, width: 2, height: 9 })).unwrap()).unwrap();
        assert_eq!((back.width, back.height), (2, 2));
        assert_eq!(back.pixels, [5, 6, 9, 10].into_iter().flat_map(|i: u8| [i, 100 + i, 200 + i, 255]).collect::<Vec<_>>());
        assert_eq!(back.icc, Some(vec![7; 200]));
        assert_eq!(from_png(&p.png(None).unwrap()).unwrap().pixels.len(), 48);
        assert!(p.png(Some(Area { x: 9, y: 0, width: 2, height: 2 })).is_err());
        assert_eq!(p.bmp().len(), 54 + 48);
    }
}
