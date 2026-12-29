//! Records an area of the screen to an MP4 file (H.264, no sound) with each system's own encoder, so
//! nothing has to be licensed or shipped: Media Foundation on Windows, AVFoundation on macOS. Linux
//! uses `ffmpeg` if it's installed.
//!
//! Each system brings a `Screen`, which gives the area as it is now, and a `Writer`, which takes
//! those with their times. A clip's time follows the recording's: it stands still in a pause and
//! while the microphone is gone, so the narration always fits.
use crate::library::Res;
use crate::screen::Area;
use std::path::Path;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

const FPS: u32 = 30;
/// How far the clip's clock may be off the recording's, which is only heard ten times a second.
const SLACK: f64 = 0.25;

/// An area of one screen, all in pixels.
#[derive(Clone, Copy, Debug)]
pub struct Place { pub x: i32, pub y: i32, pub width: u32, pub height: u32, pub scale: f64, pub area: Area }

/// When it began, in the recording's time, and how long it is.
#[derive(Clone, Copy, Debug)]
#[allow(dead_code)] // `secs` is for the tests
pub struct Made { pub t: f64, pub secs: f64 }

/// The clip's size. Encoders want even numbers, and refuse very small and very large pictures.
fn size(a: Area) -> (u32, u32) {
    let (w, h) = (a.width.max(1) as f64, a.height.max(1) as f64);
    let most = (2560.0 / w.max(h)).min((3_700_000.0 / (w * h)).sqrt());
    let k = (128.0 / w.min(h)).max(1.0).min(most);
    let even = |v: f64| ((v * k) as u32 / 2 * 2).max(2);
    (even(w), even(h))
}

fn bitrate(w: u32, h: u32) -> u32 { ((w * h) as f64 * FPS as f64 * 0.07).clamp(1e6, 8e6) as u32 }

/// Records until told to stop or until the recording ends (`time` is None then). `time` gives the
/// recording's time and whether it's going on. `show` are TinyNotes' own windows that belong in the
/// picture, which only macOS needs to know. If it breaks off, what was made is still given.
pub fn run(place: Place, file: &Path, show: &[isize], stop: &Receiver<()>, time: impl Fn() -> Option<(f64, bool)>) -> (Option<Made>, Res<()>) {
    let size = size(place.area);
    let (mut screen, mut writer) = match Screen::open(&place, size, show).and_then(|s| Ok((s, Writer::open(file, size)?))) {
        Ok(x) => x,
        Err(e) => return (None, Err(e)),
    };
    let every = Duration::from_secs(1) / FPS;
    let opened = Instant::now();
    let (mut began, mut clock, mut last, mut at) = (None::<f64>, 0.0f64, Instant::now(), -1.0f64);
    let mut result = Ok(());
    loop {
        let turn = Instant::now();
        let Some((t, going)) = time() else { break };
        let passed = last.elapsed().as_secs_f64();
        last = turn;
        if let Some(t0) = began.filter(|_| going) {
            let real = t - t0;
            clock = if (real - clock - passed).abs() > SLACK { real.max(clock) } else { clock + passed };
        }
        if clock > at && (going || began.is_none()) {
            match screen.frame().and_then(|f| match f {
                Some(f) => {
                    if began.is_none() { began = Some(t); }
                    writer.push(&f, clock)?;
                    at = clock;
                    Ok(())
                }
                None if began.is_none() && opened.elapsed() > Duration::from_secs(5) => Err("The screen couldn’t be recorded.".into()),
                None => Ok(()),
            }) {
                Ok(()) => {}
                Err(e) => { result = Err(e); break; }
            }
        }
        if !matches!(stop.recv_timeout(every.saturating_sub(turn.elapsed())), Err(RecvTimeoutError::Timeout)) { break; }
    }
    drop(screen);
    let Some(t) = began.filter(|_| at >= 0.0) else { return (None, result) };
    match writer.finish(clock.max(at + 1.0 / FPS as f64)) {
        Ok(()) => (Some(Made { t, secs: clock }), result),
        Err(e) => (None, result.and(Err(e))),
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::mem::transmute;
    use windows::core::{s, w, Interface, GUID, HRESULT, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{HMODULE, POINT};
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::Win32::UI::WindowsAndMessaging::{DrawIconEx, GetCursorInfo, GetIconInfo, GetSystemMetrics, CURSORINFO, CURSOR_SHOWING, DI_NORMAL, HICON, ICONINFO, SM_CXCURSOR};

    pub struct Frame<'a>(pub &'a [u8]);

    /// Copies the area into a bitmap whose pixels are in our own memory.
    pub struct Screen { from: HDC, memory: HDC, bitmap: HBITMAP, before: HGDIOBJ, pixels: *mut u8, place: Place, size: (u32, u32) }

    impl Screen {
        pub fn open(place: &Place, size: (u32, u32), _show: &[isize]) -> Res<Screen> {
            let info = BITMAPINFO { bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: size.0 as i32, biHeight: -(size.1 as i32), biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default()
            }, ..Default::default() };
            unsafe {
                let from = GetDC(None);
                let memory = CreateCompatibleDC(Some(from));
                let mut pixels = std::ptr::null_mut();
                let bitmap = CreateDIBSection(Some(memory), &info, DIB_RGB_COLORS, &mut pixels, None, 0).map_err(|e| e.message())?;
                let before = SelectObject(memory, bitmap.into());
                SetStretchBltMode(memory, HALFTONE);
                Ok(Screen { from, memory, bitmap, before, pixels: pixels.cast(), place: *place, size })
            }
        }

        pub fn frame(&mut self) -> Res<Option<Frame<'_>>> {
            let (p, a, (w, h)) = (&self.place, self.place.area, (self.size.0 as i32, self.size.1 as i32));
            let (x, y) = (p.x + a.x as i32, p.y + a.y as i32);
            let k = if a.width as i32 - w < 2 && a.height as i32 - h < 2 && a.width as i32 >= w { 1.0 } else { w as f64 / a.width as f64 };
            unsafe {
                // With CAPTUREBLT the pointer would flicker on the screen, and see-through windows are in it anyway.
                // Fails while the screen is locked or asks for a password: the last picture stays.
                let _ = if k == 1.0 { BitBlt(self.memory, 0, 0, w, h, Some(self.from), x, y, SRCCOPY) }
                    else { StretchBlt(self.memory, 0, 0, w, h, Some(self.from), x, y, a.width as i32, a.height as i32, SRCCOPY).ok() };
                self.cursor(x, y, k);
                let _ = GdiFlush();
                Ok(Some(Frame(std::slice::from_raw_parts(self.pixels, (w * h * 4) as usize))))
            }
        }

        /// Copies of the screen leave the pointer out.
        unsafe fn cursor(&self, x: i32, y: i32, k: f64) {
            let mut c = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, ..Default::default() };
            if GetCursorInfo(&mut c).is_err() || c.flags != CURSOR_SHOWING { return; }
            let mut i = ICONINFO::default();
            if GetIconInfo(HICON(c.hCursor.0), &mut i).is_err() { return; }
            let mut shape = BITMAP::default();
            let mask = GetObjectW(i.hbmMask.into(), size_of::<BITMAP>() as i32, Some((&mut shape as *mut BITMAP).cast()));
            let wide = if mask > 0 { shape.bmWidth } else { GetSystemMetrics(SM_CXCURSOR) };
            let POINT { x: cx, y: cy } = c.ptScreenPos;
            let put = |at: i32, hot: u32, from: i32| ((at - hot as i32 - from) as f64 * k) as i32;
            let side = (wide as f64 * k).round() as i32;
            let _ = DrawIconEx(self.memory, put(cx, i.xHotspot, x), put(cy, i.yHotspot, y), HICON(c.hCursor.0), side, side, 0, None, DI_NORMAL);
            let _ = DeleteObject(i.hbmMask.into());
            if !i.hbmColor.is_invalid() { let _ = DeleteObject(i.hbmColor.into()); }
        }
    }
    impl Drop for Screen {
        fn drop(&mut self) {
            unsafe {
                SelectObject(self.memory, self.before);
                let _ = DeleteObject(self.bitmap.into());
                let _ = DeleteDC(self.memory);
                ReleaseDC(None, self.from);
            }
        }
    }

    /// Media Foundation, looked up when it's needed: Windows N comes without it, and an app that
    /// links to it wouldn't even start there.
    pub struct Mf { plat: HMODULE, write: HMODULE }
    const MISSING: &str = "Clips need Windows’ media features. Add the Media Feature Pack in Windows Settings, under Optional features.";

    macro_rules! call {
        ($m:expr, $name:literal, ($($t:ty),* $(,)?), $($a:expr),*) => {{
            let f = GetProcAddress($m, s!($name)).ok_or(MISSING)?;
            let f: unsafe extern "system" fn($($t),*) -> HRESULT = transmute(f);
            f($($a),*).ok().map_err(|e| e.message())?
        }};
    }
    type Raw = *mut core::ffi::c_void;

    impl Mf {
        pub unsafe fn open() -> Res<Mf> {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let mf = Mf { plat: LoadLibraryW(w!("mfplat.dll")).map_err(|_| MISSING)?, write: LoadLibraryW(w!("mfreadwrite.dll")).map_err(|_| MISSING)? };
            call!(mf.plat, "MFStartup", (u32, u32), MF_VERSION, MFSTARTUP_FULL);
            Ok(mf)
        }
        unsafe fn attributes(&self) -> Res<IMFAttributes> {
            let mut p: Raw = std::ptr::null_mut();
            call!(self.plat, "MFCreateAttributes", (*mut Raw, u32), &mut p, 4);
            Ok(IMFAttributes::from_raw(p))
        }
        pub unsafe fn empty_type(&self) -> Res<IMFMediaType> {
            let mut p: Raw = std::ptr::null_mut();
            call!(self.plat, "MFCreateMediaType", (*mut Raw,), &mut p);
            Ok(IMFMediaType::from_raw(p))
        }
        unsafe fn media_type(&self, kind: &GUID, (w, h): (u32, u32)) -> Res<IMFMediaType> {
            let t = self.empty_type()?;
            let pair = |a: u32, b: u32| (a as u64) << 32 | b as u64;
            (|| {
                t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                t.SetGUID(&MF_MT_SUBTYPE, kind)?;
                t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                t.SetUINT64(&MF_MT_FRAME_SIZE, pair(w, h))?;
                t.SetUINT64(&MF_MT_FRAME_RATE, pair(FPS, 1))?;
                t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))
            })().map_err(|e: windows::core::Error| e.message())?;
            Ok(t)
        }
        /// Writes an MP4 file, whatever `file` is called.
        pub unsafe fn sink(&self, file: &Path, hardware: bool) -> Res<IMFSinkWriter> {
            let a = self.attributes()?;
            let fail = |e: windows::core::Error| e.message();
            a.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, hardware as u32).map_err(fail)?;
            a.SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4).map_err(fail)?;
            let name = HSTRING::from(file.as_os_str());
            let mut p: Raw = std::ptr::null_mut();
            call!(self.write, "MFCreateSinkWriterFromURL", (PCWSTR, Raw, Raw, *mut Raw), PCWSTR(name.as_ptr()), std::ptr::null_mut(), a.as_raw(), &mut p);
            Ok(IMFSinkWriter::from_raw(p))
        }
        /// `time` and `length` are in 100 nanoseconds.
        pub unsafe fn sample(&self, data: &[u8], time: i64, length: i64) -> Res<IMFSample> {
            let (mut b, mut s): (Raw, Raw) = (std::ptr::null_mut(), std::ptr::null_mut());
            call!(self.plat, "MFCreateMemoryBuffer", (u32, *mut Raw), data.len() as u32, &mut b);
            let buffer = IMFMediaBuffer::from_raw(b);
            call!(self.plat, "MFCreateSample", (*mut Raw,), &mut s);
            let sample = IMFSample::from_raw(s);
            (|| {
                let mut to = std::ptr::null_mut();
                buffer.Lock(&mut to, None, None)?;
                std::ptr::copy_nonoverlapping(data.as_ptr(), to, data.len());
                buffer.Unlock()?;
                buffer.SetCurrentLength(data.len() as u32)?;
                sample.AddBuffer(&buffer)?;
                sample.SetSampleTime(time)?;
                sample.SetSampleDuration(length)
            })().map_err(|e: windows::core::Error| e.message())?;
            Ok(sample)
        }
        unsafe fn writer(&self, file: &Path, size: (u32, u32), hardware: bool) -> Res<(IMFSinkWriter, u32)> {
            let w = self.sink(file, hardware)?;
            let out = self.media_type(&MFVideoFormat_H264, size)?;
            let into = self.media_type(&MFVideoFormat_RGB32, size)?;
            (|| {
                out.SetUINT32(&MF_MT_AVG_BITRATE, bitrate(size.0, size.1))?;
                into.SetUINT32(&MF_MT_DEFAULT_STRIDE, size.0 * 4)?; // from the top
                let stream = w.AddStream(&out)?;
                w.SetInputMediaType(stream, &into, None)?;
                w.BeginWriting()?;
                Ok(stream)
            })().map_err(|e: windows::core::Error| e.message()).map(|stream| (w, stream))
        }
    }

    pub struct Writer { mf: Mf, writer: IMFSinkWriter, stream: u32 }

    impl Writer {
        pub fn open(file: &Path, size: (u32, u32)) -> Res<Writer> {
            unsafe {
                let mf = Mf::open()?;
                // Some graphics cards' encoders refuse a size the software one takes.
                let (writer, stream) = mf.writer(file, size, true).or_else(|_| mf.writer(file, size, false))?;
                Ok(Writer { mf, writer, stream })
            }
        }
        pub fn push(&mut self, f: &Frame, t: f64) -> Res<()> {
            unsafe {
                let sample = self.mf.sample(f.0, (t * 1e7) as i64, 10_000_000 / FPS as i64)?;
                self.writer.WriteSample(self.stream, &sample).map_err(|e| format!("The clip couldn’t be recorded: {}", e.message()))
            }
        }
        pub fn finish(self, _t: f64) -> Res<()> {
            unsafe { self.writer.Finalize() }.map_err(|e| format!("The clip couldn’t be saved: {}", e.message()))
        }
    }

    #[cfg(test)]
    pub fn with_pixels<R>(_size: (u32, u32), pixels: &[u8], f: impl FnOnce(&Frame) -> R) -> R { f(&Frame(pixels)) }
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use objc2::encode::{Encode, Encoding, RefEncode};
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel};
    use std::ffi::{c_char, c_int, c_void, CStr};
    use std::ptr::{null, null_mut};
    use std::sync::mpsc::channel;
    use std::sync::Mutex;

    #[repr(C)]
    pub struct CVBuffer { _p: [u8; 0] }
    unsafe impl RefEncode for CVBuffer { const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("__CVBuffer", &[])); }
    #[repr(C)]
    pub struct SampleBuffer { _p: [u8; 0] }
    unsafe impl RefEncode for SampleBuffer { const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("opaqueCMSampleBuffer", &[])); }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Time { value: i64, scale: i32, flags: u32, epoch: i64 }
    unsafe impl Encode for Time { const ENCODING: Encoding = Encoding::Struct("?", &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING]); }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Point { x: f64, y: f64 }
    unsafe impl Encode for Point { const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]); }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Size { w: f64, h: f64 }
    unsafe impl Encode for Size { const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]); }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect { at: Point, size: Size }
    unsafe impl Encode for Rect { const ENCODING: Encoding = Encoding::Struct("CGRect", &[Point::ENCODING, Size::ENCODING]); }

    fn at(t: f64) -> Time { Time { value: (t * 60_000.0).round() as i64, scale: 60_000, flags: 1, epoch: 0 } }

    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {
        static AVFileTypeMPEG4: *const AnyObject;
        static AVMediaTypeVideo: *const AnyObject;
        static AVVideoCodecKey: *const AnyObject;
        static AVVideoCodecTypeH264: *const AnyObject;
        static AVVideoWidthKey: *const AnyObject;
        static AVVideoHeightKey: *const AnyObject;
        static AVVideoCompressionPropertiesKey: *const AnyObject;
        static AVVideoAverageBitRateKey: *const AnyObject;
    }
    #[link(name = "CoreMedia", kind = "framework")]
    extern "C" { fn CMSampleBufferGetImageBuffer(b: *mut SampleBuffer) -> *mut CVBuffer; }
    #[link(name = "CoreVideo", kind = "framework")]
    extern "C" {
        fn CVPixelBufferRetain(b: *mut CVBuffer) -> *mut CVBuffer;
        fn CVPixelBufferRelease(b: *mut CVBuffer);
    }
    extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dispatch_queue_create(label: *const c_char, attr: *const c_void) -> *mut AnyObject;
    }
    const BGRA: u32 = u32::from_be_bytes(*b"BGRA");

    pub struct Frame(*mut CVBuffer);
    unsafe impl Send for Frame {}
    impl Clone for Frame { fn clone(&self) -> Self { Frame(unsafe { CVPixelBufferRetain(self.0) }) } }
    impl Drop for Frame { fn drop(&mut self) { unsafe { CVPixelBufferRelease(self.0) } } }

    /// The newest picture. One clip is recorded at a time.
    static NEWEST: Mutex<Option<Frame>> = Mutex::new(None);
    fn newest() -> std::sync::MutexGuard<'static, Option<Frame>> { NEWEST.lock().unwrap_or_else(|e| e.into_inner()) }

    extern "C-unwind" fn heard(_: &AnyObject, _: Sel, _stream: *mut AnyObject, sample: *mut SampleBuffer, _kind: isize) {
        // Without a picture when nothing on the screen changed.
        let b = unsafe { if sample.is_null() { null_mut() } else { CMSampleBufferGetImageBuffer(sample) } };
        if !b.is_null() { *newest() = Some(Frame(unsafe { CVPixelBufferRetain(b) })); }
    }

    fn output() -> *mut AnyObject {
        let name = c"TinyNotesClipOutput";
        let class = AnyClass::get(name).unwrap_or_else(|| {
            let mut b = ClassBuilder::new(name, class!(NSObject)).expect("a new class");
            if let Some(p) = AnyProtocol::get(c"SCStreamOutput") { b.add_protocol(p); }
            unsafe { b.add_method(sel!(stream:didOutputSampleBuffer:ofType:), heard as extern "C-unwind" fn(_, _, _, _, _)); }
            b.register()
        });
        unsafe { msg_send![class, new] }
    }

    fn reason(e: *mut AnyObject) -> String {
        if e.is_null() { return "unknown".into(); }
        unsafe {
            let s: *mut AnyObject = msg_send![e, localizedDescription];
            let c: *const c_char = msg_send![s, UTF8String];
            if c.is_null() { "unknown".into() } else { CStr::from_ptr(c).to_string_lossy().into_owned() }
        }
    }

    /// Waits for the answer to a call that ends with a completion handler taking only an error.
    fn wait(secs: u64, call: impl FnOnce(&block2::DynBlock<dyn Fn(*mut AnyObject)>)) -> Res<()> {
        let (tx, rx) = channel();
        let done = block2::RcBlock::new(move |e: *mut AnyObject| { let _ = tx.send(if e.is_null() { Ok(()) } else { Err(reason(e)) }); });
        call(&done);
        rx.recv_timeout(Duration::from_secs(secs)).map_err(|_| "It took too long.".to_string())?
    }

    fn objects(array: *mut AnyObject) -> Vec<*mut AnyObject> {
        let n: usize = unsafe { msg_send![array, count] };
        (0..n).map(|i| unsafe { msg_send![array, objectAtIndex: i] }).collect()
    }

    /// ScreenCaptureKit gives a picture whenever something changes.
    pub struct Screen { stream: Retained<AnyObject>, _output: Retained<AnyObject> }

    impl Screen {
        pub fn open(place: &Place, size: (u32, u32), show: &[isize]) -> Res<Screen> {
            *newest() = None;
            autoreleasepool(|_| unsafe {
                // Not linked: TinyNotes also runs on systems older than it.
                dlopen(c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit".as_ptr(), 1);
                let get = |n: &CStr| AnyClass::get(n).ok_or("Clips need macOS 12.3 or newer.");
                let (content, filter, config, stream) = (get(c"SCShareableContent")?, get(c"SCContentFilter")?, get(c"SCStreamConfiguration")?, get(c"SCStream")?);
                let (tx, rx) = channel();
                let done = block2::RcBlock::new(move |c: *mut AnyObject, e: *mut AnyObject| {
                    let _ = tx.send(Retained::retain(c).map(|c| Retained::into_raw(c) as usize).ok_or_else(|| reason(e)));
                });
                let _: () = msg_send![content, getShareableContentExcludingDesktopWindows: Bool::NO, onScreenWindowsOnly: Bool::NO, completionHandler: &*done];
                let found = rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "The screen couldn’t be recorded.")?.map_err(|e| format!("The screen couldn’t be recorded: {e}"))?;
                let found = Retained::from_raw(found as *mut AnyObject).ok_or("The screen couldn’t be recorded.")?;

                // The display whose corner is nearest: points here, pixels there.
                let (x, y) = (place.x as f64 / place.scale, place.y as f64 / place.scale);
                let far = |d: *mut AnyObject| { let f: Rect = msg_send![d, frame]; (f.at.x - x).abs() + (f.at.y - y).abs() };
                let display = objects(msg_send![&*found, displays]).into_iter().min_by(|a, b| far(*a).total_cmp(&far(*b))).ok_or("No screen was found.")?;
                // TinyNotes' own bar, outline and picker stay out; its other windows are in `show`.
                let me = std::process::id() as i32;
                let apps: *mut AnyObject = msg_send![class!(NSMutableArray), array];
                for a in objects(msg_send![&*found, applications]) { let pid: i32 = msg_send![a, processID]; if pid == me { let _: () = msg_send![apps, addObject: a]; } }
                let windows: *mut AnyObject = msg_send![class!(NSMutableArray), array];
                for w in objects(msg_send![&*found, windows]) { let id: u32 = msg_send![w, windowID]; if show.contains(&(id as isize)) { let _: () = msg_send![windows, addObject: w]; } }
                let f: *mut AnyObject = msg_send![filter, alloc];
                let f: *mut AnyObject = msg_send![f, initWithDisplay: display, excludingApplications: apps, exceptingWindows: windows];
                let f = Retained::from_raw(f).ok_or("The screen couldn’t be recorded.")?;

                let c: *mut AnyObject = msg_send![config, new];
                let c = Retained::from_raw(c).ok_or("The screen couldn’t be recorded.")?;
                let (a, s) = (place.area, place.scale);
                let area = Rect { at: Point { x: a.x as f64 / s, y: a.y as f64 / s }, size: Size { w: a.width as f64 / s, h: a.height as f64 / s } };
                let _: () = msg_send![&*c, setSourceRect: area];
                let _: () = msg_send![&*c, setWidth: size.0 as usize];
                let _: () = msg_send![&*c, setHeight: size.1 as usize];
                let _: () = msg_send![&*c, setMinimumFrameInterval: at(1.0 / FPS as f64)];
                let _: () = msg_send![&*c, setPixelFormat: BGRA];
                let _: () = msg_send![&*c, setShowsCursor: Bool::YES];
                let _: () = msg_send![&*c, setQueueDepth: 6isize];

                let st: *mut AnyObject = msg_send![stream, alloc];
                let st: *mut AnyObject = msg_send![st, initWithFilter: &*f, configuration: &*c, delegate: null::<AnyObject>()];
                let st = Retained::from_raw(st).ok_or("The screen couldn’t be recorded.")?;
                let out = Retained::from_raw(output()).ok_or("The screen couldn’t be recorded.")?;
                let queue = Retained::from_raw(dispatch_queue_create(c"tinynotes.clip".as_ptr(), null()));
                let mut error: *mut AnyObject = null_mut();
                let ok: Bool = msg_send![&*st, addStreamOutput: &*out, type: 0isize, sampleHandlerQueue: queue.as_deref(), error: &mut error];
                if !ok.as_bool() { return Err(format!("The screen couldn’t be recorded: {}", reason(error))); }
                wait(10, |done| { let _: () = msg_send![&*st, startCaptureWithCompletionHandler: done]; }).map_err(|e| format!("The screen couldn’t be recorded: {e}"))?;
                Ok(Screen { stream: st, _output: out })
            })
        }
        pub fn frame(&mut self) -> Res<Option<Frame>> { Ok(newest().clone()) }
    }
    impl Drop for Screen {
        fn drop(&mut self) {
            let _ = wait(3, |done| unsafe { let _: () = msg_send![&*self.stream, stopCaptureWithCompletionHandler: done]; });
            *newest() = None;
        }
    }

    pub struct Writer { writer: Retained<AnyObject>, input: Retained<AnyObject>, adaptor: Retained<AnyObject>, last: Option<Frame>, at: f64 }

    impl Writer {
        pub fn open(file: &Path, size: (u32, u32)) -> Res<Writer> {
            autoreleasepool(|_| unsafe {
                let number = |n: u32| -> *mut AnyObject { msg_send![class!(NSNumber), numberWithUnsignedInt: n] };
                let dict = || -> *mut AnyObject { msg_send![class!(NSMutableDictionary), dictionary] };
                let set = |d: *mut AnyObject, k: *const AnyObject, v: *const AnyObject| { let _: () = msg_send![d, setObject: v, forKey: k]; };
                let path = std::ffi::CString::new(file.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
                let path: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: path.as_ptr()];
                let url: *mut AnyObject = msg_send![class!(NSURL), fileURLWithPath: path];
                let mut error: *mut AnyObject = null_mut();
                let w: *mut AnyObject = msg_send![class!(AVAssetWriter), alloc];
                let w: *mut AnyObject = msg_send![w, initWithURL: url, fileType: AVFileTypeMPEG4, error: &mut error];
                let writer = Retained::from_raw(w).ok_or_else(|| format!("The clip couldn’t be recorded: {}", reason(error)))?;
                let (settings, rate) = (dict(), dict());
                set(rate, AVVideoAverageBitRateKey, number(bitrate(size.0, size.1)));
                set(settings, AVVideoCodecKey, AVVideoCodecTypeH264);
                set(settings, AVVideoWidthKey, number(size.0));
                set(settings, AVVideoHeightKey, number(size.1));
                set(settings, AVVideoCompressionPropertiesKey, rate);
                let input: *mut AnyObject = msg_send![class!(AVAssetWriterInput), assetWriterInputWithMediaType: AVMediaTypeVideo, outputSettings: settings];
                let input = Retained::retain(input).ok_or("The clip couldn’t be recorded.")?;
                let _: () = msg_send![&*input, setExpectsMediaDataInRealTime: Bool::YES];
                let adaptor: *mut AnyObject = msg_send![class!(AVAssetWriterInputPixelBufferAdaptor), assetWriterInputPixelBufferAdaptorWithAssetWriterInput: &*input, sourcePixelBufferAttributes: null::<AnyObject>()];
                let adaptor = Retained::retain(adaptor).ok_or("The clip couldn’t be recorded.")?;
                let _: () = msg_send![&*writer, setShouldOptimizeForNetworkUse: Bool::YES];
                let _: () = msg_send![&*writer, addInput: &*input];
                let ok: Bool = msg_send![&*writer, startWriting];
                if !ok.as_bool() { return Err(format!("The clip couldn’t be recorded: {}", reason(msg_send![&*writer, error]))); }
                let _: () = msg_send![&*writer, startSessionAtSourceTime: at(0.0)];
                Ok(Writer { writer, input, adaptor, last: None, at: -1.0 })
            })
        }
        pub fn push(&mut self, f: &Frame, t: f64) -> Res<()> {
            // The same picture again only now and then: it shows until the next one anyway.
            if self.last.as_ref().is_some_and(|l| l.0 == f.0) && t - self.at < 0.5 { return Ok(()); }
            autoreleasepool(|_| unsafe {
                let ready: Bool = msg_send![&*self.input, isReadyForMoreMediaData];
                if !ready.as_bool() { return Ok(()); } // this one is left out
                let ok: Bool = msg_send![&*self.adaptor, appendPixelBuffer: f.0, withPresentationTime: at(t)];
                if !ok.as_bool() { return Err(format!("The clip couldn’t be recorded: {}", reason(msg_send![&*self.writer, error]))); }
                (self.last, self.at) = (Some(f.clone()), t); // kept, so its memory can't come back as another picture
                Ok(())
            })
        }
        pub fn finish(self, t: f64) -> Res<()> {
            autoreleasepool(|_| unsafe {
                let _: () = msg_send![&*self.input, markAsFinished];
                let _: () = msg_send![&*self.writer, endSessionAtSourceTime: at(t)];
                let (tx, rx) = channel();
                let done = block2::RcBlock::new(move || { let _ = tx.send(()); });
                let _: () = msg_send![&*self.writer, finishWritingWithCompletionHandler: &*done];
                let _ = rx.recv_timeout(Duration::from_secs(60));
                const COMPLETED: isize = 2;
                let status: isize = msg_send![&*self.writer, status];
                if status == COMPLETED { Ok(()) } else { Err(format!("The clip couldn’t be saved: {}", reason(msg_send![&*self.writer, error]))) }
            })
        }
    }

    #[cfg(test)]
    pub fn with_pixels<R>((w, h): (u32, u32), pixels: &[u8], f: impl FnOnce(&Frame) -> R) -> R {
        extern "C" {
            fn CVPixelBufferCreate(a: *const c_void, w: usize, h: usize, format: u32, attrs: *const c_void, out: *mut *mut CVBuffer) -> i32;
            fn CVPixelBufferLockBaseAddress(b: *mut CVBuffer, flags: u64) -> i32;
            fn CVPixelBufferUnlockBaseAddress(b: *mut CVBuffer, flags: u64) -> i32;
            fn CVPixelBufferGetBaseAddress(b: *mut CVBuffer) -> *mut u8;
            fn CVPixelBufferGetBytesPerRow(b: *mut CVBuffer) -> usize;
        }
        let mut b = null_mut();
        unsafe {
            assert_eq!(CVPixelBufferCreate(null(), w as usize, h as usize, BGRA, null(), &mut b), 0);
            CVPixelBufferLockBaseAddress(b, 0);
            let (to, stride, row) = (CVPixelBufferGetBaseAddress(b), CVPixelBufferGetBytesPerRow(b), w as usize * 4);
            for y in 0..h as usize { std::ptr::copy_nonoverlapping(pixels[y * row..].as_ptr(), to.add(y * stride), row); }
            CVPixelBufferUnlockBaseAddress(b, 0);
        }
        f(&Frame(b))
    }
}

#[cfg(target_os = "linux")]
mod system {
    use super::*;
    use std::io::Write;
    use std::process::{Child, Command, Stdio};

    pub struct Frame<'a>(pub &'a [u8]);

    pub struct Screen { place: Place, size: (u32, u32), pixels: Vec<u8> }
    impl Screen {
        pub fn open(place: &Place, size: (u32, u32), _show: &[isize]) -> Res<Screen> {
            crate::screen::allowed()?;
            Ok(Screen { place: *place, size, pixels: Vec::new() })
        }
        /// Read by GTK, which works on its own thread only. The pointer isn't in it.
        pub fn frame(&mut self) -> Res<Option<Frame<'_>>> {
            let (p, (w, h)) = (self.place, self.size);
            let (tx, rx) = std::sync::mpsc::channel();
            gtk::glib::idle_add_once(move || { let _ = tx.send(crate::screen::read_area(&p, w, h)); });
            match rx.recv_timeout(Duration::from_secs(2)) { Ok(Some(x)) => self.pixels = x, _ => return Ok(None) }
            Ok(Some(Frame(&self.pixels)))
        }
    }

    pub struct Writer { ffmpeg: Child, frames: u64 }
    impl Writer {
        pub fn open(file: &Path, (w, h): (u32, u32)) -> Res<Writer> {
            let ffmpeg = Command::new("ffmpeg").args(["-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr0", "-video_size", &format!("{w}x{h}"), "-framerate", &FPS.to_string(), "-i", "-"])
                .args(["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-maxrate", &bitrate(w, h).to_string(), "-bufsize", "8M", "-movflags", "+faststart"]).arg(file)
                .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|_| "Install ffmpeg to record clips.")?;
            Ok(Writer { ffmpeg, frames: 0 })
        }
        pub fn push(&mut self, f: &Frame, t: f64) -> Res<()> {
            let Some(to) = self.ffmpeg.stdin.as_mut() else { return Ok(()) };
            while self.frames <= (t * FPS as f64) as u64 {
                to.write_all(f.0).map_err(|e| format!("The clip couldn’t be recorded: {e}"))?;
                self.frames += 1;
            }
            Ok(())
        }
        pub fn finish(mut self, _t: f64) -> Res<()> {
            drop(self.ffmpeg.stdin.take());
            if self.ffmpeg.wait().is_ok_and(|s| s.success()) { Ok(()) } else { Err("The clip couldn’t be saved.".into()) }
        }
    }

    #[cfg(test)]
    pub fn with_pixels<R>(_size: (u32, u32), pixels: &[u8], f: impl FnOnce(&Frame) -> R) -> R { f(&Frame(pixels)) }
}

use system::*;
#[cfg(windows)]
pub use system::Mf;

#[cfg(test)]
mod tests {
    use super::*;

    fn area(width: u32, height: u32) -> Area { Area { x: 0, y: 0, width, height } }

    /// Where the clips go, for `scripts/check-clips.py` to look at.
    fn out(name: &str) -> std::path::PathBuf {
        let dir = std::env::var_os("TINYNOTES_CLIPS").map_or_else(std::env::temp_dir, Into::into);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(format!("{name}-{}.mp4", std::process::id()))
    }

    /// Menus, tooltips and app windows can be see-through ones, which Windows once left out of copies.
    #[cfg(windows)]
    #[test]
    #[ignore = "reads the screen"]
    fn see_through_windows_are_in_the_picture() {
        use windows::core::w;
        use windows::Win32::Foundation::COLORREF;
        use windows::Win32::UI::WindowsAndMessaging::*;
        let area = Area { x: 300, y: 300, width: 40, height: 40 };
        let place = Place { x: 0, y: 0, width: 1024, height: 768, scale: 1.0, area };
        unsafe {
            let win = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED, w!("STATIC"), w!(""), WS_POPUP | WS_VISIBLE, 200, 200, 300, 300, None, None, None, None).unwrap();
            let average = |alpha: u8| {
                SetLayeredWindowAttributes(win, COLORREF(0), alpha, LWA_ALPHA).unwrap();
                let end = Instant::now() + Duration::from_millis(700);
                while Instant::now() < end {
                    let mut m = MSG::default();
                    while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() { DispatchMessageW(&m); }
                    std::thread::sleep(Duration::from_millis(10));
                }
                let mut s = system::Screen::open(&place, (40, 40), &[]).unwrap();
                let f = s.frame().unwrap().unwrap();
                f.0.iter().map(|b| *b as u64).sum::<u64>() / f.0.len() as u64
            };
            let (gone, there) = (average(0), average(255));
            println!("without the window {gone}, with it {there}");
            assert!(gone.abs_diff(there) > 20);
            let _ = DestroyWindow(win);
        }
    }

    #[test]
    fn sizes_are_even_and_within_bounds() {
        assert_eq!(size(area(801, 601)), (800, 600));
        assert_eq!(size(area(3840, 2160)), (2560, 1440));
        assert_eq!(size(area(20, 30)), (128, 192));
        assert_eq!(size(area(5000, 10)), (2560, 4));
        let (w, h) = size(area(4000, 4000));
        assert!(w * h <= 3_700_000 && w == h);
    }

    /// Needs the system's encoder. `cargo test film -- --ignored`
    #[test]
    #[ignore]
    fn encodes_the_right_way_up_and_in_time() {
        let size @ (w, h) = (640, 360);
        // Red, green over blue, white; a black column moves along.
        let picture = |n: u32| (0..h).flat_map(|y| (0..w).flat_map(move |x| match (x / 8 == n, x < w / 2, y < h / 2) {
            (true, ..) => [0u8, 0, 0, 255], (_, true, true) => [0, 0, 255, 255], (_, false, true) => [0, 255, 0, 255], (_, true, false) => [255, 0, 0, 255], _ => [255, 255, 255, 255],
        })).collect::<Vec<u8>>();
        let mut writer = Writer::open(&out("encoded"), size).unwrap();
        for n in 0..60 { with_pixels(size, &picture(n), |f| writer.push(f, n as f64 / FPS as f64)).unwrap(); std::thread::sleep(Duration::from_millis(15)); }
        writer.finish(2.0).unwrap();
    }

    /// Needs a screen, and on macOS permission to record it. The recording pauses in the middle.
    #[cfg(not(target_os = "linux"))]
    #[test]
    #[ignore]
    fn records_the_screen_in_the_recordings_time() {
        let (_tx, rx) = std::sync::mpsc::channel();
        let start = Instant::now();
        let time = move || match start.elapsed().as_secs_f64() {
            t if t < 2.0 => Some((10.0 + t, true)),
            t if t < 3.0 => Some((12.0, false)),
            t if t < 4.5 => Some((9.0 + t, true)),
            _ => None,
        };
        let place = Place { x: 0, y: 0, width: 1024, height: 768, scale: 1.0, area: Area { x: 100, y: 100, width: 501, height: 301 } };
        let file = out("screen");
        let (made, result) = run(place, &file, &[], &rx, time);
        result.unwrap();
        let made = made.unwrap();
        println!("{made:?}");
        std::fs::write(file.with_extension("txt"), made.secs.to_string()).unwrap(); // for scripts/check-clips.py
        assert!((10.0..12.0).contains(&made.t) && (made.t + made.secs - 13.5).abs() < 0.4, "{made:?}");
    }
}
