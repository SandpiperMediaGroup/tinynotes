//! Makes a recording's file: AAC in .m4a by each system's own encoder, so nothing has to be licensed
//! or shipped: AudioToolbox on macOS, Media Foundation on Windows. Linux uses `ffmpeg` if it's
//! installed. Where there's no encoder (Windows N comes without one) the file is a WAV instead, which
//! is larger and plays everywhere.
use crate::library::Res;
use std::fs::{self, File};
use std::io::{BufWriter, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Mutex;

/// Bits per second. The least that Windows' encoder makes is more than speech needs.
const BITRATE: u32 = if cfg!(windows) { 96_000 } else { 64_000 };

/// The rates every encoder takes, or the nearest one to `mic`.
pub fn rate_for(mic: u32) -> u32 { if mic % 11025 == 0 { 44100 } else { 48000 } }

/// What a new recording's file is called, found out by encoding a moment of silence.
pub fn extension() -> &'static str {
    static WORKS: Mutex<bool> = Mutex::new(false);
    let mut works = WORKS.lock().unwrap_or_else(|e| e.into_inner());
    if !*works {
        let file = std::env::temp_dir().join(format!("tinynotes-{}.m4a", std::process::id()));
        // On a thread of its own, which Windows sets up for the encoder.
        let tried = file.clone();
        *works = std::thread::spawn(move || {
            let mut e = Encoder::open(&tried, "m4a", 48000)?;
            e.push(&[0; 48000])?;
            e.finish()?;
            secs(&tried, "m4a")
        }).join().is_ok_and(|r| r.is_ok_and(|s| (s - 1.0).abs() < 0.2));
        let _ = fs::remove_file(file);
    }
    if *works { "m4a" } else { "wav" }
}

/// Takes one channel of 16-bit samples.
pub enum Encoder { Wav(hound::WavWriter<BufWriter<File>>), Aac(system::Aac) }

fn failed(e: impl std::fmt::Display) -> String { format!("Couldn’t make the audio file: {e}") }

impl Encoder {
    /// `kind` is the finished file's extension; `file` may be called something else until then.
    pub fn open(file: &Path, kind: &str, rate: u32) -> Res<Encoder> {
        match kind {
            "m4a" => system::Aac::open(file, rate).map(Encoder::Aac).map_err(failed),
            "wav" => {
                let spec = hound::WavSpec { channels: 1, sample_rate: rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
                hound::WavWriter::create(file, spec).map(Encoder::Wav).map_err(failed)
            }
            _ => Err(failed(format!("TinyNotes doesn’t make .{kind} files."))),
        }
    }
    pub fn push(&mut self, x: &[i16]) -> Res<()> {
        match self {
            Encoder::Wav(w) => x.iter().try_for_each(|v| w.write_sample(*v)).map_err(failed),
            Encoder::Aac(a) => a.push(x).map_err(failed),
        }
    }
    pub fn finish(self) -> Res<()> {
        match self {
            Encoder::Wav(w) => w.finalize().map_err(failed),
            Encoder::Aac(a) => a.finish().map_err(failed),
        }
    }
}

/// How long a file of ours is. An error if it's damaged or cut off.
pub fn secs(file: &Path, kind: &str) -> Res<f64> {
    if kind != "wav" { return m4a_secs(file).map_err(|e| e.to_string())?.ok_or("The audio file is damaged.".into()); }
    let r = hound::WavReader::open(file).map_err(|e| e.to_string())?;
    let (n, spec) = (r.duration(), r.spec());
    if fs::metadata(file).map_err(|e| e.to_string())?.len() < n as u64 * spec.channels as u64 * 2 { return Err("The audio file is cut off.".into()); }
    Ok(n as f64 / spec.sample_rate as f64)
}

/// An MP4 file is a row of boxes that must end exactly where the file does. `moov` has the length,
/// and the size of every piece of sound, which `mdat` must have room for.
fn m4a_secs(file: &Path) -> std::io::Result<Option<f64>> {
    let mut f = File::open(file)?;
    let (end, mut at, mut sound, mut moov) = (f.metadata()?.len(), 0u64, 0u64, Vec::new());
    while at < end {
        let mut h = [0u8; 16];
        f.seek(SeekFrom::Start(at))?;
        if end - at < 8 { return Ok(None); }
        f.read_exact(&mut h[..8])?;
        let (mut size, mut head) = (u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64, 8);
        if size == 1 {
            if end - at < 16 { return Ok(None); }
            f.read_exact(&mut h[8..])?;
            (size, head) = (u64::from_be_bytes(h[8..].try_into().unwrap_or_default()), 16);
        }
        if size < head || size > end - at { return Ok(None); }
        match &h[4..8] {
            b"mdat" => sound += size - head,
            b"moov" => { moov = vec![0; (size - head) as usize]; f.read_exact(&mut moov)?; }
            _ => {}
        }
        at += size;
    }
    Ok((|| {
        let media = inside(inside(inside(&moov, b"trak")?, b"mdia")?, b"minf").and_then(|b| inside(b, b"stbl")).and_then(|b| inside(b, b"stsz"))?;
        let n = |b: &[u8], i: usize| Some(u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?) as u64);
        let (each, count) = (n(media, 4)?, n(media, 8)?);
        let needed = if each > 0 { each * count } else { (0..count as usize).map(|i| n(media, 12 + i * 4)).sum::<Option<u64>>()? };
        if needed == 0 || needed > sound { return None; }
        let head = inside(inside(inside(&moov, b"trak")?, b"mdia")?, b"mdhd")?;
        let (scale, length) = if *head.first()? == 1 { (n(head, 20)?, n(head, 24)? << 32 | n(head, 28)?) } else { (n(head, 12)?, n(head, 16)?) };
        (scale > 0).then(|| length as f64 / scale as f64)
    })())
}

/// What the first box called `name` holds.
fn inside<'a>(mut b: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    while b.len() >= 8 {
        let size = u32::from_be_bytes(b[..4].try_into().ok()?) as usize;
        if size < 8 || size > b.len() { return None; }
        if &b[4..8] == name { return Some(&b[8..size]); }
        b = &b[size..];
    }
    None
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    #[repr(C)]
    struct Format { rate: f64, id: u32, flags: u32, packet_bytes: u32, packet_frames: u32, frame_bytes: u32, channels: u32, bits: u32, reserved: u32 }
    /// An AudioBufferList with one buffer in it, which starts at 8 because it holds a pointer.
    #[repr(C)]
    struct List { count: u32, _gap: u32, channels: u32, bytes: u32, data: *const c_void }

    #[link(name = "AudioToolbox", kind = "framework")]
    extern "C" {
        fn ExtAudioFileCreateWithURL(url: *const c_void, kind: u32, format: *const Format, layout: *const c_void, flags: u32, out: *mut *mut c_void) -> i32;
        fn ExtAudioFileSetProperty(f: *mut c_void, id: u32, size: u32, data: *const c_void) -> i32;
        fn ExtAudioFileGetProperty(f: *mut c_void, id: u32, size: *mut u32, data: *mut c_void) -> i32;
        fn ExtAudioFileWrite(f: *mut c_void, frames: u32, data: *const List) -> i32;
        fn ExtAudioFileDispose(f: *mut c_void) -> i32;
        fn AudioConverterSetProperty(c: *mut c_void, id: u32, size: u32, data: *const c_void) -> i32;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFURLCreateFromFileSystemRepresentation(a: *const c_void, path: *const u8, len: isize, folder: u8) -> *const c_void;
        fn CFRelease(x: *const c_void);
    }
    const fn code(c: &[u8; 4]) -> u32 { u32::from_be_bytes(*c) }
    fn ok(status: i32) -> Res<()> { if status == 0 { Ok(()) } else { Err(format!("AudioToolbox error {status}")) } }

    pub struct Aac(*mut c_void);

    impl Aac {
        pub fn open(file: &Path, rate: u32) -> Res<Aac> {
            use std::os::unix::ffi::OsStrExt;
            let path = file.as_os_str().as_bytes();
            let aac = Format { rate: rate as f64, id: code(b"aac "), flags: 0, packet_bytes: 0, packet_frames: 0, frame_bytes: 0, channels: 1, bits: 0, reserved: 0 };
            const WHOLE_NUMBERS_PACKED: u32 = 4 | 8;
            let pcm = Format { rate: rate as f64, id: code(b"lpcm"), flags: WHOLE_NUMBERS_PACKED, packet_bytes: 2, packet_frames: 1, frame_bytes: 2, channels: 1, bits: 16, reserved: 0 };
            unsafe {
                let url = CFURLCreateFromFileSystemRepresentation(null(), path.as_ptr(), path.len() as isize, 0);
                if url.is_null() { return Err("its path can’t be used".into()); }
                let mut f = null_mut();
                const ERASE: u32 = 1;
                let made = ExtAudioFileCreateWithURL(url, code(b"m4af"), &aac, null(), ERASE, &mut f);
                CFRelease(url);
                ok(made)?;
                let a = Aac(f);
                ok(ExtAudioFileSetProperty(f, code(b"cfmt"), size_of::<Format>() as u32, (&pcm as *const Format).cast()))?;
                let (mut converter, mut size) = (null_mut::<c_void>(), size_of::<*mut c_void>() as u32);
                ok(ExtAudioFileGetProperty(f, code(b"acnv"), &mut size, (&mut converter as *mut *mut c_void).cast()))?;
                ok(AudioConverterSetProperty(converter, code(b"brat"), 4, (&BITRATE as *const u32).cast()))?;
                // Tells the file that its converter was changed.
                let changed = null::<c_void>();
                ok(ExtAudioFileSetProperty(f, code(b"accf"), size_of::<*const c_void>() as u32, (&changed as *const *const c_void).cast()))?;
                Ok(a)
            }
        }
        pub fn push(&mut self, x: &[i16]) -> Res<()> {
            let list = List { count: 1, _gap: 0, channels: 1, bytes: size_of_val(x) as u32, data: x.as_ptr().cast() };
            ok(unsafe { ExtAudioFileWrite(self.0, x.len() as u32, &list) })
        }
        /// The end of the sound and the file's index are written only here, so its answer counts.
        pub fn finish(mut self) -> Res<()> { ok(unsafe { ExtAudioFileDispose(std::mem::replace(&mut self.0, null_mut())) }) }
    }
    impl Drop for Aac {
        fn drop(&mut self) { if !self.0.is_null() { unsafe { ExtAudioFileDispose(self.0); } } }
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use crate::film::Mf;
    use windows::core::GUID;
    use windows::Win32::Media::MediaFoundation::*;

    pub struct Aac { writer: IMFSinkWriter, mf: Mf, stream: u32, rate: u32, frames: u64 }

    impl Aac {
        pub fn open(file: &Path, rate: u32) -> Res<Aac> {
            unsafe {
                let mf = Mf::open()?;
                let writer = mf.sink(file, false)?;
                let sound = |kind: &GUID, bytes: u32| {
                    let t = mf.empty_type()?;
                    (|| {
                        t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
                        t.SetGUID(&MF_MT_SUBTYPE, kind)?;
                        t.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
                        t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, rate)?;
                        t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 1)?;
                        t.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, bytes)
                    })().map_err(|e: windows::core::Error| e.message())?;
                    Ok::<_, String>(t)
                };
                let (out, into) = (sound(&MFAudioFormat_AAC, BITRATE / 8)?, sound(&MFAudioFormat_PCM, rate * 2)?);
                let stream = (|| {
                    into.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 2)?;
                    let stream = writer.AddStream(&out)?;
                    writer.SetInputMediaType(stream, &into, None)?;
                    writer.BeginWriting()?;
                    Ok(stream)
                })().map_err(|e: windows::core::Error| e.message())?;
                Ok(Aac { writer, mf, stream, rate, frames: 0 })
            }
        }
        pub fn push(&mut self, x: &[i16]) -> Res<()> {
            if x.is_empty() { return Ok(()); }
            let time = |frames: u64| (frames * 10_000_000 / self.rate as u64) as i64;
            let (from, to) = (time(self.frames), time(self.frames + x.len() as u64));
            unsafe {
                let sample = self.mf.sample(std::slice::from_raw_parts(x.as_ptr().cast(), size_of_val(x)), from, to - from)?;
                self.writer.WriteSample(self.stream, &sample).map_err(|e| e.message())?;
            }
            self.frames += x.len() as u64;
            Ok(())
        }
        pub fn finish(self) -> Res<()> { unsafe { self.writer.Finalize() }.map_err(|e| e.message()) }
    }
}

#[cfg(target_os = "linux")]
mod system {
    use super::*;
    use std::io::Write;
    use std::process::{Child, Command, Stdio};

    pub struct Aac(Child);

    impl Aac {
        pub fn open(file: &Path, rate: u32) -> Res<Aac> {
            Command::new("ffmpeg").args(["-loglevel", "error", "-y", "-f", "s16le", "-ar", &rate.to_string(), "-ac", "1", "-i", "-"])
                .args(["-c:a", "aac", "-b:a", &BITRATE.to_string(), "-movflags", "+faststart", "-f", "mp4"]).arg(file)
                .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(Aac).map_err(|e| format!("ffmpeg didn’t start: {e}"))
        }
        pub fn push(&mut self, x: &[i16]) -> Res<()> {
            let bytes: Vec<u8> = x.iter().flat_map(|v| v.to_le_bytes()).collect();
            self.0.stdin.as_mut().map_or(Ok(()), |to| to.write_all(&bytes)).map_err(|e| e.to_string())
        }
        pub fn finish(mut self) -> Res<()> {
            drop(self.0.stdin.take());
            if self.0.wait().is_ok_and(|s| s.success()) { Ok(()) } else { Err("ffmpeg stopped".into()) }
        }
    }
    impl Drop for Aac {
        fn drop(&mut self) { drop(self.0.stdin.take()); let _ = self.0.wait(); }
    }
}
