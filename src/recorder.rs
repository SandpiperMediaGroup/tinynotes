//! `tinynotes record <session folder>`: the microphone, in a process of its own so that nothing that
//! happens to the window can end a recording.
//!
//! The sound goes to WAV files in the session folder, forced to disk every second. On Stop they
//! become one MP3 beside the note, and only once that file has been checked are they deleted. If
//! TinyNotes itself goes away, recording stops and the session folder stays as it is; so does one
//! whose recorder was killed. `tinynotes record <folder> --finish` turns what's there into the MP3
//! the next time TinyNotes starts (see `recording`).
//!
//! A recording's time counts the samples kept. Pauses and a lost microphone take up none.
use crate::library::Res;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Far below the 4 GB a WAV file can hold.
const MAX_BYTES: u64 = 2_000_000_000;
/// No sound data at all for this long means the microphone is gone, whatever it reports.
const STALL: Duration = Duration::from_millis(2500);
/// A muted microphone still sends samples, just nothing above about -66 dB.
const SILENCE: f32 = 0.0005;
const SILENT_AFTER: Duration = Duration::from_secs(10);
/// With no TinyNotes connected for this long, it crashed or was killed, and recording stops. Long
/// enough for it to connect at the start, and again if only the connection broke.
const ALONE: Duration = Duration::from_secs(3);
/// How long a new connection has to say the token.
const HELLO: Duration = Duration::from_millis(if cfg!(test) { 500 } else { 5000 });
const BITRATE: u64 = 64_000;
const PEAKS: usize = 160;

/// `session.json`: what the window asked for.
#[derive(Clone, Serialize, Deserialize)]
pub struct Plan {
    pub library: PathBuf,
    /// The note it was started in, for messages after a crash.
    pub note: String,
    /// The finished file, relative to the library.
    pub file: String,
    pub mic: Option<String>,
}

impl Plan {
    pub fn read(dir: &Path) -> Res<Plan> {
        let s = fs::read(dir.join("session.json")).map_err(|e| e.to_string())?;
        serde_json::from_slice(&s).map_err(|e| e.to_string())
    }
}

/// `live.json`: how to reach a running recorder.
#[derive(Serialize, Deserialize)]
pub struct Address { pub port: u16, pub token: String }

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Starting,
    Recording,
    Paused,
    Saving,
    /// The file is in the notes folder.
    Done,
    /// The microphone never opened, so there is nothing to keep.
    Failed,
    /// The file couldn't be made. The sound stays in the session folder for another try.
    Kept,
}

// ---- recording ----

/// Written by the audio callback, read by everyone else.
struct Live {
    /// The recording's time when this microphone was opened.
    base: f64,
    rate: u32,
    frames: AtomicU64,
    /// Milliseconds since the session began: the newest data, and the newest that wasn't silence.
    data_ms: AtomicU64,
    sound_ms: AtomicU64,
    peak: AtomicU32,
}

pub struct Session {
    dir: PathBuf,
    origin: Instant,
    stage: Mutex<Stage>,
    paused: AtomicBool,
    /// Stopped because TinyNotes went away.
    left: AtomicBool,
    live: Mutex<Option<Arc<Live>>>,
    problem: Mutex<String>,
    /// The finished file's length.
    made: Mutex<Option<f64>>,
    ctl: Sender<bool>, // true = stop, false = look at the microphone now
}

/// One opened microphone. Dropping `stream` ends its callbacks.
struct Source {
    stream: Option<Box<dyn std::any::Any>>,
    channels: u16,
    rx: Receiver<Vec<f32>>,
    live: Arc<Live>,
    lost: Arc<AtomicBool>,
}

impl Session {
    fn new(dir: &Path) -> (Arc<Self>, Receiver<bool>) {
        let (ctl, rx) = channel();
        (Arc::new(Session {
            dir: dir.to_path_buf(), origin: Instant::now(), stage: Mutex::new(Stage::Starting), paused: AtomicBool::new(false), left: AtomicBool::new(false),
            live: Mutex::default(), problem: Mutex::default(), made: Mutex::default(), ctl,
        }), rx)
    }
    fn ms(&self) -> u64 { self.origin.elapsed().as_millis() as u64 }
    fn stage(&self) -> Stage { *self.stage.lock().unwrap() }
    fn set(&self, stage: Stage) { *self.stage.lock().unwrap() = stage; }

    /// Seconds recorded so far.
    pub fn time(&self) -> f64 {
        if let Some(secs) = *self.made.lock().unwrap() { return secs; }
        self.live.lock().unwrap().as_ref().map_or(0.0, |l| l.base + l.frames.load(SeqCst) as f64 / l.rate as f64)
    }
    fn pause(&self, on: bool) {
        self.paused.store(on, SeqCst);
        // Quiet from before the pause doesn't count afterwards.
        if let Some(l) = self.live.lock().unwrap().as_ref() { l.sound_ms.store(self.ms(), SeqCst); }
    }
    fn stop(&self) { let _ = self.ctl.send(true); }

    pub fn status(&self) -> Value {
        let paused = self.paused.load(SeqCst);
        let stage = match self.stage() { Stage::Recording if paused => Stage::Paused, s => s };
        let live = self.live.lock().unwrap().clone();
        let level = live.as_ref().map_or(0.0, |l| f32::from_bits(l.peak.swap(0, SeqCst)));
        let silent = stage == Stage::Recording && live.is_some_and(|l| self.ms().saturating_sub(l.sound_ms.load(SeqCst)) > SILENT_AFTER.as_millis() as u64);
        json!({ "state": stage, "t": self.time(), "level": level, "silent": silent, "error": *self.problem.lock().unwrap() })
    }

    fn event(&self, mut e: Value) -> std::io::Result<()> {
        e["at"] = json!(crate::library::now_ms());
        let mut f = OpenOptions::new().create(true).append(true).open(self.dir.join("events.jsonl"))?;
        f.write_all(format!("{e}\n").as_bytes())?;
        f.sync_data()
    }
    fn trouble(&self, text: &str, detail: &str) {
        let mut p = self.problem.lock().unwrap();
        if *p == text { return; }
        *p = text.to_string();
        drop(p);
        let _ = self.event(json!({ "type": "problem", "t": self.time(), "message": text, "detail": detail }));
    }
}

const LOST: &str = "Microphone disconnected. Waiting for it to come back.";
const UNSAVED: &str = "Audio isn’t being saved. The disk may be full.";

/// A source, and the callback that feeds it. The callback only queues; it never touches the disk.
fn source(s: &Arc<Session>, rate: u32, channels: u16) -> (Source, impl FnMut(Vec<f32>) + Send + 'static) {
    let (tx, rx) = channel();
    let now = s.ms();
    let live = Arc::new(Live { base: s.time(), rate, frames: AtomicU64::new(0), data_ms: AtomicU64::new(now), sound_ms: AtomicU64::new(now), peak: AtomicU32::new(0) });
    let src = Source { stream: None, channels, rx, live: live.clone(), lost: Arc::default() };
    let s = s.clone();
    let callback = move |data: Vec<f32>| {
        let now = s.ms();
        live.data_ms.store(now, SeqCst);
        if s.paused.load(SeqCst) { return; }
        let peak = data.iter().fold(0f32, |m, v| m.max(v.abs()));
        live.peak.store(peak.max(f32::from_bits(live.peak.load(SeqCst))).to_bits(), SeqCst);
        if peak > SILENCE { live.sound_ms.store(now, SeqCst); }
        live.frames.fetch_add(data.len() as u64 / channels as u64, SeqCst);
        let _ = tx.send(data);
    };
    (src, callback)
}

/// Every microphone as (id, name).
pub fn mics() -> Vec<(String, String)> {
    let found = cpal::default_host().input_devices().map(|d| d.collect::<Vec<_>>()).unwrap_or_default();
    found.iter().filter_map(|d| Some((d.id().ok()?.to_string(), d.description().ok()?.name().to_string()))).collect()
}

pub const NOT_ALLOWED: &str = if cfg!(target_os = "macos") {
    "TinyNotes can’t use the microphone. Allow it in System Settings under Privacy & Security, Microphone."
} else {
    "TinyNotes can’t use the microphone. Allow it in Windows Settings under Privacy, Microphone."
};

fn refused(e: cpal::Error) -> String {
    // Windows calls it E_ACCESSDENIED, which cpal passes on as text.
    let denied = e.kind() == cpal::ErrorKind::PermissionDenied || (cfg!(windows) && format!("{e:?}").contains("0x80070005"));
    if denied { NOT_ALLOWED.into() } else { format!("The microphone couldn’t be opened: {e}") }
}

/// Opens the chosen microphone, or the system's default one if that is missing.
fn open_mic(s: &Arc<Session>, chosen: Option<&str>) -> Res<Source> {
    let host = cpal::default_host();
    let device = chosen.and_then(|id| host.device_by_id(&id.parse().ok()?)).or_else(|| host.default_input_device());
    let device = device.ok_or("No microphone was found.")?;
    let supported = device.default_input_config().map_err(refused)?;
    #[allow(unused_mut)]
    let (format, mut config) = (supported.sample_format(), supported.config());
    // Linux sound servers hand over a second or more at a time unless asked not to, which a pause would lose.
    #[cfg(target_os = "linux")]
    if matches!(supported.buffer_size(), cpal::SupportedBufferSize::Range { min, max } if (*min..=*max).contains(&2048)) {
        config.buffer_size = cpal::BufferSize::Fixed(2048);
    }
    let (mut src, feed) = source(s, config.sample_rate, config.channels);
    let (lost, wake) = (src.lost.clone(), s.ctl.clone());
    let failed = move |e: cpal::Error| {
        if !matches!(e.kind(), cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied) {
            lost.store(true, SeqCst);
            let _ = wake.send(false);
        }
    };
    use cpal::SampleFormat as F;
    let stream = match format {
        F::I16 => stream::<i16>(&device, config, feed, failed),
        F::U16 => stream::<u16>(&device, config, feed, failed),
        F::I32 => stream::<i32>(&device, config, feed, failed),
        F::F32 => stream::<f32>(&device, config, feed, failed),
        other => return Err(format!("This microphone sends {other} samples, which TinyNotes can’t record.")),
    }.map_err(refused)?;
    stream.play().map_err(refused)?;
    src.stream = Some(Box::new(stream));
    Ok(src)
}

fn stream<T: cpal::SizedSample>(device: &cpal::Device, config: cpal::StreamConfig, mut feed: impl FnMut(Vec<f32>) + Send + 'static, failed: impl FnMut(cpal::Error) + Send + 'static) -> Result<cpal::Stream, cpal::Error>
where f32: cpal::FromSample<T> {
    device.build_input_stream(config, move |d: &[T], _: &_| feed(d.iter().map(|v| cpal::Sample::from_sample(*v)).collect()), failed, None)
}

struct Wav { out: hound::WavWriter<BufWriter<File>>, file: File }

/// Appends `pending` to the current file, opening the next one if needed, and forces it to disk.
fn commit(s: &Session, src: &Source, wav: &mut Option<Wav>, n: &mut u32, pending: &[f32]) -> Result<(), String> {
    let err = |e: &dyn std::fmt::Display| e.to_string();
    if wav.is_none() {
        *n += 1;
        let file = OpenOptions::new().write(true).create_new(true).open(s.dir.join(format!("audio-{n:03}.wav"))).map_err(|e| err(&e))?;
        let spec = hound::WavSpec { channels: src.channels, sample_rate: src.live.rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let out = hound::WavWriter::new(BufWriter::new(file.try_clone().map_err(|e| err(&e))?), spec).map_err(|e| err(&e))?;
        *wav = Some(Wav { out, file });
    }
    let w = wav.as_mut().unwrap();
    for v in pending { w.out.write_sample((v.clamp(-1.0, 1.0) * 32767.0).round() as i16).map_err(|e| err(&e))?; }
    w.out.flush().map_err(|e| err(&e))?; // rewrites the header, so the file is whole up to here
    w.file.sync_data().map_err(|e| err(&e))
}

/// Records until told to stop. False when the microphone couldn't be opened at all.
fn record(s: &Arc<Session>, ctl: &Receiver<bool>, max_bytes: u64, mut open: impl FnMut(&Arc<Session>) -> Res<Source>) -> bool {
    let (mut src, mut wav) = (None::<Source>, None::<Wav>);
    // `pending` is emptied only after a confirmed write, so a failed one is tried again in a new file.
    let (mut pending, mut n, mut stop) = (Vec::<f32>::new(), 0u32, false);
    loop {
        if src.is_none() && !stop {
            match open(s) {
                Ok(x) => {
                    *s.live.lock().unwrap() = Some(x.live.clone());
                    src = Some(x);
                    if s.stage() == Stage::Starting { s.set(Stage::Recording); }
                }
                Err(e) if s.stage() == Stage::Starting => { *s.problem.lock().unwrap() = e; return false; }
                Err(e) => s.trouble(LOST, &e),
            }
        }
        stop |= ctl.recv_timeout(Duration::from_secs(1)).unwrap_or(false);
        let Some(x) = src.as_mut() else {
            if stop { return true; }
            continue;
        };
        let stalled = s.ms().saturating_sub(x.live.data_ms.load(SeqCst)) > STALL.as_millis() as u64;
        let gone = x.lost.load(SeqCst) || stalled;
        let ending = stop || gone || x.stream.is_none();
        if ending {
            x.stream = None; // waits for the callback to finish, so the queue below is complete
            if gone && !stop { s.trouble(LOST, if stalled { "no data" } else { "lost" }); }
        }
        pending.extend(x.rx.try_iter().flatten());
        let mut saved = true;
        if !pending.is_empty() {
            match commit(s, x, &mut wav, &mut n, &pending) {
                Ok(()) => pending.clear(),
                Err(e) => { wav = None; saved = false; s.trouble(UNSAVED, &e); }
            }
        }
        if !ending && saved && x.live.frames.load(SeqCst) > 0 { s.problem.lock().unwrap().clear(); }
        if wav.as_ref().is_some_and(|w| w.out.len() as u64 * 2 >= max_bytes) { wav = None; }
        if ending && pending.is_empty() {
            (wav, src) = (None, None);
            if stop { return true; }
        } else if stop && !saved && n > 20 {
            return true; // the disk stays full: keep what is there
        }
    }
}

// ---- finishing: WAV files to one MP3 ----

pub struct Finished { pub secs: f64, pub peaks: Vec<f64> }

fn wavs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "wav")).collect();
    v.sort();
    v
}

/// Whether there is any sound to keep. A file with more than a header counts even if it can't be read.
fn heard(dir: &Path) -> bool {
    wavs(dir).iter().any(|p| fs::metadata(p).is_ok_and(|m| m.len() > 200))
}

/// Calls `f` with mono samples at `rate`, about a second at a time.
fn read_mono(path: &Path, rate: u32, mut f: impl FnMut(&[f32]) -> Res<()>) -> Res<()> {
    let mut r = hound::WavReader::open(path).map_err(|e| e.to_string())?;
    let (channels, from) = (r.spec().channels.max(1) as usize, r.spec().sample_rate);
    let mut samples = r.samples::<i16>().map_while(Result::ok);
    let step = from as f64 / rate as f64;
    // `at` is where the next output sample falls in `buf`; one input sample is carried over.
    let (mut buf, mut at) = (Vec::<f32>::new(), 0f64);
    loop {
        let had = buf.len();
        while buf.len() < had + from as usize {
            let Some(first) = samples.next() else { break };
            let sum = first as f32 + samples.by_ref().take(channels - 1).map(|v| v as f32).sum::<f32>();
            buf.push(sum / channels as f32 / 32768.0);
        }
        let end = buf.len() == had;
        if end { if let Some(l) = buf.last().copied() { buf.push(l); } }
        let mut out = Vec::with_capacity(rate as usize + 1);
        while (at as usize) + 1 < buf.len() {
            let i = at as usize;
            out.push(buf[i] + (buf[i + 1] - buf[i]) * (at - i as f64) as f32);
            at += step;
        }
        if !out.is_empty() { f(&out)?; }
        if end { return Ok(()); }
        let cut = (at as usize).min(buf.len() - 1);
        buf.drain(..cut);
        at -= cut as f64;
    }
}

/// How long an MP3 of ours is, by walking its frames from first to last. An error if it's damaged.
fn mp3_secs(path: &Path) -> Res<f64> {
    let mut b = Vec::new();
    File::open(path).and_then(|mut f| f.read_to_end(&mut b)).map_err(|e| e.to_string())?;
    let (mut i, mut secs) = (0usize, 0f64);
    while i + 4 <= b.len() {
        let (v, r) = ((b[i + 1] >> 3) & 3, (b[i + 2] >> 2) & 3);
        if b[i] != 0xFF || b[i + 1] & 0xE0 != 0xE0 || v == 1 || r == 3 { return Err("The audio file is damaged.".into()); }
        let rate = [44100u64, 48000, 32000][r as usize] >> match v { 3 => 0, 2 => 1, _ => 2 };
        let (samples, k) = if v == 3 { (1152, 144) } else { (576, 72) };
        i += (k * BITRATE / rate) as usize + ((b[i + 2] >> 1) & 1) as usize;
        secs += samples as f64 / rate as f64;
    }
    if i != b.len() { return Err("The audio file is cut off.".into()); }
    Ok(secs)
}

/// Makes the MP3 from the session's WAV files and checks it. The WAV files are left alone.
pub fn finish(dir: &Path, out: &Path) -> Res<Finished> {
    let files = wavs(dir);
    let specs: Vec<(u32, u32)> = files.iter().filter_map(|p| hound::WavReader::open(p).ok()).map(|r| (r.spec().sample_rate, r.duration())).filter(|s| s.1 > 0).collect();
    let Some(first) = specs.first() else { return Err("Nothing was recorded.".into()) };
    let rate = if [16000, 22050, 24000, 32000, 44100, 48000].contains(&first.0) { first.0 } else { 48000 };
    let secs: f64 = specs.iter().map(|(r, n)| *n as f64 / *r as f64).sum();
    let near = |got: f64| (got - secs).abs() < 0.5;
    let bucket = ((secs * rate as f64) as usize / PEAKS).max(1);

    let folder = out.parent().ok_or("No folder for the recording.")?;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let part = folder.join(format!(".{}.part", out.file_name().unwrap_or_default().to_string_lossy()));
    let lame = |e: &dyn std::fmt::Display| format!("Couldn’t make the audio file: {e}");
    use mp3lame_encoder::{Bitrate, Builder, FlushNoGap, Mode, MonoPcm, Quality};
    let mut mp3 = Builder::new().ok_or("Couldn’t start the audio encoder.")?
        .with_num_channels(1).map_err(|e| lame(&e))?.with_mode(Mode::Mono).map_err(|e| lame(&e))?
        .with_sample_rate(rate).map_err(|e| lame(&e))?.with_output_sample_rate(std::num::NonZeroU32::new(rate)).map_err(|e| lame(&e))?
        .with_brate(Bitrate::Kbps64).map_err(|e| lame(&e))?.with_quality(Quality::Good).map_err(|e| lame(&e))?
        .with_to_write_vbr_tag(false).map_err(|e| lame(&e))?.build().map_err(|e| lame(&e))?;

    let (mut peaks, mut seen, mut top) = (Vec::<f32>::new(), 0usize, 0f32);
    let result = (|| {
        let mut file = BufWriter::new(File::create(&part).map_err(|e| e.to_string())?);
        let mut bytes = Vec::new();
        for p in &files {
            if hound::WavReader::open(p).is_err() { continue; } // made just as the power went: no sound in it
            read_mono(p, rate, |x| {
                for v in x {
                    top = top.max(v.abs());
                    seen += 1;
                    if seen % bucket == 0 { peaks.push(top); top = 0.0; }
                }
                bytes.clear();
                bytes.reserve(mp3lame_encoder::max_required_buffer_size(x.len()));
                mp3.encode_to_vec(MonoPcm(x), &mut bytes).map_err(|e| lame(&e))?;
                file.write_all(&bytes).map_err(|e| e.to_string())
            })?;
        }
        bytes.clear();
        bytes.reserve(7200);
        mp3.flush_to_vec::<FlushNoGap>(&mut bytes).map_err(|e| lame(&e))?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        file.into_inner().map_err(|e| e.to_string())?.sync_all().map_err(|e| e.to_string())?;
        if !near(mp3_secs(&part)?) { return Err("The audio file came out at the wrong length.".to_string()); }
        // Finished once before, but the recorder ended before it could clean up.
        if out.exists() {
            return if mp3_secs(out).is_ok_and(near) { fs::remove_file(&part).map_err(|e| e.to_string()) } else { Err(format!("{} is already there.", out.display())) };
        }
        fs::rename(&part, out).map_err(|e| e.to_string())
    })();
    if result.is_err() { let _ = fs::remove_file(&part); }
    result?;
    peaks.truncate(PEAKS);
    let max = peaks.iter().fold(0.01f32, |m, v| m.max(*v));
    Ok(Finished { secs, peaks: peaks.iter().map(|v| ((v / max * 100.0) as f64).round() / 100.0).collect() })
}

/// A screenshot or a clip taken while recording: when, and the file's path in the library.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Shot { pub t: f64, pub file: String }

/// The screenshots of a recording, from its session or, once it's finished, from beside its shape.
pub fn shots(dir: &Path, plan: &Plan) -> Vec<Shot> {
    match fs::read_to_string(dir.join("events.jsonl")) {
        Ok(lines) => lines.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|e| e["type"] == "screenshot")
            .filter_map(|e| serde_json::from_value(e).ok()).collect(),
        Err(_) => shots_of(&plan.library, &plan.file),
    }
}
pub fn shots_of(library: &Path, file: &str) -> Vec<Shot> {
    let kept = fs::read(waveform_file(library, file)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    kept.and_then(|v| serde_json::from_value(v["screenshots"].clone()).ok()).unwrap_or_default()
}

/// The recording a clip was made in, and when: (its file's name, seconds). By name, so moving either
/// file changes nothing.
pub fn narration(library: &Path, clip: &str) -> Option<(String, f64)> {
    let name = |f: &str| f.rsplit('/').next().unwrap_or(f).to_string();
    fs::read_dir(library.join(".tinynotes").join("waveforms")).ok()?.flatten().find_map(|e| {
        let recording = e.file_name().to_string_lossy().strip_suffix(".json")?.to_string();
        let v: Value = serde_json::from_slice(&fs::read(e.path()).ok()?).ok()?;
        let shots: Vec<Shot> = serde_json::from_value(v["screenshots"].clone()).ok()?;
        shots.iter().find(|s| name(&s.file) == clip).map(|s| (recording, s.t))
    })
}

/// Called by TinyNotes, not the recorder. The recording may have ended while an area was marked.
pub fn add_shot(dir: &Path, plan: &Plan, shot: &Shot) -> Res<()> {
    let mut line = json!(shot);
    line["type"] = json!("screenshot");
    line["at"] = json!(crate::library::now_ms());
    if dir.join("session.json").exists() {
        let mut f = OpenOptions::new().create(true).append(true).open(dir.join("events.jsonl")).map_err(|e| e.to_string())?;
        f.write_all(format!("{line}\n").as_bytes()).map_err(|e| e.to_string())?;
    }
    let shape = waveform_file(&plan.library, &plan.file);
    if let Some(mut v) = fs::read(&shape).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
        let mut all = shots_of(&plan.library, &plan.file);
        if !all.contains(shot) { all.push(shot.clone()); }
        v["screenshots"] = json!(all);
        crate::library::atomic_write(&shape, &v.to_string())?;
    }
    Ok(())
}

/// Where the shape of a recording is kept for its playbar, with the times of its screenshots for a
/// transcript made later. It can be deleted: nothing in the note needs it.
pub fn waveform_file(library: &Path, file: &str) -> PathBuf {
    let name = file.rsplit('/').next().unwrap_or(file);
    library.join(".tinynotes").join("waveforms").join(format!("{name}.json"))
}

fn save(dir: &Path, plan: &Plan) -> Res<f64> {
    // A drive that isn't mounted must not get a new folder in its place.
    if !plan.library.is_dir() { return Err("The notes folder can’t be found. The recording is kept until it’s back.".into()); }
    let made = finish(dir, &plan.library.join(&plan.file))?;
    let wave = waveform_file(&plan.library, &plan.file);
    let _ = wave.parent().map(fs::create_dir_all);
    let _ = fs::write(wave, json!({ "secs": made.secs, "peaks": made.peaks, "screenshots": shots(dir, plan) }).to_string());
    Ok(made.secs)
}

// ---- the process ----

/// Held by a recorder for as long as it runs. None if another one has the folder.
pub fn hold(dir: &Path) -> Option<File> {
    let f = OpenOptions::new().create(true).truncate(false).write(true).open(dir.join("lock")).ok()?;
    f.try_lock().ok().map(|()| f)
}

pub fn run(args: &[String]) {
    let Some(dir) = args.first().map(PathBuf::from) else { return };
    let Some(held) = hold(&dir) else { return };
    let Ok(plan) = Plan::read(&dir) else { return };
    let (s, ctl) = Session::new(&dir);
    let clients = Arc::new(AtomicUsize::new(0));
    let Ok(()) = serve(&s, &clients) else { return };

    let recorded = if args.iter().any(|a| a == "--finish") { true } else {
        alone(&s, &clients, ALONE);
        record(&s, &ctl, MAX_BYTES, |s| open_mic(s, plan.mic.as_deref()))
    };
    if s.left.load(SeqCst) && heard(&dir) {
        let _ = s.event(json!({ "type": "left", "t": s.time() }));
        let _ = fs::remove_file(dir.join("live.json"));
        return;
    }
    let end = if !recorded || !heard(&dir) {
        if s.problem.lock().unwrap().is_empty() { *s.problem.lock().unwrap() = "Nothing was recorded.".into(); }
        Stage::Failed
    } else {
        s.problem.lock().unwrap().clear();
        s.set(Stage::Saving);
        match save(&dir, &plan) {
            Ok(secs) => { *s.made.lock().unwrap() = Some(secs); Stage::Done }
            Err(e) => { s.trouble(&e, ""); Stage::Kept }
        }
    };
    s.set(end);
    std::thread::sleep(Duration::from_millis(600)); // every window hears how it ended
    let _ = fs::remove_file(dir.join("live.json"));
    drop(held); // Windows can't delete a file that is open
    if end != Stage::Kept { let _ = fs::remove_dir_all(&dir); }
}

fn alone(s: &Arc<Session>, clients: &Arc<AtomicUsize>, limit: Duration) {
    let (s, clients) = (s.clone(), clients.clone());
    std::thread::spawn(move || {
        let mut since = Instant::now();
        loop {
            std::thread::sleep(limit / 10);
            if clients.load(SeqCst) > 0 { since = Instant::now(); }
            if since.elapsed() >= limit { s.left.store(true, SeqCst); return s.stop(); }
        }
    });
}

/// Listens on this computer only, and only to whoever can read `live.json`.
fn serve(s: &Arc<Session>, clients: &Arc<AtomicUsize>) -> Res<()> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = token();
    let tmp = s.dir.join("live.json.tmp");
    fs::write(&tmp, json!(Address { port, token: token.clone() }).to_string()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, s.dir.join("live.json")).map_err(|e| e.to_string())?;
    let (s, clients) = (s.clone(), clients.clone());
    std::thread::spawn(move || for c in listener.incoming().flatten() {
        let (s, clients, token) = (s.clone(), clients.clone(), token.clone());
        std::thread::spawn(move || client(&s, c, &token, &clients));
    });
    Ok(())
}

/// Hard to guess, which keeps other programs' stray connections out. The file it's in is readable
/// by this user only as far as their home folder is.
fn token() -> String {
    use std::hash::{BuildHasher, Hasher};
    (0..2).map(|_| format!("{:016x}", std::collections::hash_map::RandomState::new().build_hasher().finish())).collect()
}

/// One window: takes its commands and tells it how things are, ten times a second.
fn client(s: &Arc<Session>, c: TcpStream, token: &str, clients: &AtomicUsize) {
    let _ = c.set_read_timeout(Some(HELLO));
    let Ok(read) = c.try_clone() else { return };
    let mut read = BufReader::new(read);
    let mut hello = String::new();
    if read.read_line(&mut hello).is_err() || hello.trim_end() != token { return; }
    // On the copy that's read from: on Windows each has its own limit, and commands would only be
    // heard for the first seconds.
    if read.get_ref().set_read_timeout(None).is_err() { return; }
    clients.fetch_add(1, SeqCst);
    let commands = s.clone();
    std::thread::spawn(move || for l in read.lines().map_while(Result::ok) {
        match l.as_str() {
            "pause" => commands.pause(true),
            "resume" => commands.pause(false),
            "stop" => commands.stop(),
            _ => {}
        }
    });
    let mut out = &c;
    while out.write_all(format!("{}\n", s.status()).as_bytes()).is_ok() { std::thread::sleep(Duration::from_millis(100)); }
    clients.fetch_sub(1, SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tn-rec-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// Feeds a ramp at 1 kHz (every sample different) in real time, and ends after `secs`.
    fn fake(s: &Arc<Session>, counter: Arc<AtomicU64>, secs: f64, report: bool) -> Source {
        let (mut src, mut feed) = source(s, 1000, 1);
        let (lost, wake, quit) = (src.lost.clone(), s.ctl.clone(), Arc::new(AtomicBool::new(false)));
        struct Join(Arc<AtomicBool>, Option<std::thread::JoinHandle<()>>);
        impl Drop for Join {
            fn drop(&mut self) { self.0.store(true, SeqCst); self.1.take().unwrap().join().unwrap(); }
        }
        let (q, s) = (quit.clone(), s.clone());
        let h = std::thread::spawn(move || {
            let start = Instant::now();
            while !q.load(SeqCst) && start.elapsed().as_secs_f64() < secs {
                std::thread::sleep(Duration::from_millis(10));
                // Samples during a pause are numbered -1, so any that got through would show.
                if s.paused.load(SeqCst) { feed(vec![-0.5; 10]); continue; }
                let c = counter.fetch_add(10, SeqCst);
                feed((c..c + 10).map(|i| (i + 1) as f32 / 32767.0).collect());
            }
            if report && !q.load(SeqCst) { lost.store(true, SeqCst); let _ = wake.send(false); }
        });
        src.stream = Some(Box::new(Join(quit, Some(h))));
        src
    }

    fn start(name: &str, max: u64, lives: Vec<(f64, bool)>) -> (Arc<Session>, std::thread::JoinHandle<bool>, Arc<AtomicU64>) {
        let (s, ctl) = Session::new(&temp(name));
        let (s2, counter) = (s.clone(), Arc::new(AtomicU64::new(0)));
        let (c, mut lives) = (counter.clone(), lives.into_iter());
        let h = std::thread::spawn(move || record(&s2, &ctl, max, move |s| lives.next().map(|(t, r)| fake(s, c.clone(), t, r)).ok_or("none".into())));
        (s, h, counter)
    }

    fn samples(dir: &Path) -> Vec<i16> {
        wavs(dir).iter().filter_map(|p| hound::WavReader::open(p).ok()).flat_map(|r| r.into_samples::<i16>().map(|v| v.unwrap()).collect::<Vec<_>>()).collect()
    }
    /// Every sample sent is there, once and in order.
    fn assert_complete(s: &Session, counter: &AtomicU64) {
        let all = samples(&s.dir);
        assert_eq!(all.len() as u64, counter.load(SeqCst));
        assert!(all.iter().enumerate().all(|(i, v)| *v == (i + 1) as i16), "samples lost or repeated");
        assert!((s.time() - all.len() as f64 / 1000.0).abs() < 0.001, "the time is the samples kept");
    }

    #[test]
    fn a_pause_leaves_nothing_behind() {
        let (s, h, c) = start("pause", MAX_BYTES, vec![(99.0, false)]);
        std::thread::sleep(Duration::from_millis(1300));
        s.pause(true);
        std::thread::sleep(Duration::from_millis(50));
        let at = s.time();
        assert_eq!(s.status()["state"], "paused");
        std::thread::sleep(Duration::from_millis(1500));
        assert_eq!(s.time(), at, "the time stands still");
        s.pause(false);
        std::thread::sleep(Duration::from_millis(1200));
        s.stop();
        assert!(h.join().unwrap());
        assert!(s.time() > at + 0.3); // a busy computer feeds it slower than real time
        // The one buffer under way when the pause began may go either way.
        let all = samples(&s.dir);
        assert!(all.iter().filter(|v| **v < 0).count() <= 10);
        assert!(all.len() as u64 + 10 >= c.load(SeqCst));
    }

    #[test]
    fn a_lost_microphone_comes_back() {
        for (name, report) in [("unplugged", true), ("stalled", false)] {
            let (s, h, c) = start(name, MAX_BYTES, vec![(1.2, report), (99.0, false)]);
            let mut told = false;
            for _ in 0..60 {
                std::thread::sleep(Duration::from_millis(100));
                told |= s.status()["error"] == LOST;
            }
            assert!(told, "{name}: the bar says so");
            assert_eq!(s.status()["error"], "", "{name}: and recovers");
            s.stop();
            assert!(h.join().unwrap());
            assert_complete(&s, &c);
            assert_eq!(wavs(&s.dir).len(), 2);
        }
    }

    #[test]
    fn a_failed_write_and_a_full_file_lose_nothing() {
        let (s, h, c) = start("rotate", 1500, vec![(99.0, false)]);
        fs::write(s.dir.join("audio-002.wav"), "in the way").unwrap(); // makes opening file 2 fail
        std::thread::sleep(Duration::from_millis(4500));
        s.stop();
        assert!(h.join().unwrap());
        assert_complete(&s, &c);
        assert!(fs::read_to_string(s.dir.join("events.jsonl")).unwrap().contains(UNSAVED));
        assert_eq!(fs::read_to_string(s.dir.join("audio-002.wav")).unwrap(), "in the way");
    }

    #[test]
    fn no_microphone_is_an_error_and_not_a_recording() {
        let (s, h, _) = start("none", MAX_BYTES, vec![]);
        assert!(!h.join().unwrap());
        assert_eq!(s.status()["error"], "none");
    }

    fn tone(path: &Path, rate: u32, channels: u16, secs: f64) {
        let spec = hound::WavSpec { channels, sample_rate: rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut w = hound::WavWriter::create(path, spec).unwrap();
        for i in 0..(secs * rate as f64) as usize {
            for _ in 0..channels { w.write_sample(((i as f64 * 440.0 * std::f64::consts::TAU / rate as f64).sin() * 9000.0) as i16).unwrap(); }
        }
        w.finalize().unwrap();
    }

    #[test]
    fn finishing_joins_the_files_and_checks_the_result() {
        let d = temp("finish");
        // Different microphones, one of them at a rate MP3 doesn't have, and one file cut off at once.
        tone(&d.join("audio-001.wav"), 44100, 2, 3.0);
        fs::write(d.join("audio-002.wav"), b"RIFF").unwrap();
        tone(&d.join("audio-003.wav"), 96000, 1, 2.0);
        let out = d.join("notes/attachments/Recording.mp3");
        let made = finish(&d, &out).unwrap();
        assert!((made.secs - 5.0).abs() < 0.01);
        assert!((mp3_secs(&out).unwrap() - 5.0).abs() < 0.2);
        assert!((38_000..43_000).contains(&fs::metadata(&out).unwrap().len()), "64 kbit/s");
        assert!(made.peaks.len() >= PEAKS - 2 && made.peaks.iter().all(|p| (0.0..=1.0).contains(p)));
        assert!(finish(&d, &out).is_ok(), "finished before: nothing more to do");
        assert_eq!(fs::read_dir(out.parent().unwrap()).unwrap().count(), 1, "no leftovers");

        let mut b = fs::read(&out).unwrap();
        b.truncate(b.len() / 2);
        fs::write(&out, &b).unwrap();
        assert!(finish(&d, &out).is_err(), "another file of that name is never replaced");
        assert_eq!(fs::read(&out).unwrap(), b);
    }

    #[test]
    fn a_missing_notes_folder_keeps_the_sound() {
        let d = temp("unmounted");
        tone(&d.join("audio-001.wav"), 16000, 1, 1.0);
        let plan = Plan { library: d.join("gone"), note: "A.md".into(), file: "attachments/R.mp3".into(), mic: None };
        assert!(save(&d, &plan).is_err());
        assert!(!d.join("gone").exists() && d.join("audio-001.wav").exists());
    }

    #[test]
    fn a_window_needs_the_token_and_the_recorder_stops_alone() {
        let (s, h, _) = start("serve", MAX_BYTES, vec![(99.0, false)]);
        let clients = Arc::new(AtomicUsize::new(0));
        serve(&s, &clients).unwrap();
        let a: Address = serde_json::from_slice(&fs::read(s.dir.join("live.json")).unwrap()).unwrap();
        let connect = |token: &str| { let mut c = TcpStream::connect(("127.0.0.1", a.port)).unwrap(); c.write_all(format!("{token}\n").as_bytes()).unwrap(); c };
        let mut line = String::new();
        assert_eq!(BufReader::new(connect("wrong")).read_line(&mut line).unwrap_or(0), 0, "no answer");
        let mut c = connect(&a.token);
        c.write_all(b"pause\n").unwrap();
        let mut lines = BufReader::new(c.try_clone().unwrap()).lines();
        assert!((0..20).any(|_| lines.next().unwrap().unwrap().contains("\"paused\"")));
        c.write_all(b"resume\n").unwrap();
        alone(&s, &clients, Duration::from_millis(700));
        std::thread::sleep(Duration::from_millis(1500));
        assert!(!h.is_finished(), "someone is listening");
        // Long after connecting, and after a while without a command.
        c.write_all(b"pause\n").unwrap();
        assert!((0..40).any(|_| lines.next().unwrap().unwrap().contains("\"paused\"")), "commands still arrive");
        c.shutdown(std::net::Shutdown::Both).unwrap();
        assert!(h.join().unwrap(), "stops by itself");
        assert!(s.left.load(SeqCst) && heard(&s.dir), "and keeps the sound");
    }
}
