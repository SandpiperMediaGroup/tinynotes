//! Reads a recording as mono samples at `RATE`, a second or so at a time.
use crate::{Res, RATE};
use std::path::Path;
use symphonia::core::{audio::SampleBuffer, codecs::DecoderOptions, errors::Error, formats::FormatOptions, io::MediaSourceStream, meta::MetadataOptions, probe::Hint};

pub fn read(file: &Path, mut f: impl FnMut(&[f32], f64) -> Res<()>) -> Res<()> {
    let failed = |e: Error| format!("The recording can’t be read: {e}");
    let source = std::fs::File::open(file).map_err(|e| format!("The recording can’t be opened: {e}"))?;
    let size = source.metadata().map_or(0, |m| m.len()).max(1) as f64;
    let mut hint = Hint::new();
    if let Some(x) = file.extension().and_then(|x| x.to_str()) { hint.with_extension(x); }
    let stream = MediaSourceStream::new(Box::new(source), Default::default());
    let mut format = symphonia::default::get_probe().format(&hint, stream, &FormatOptions::default(), &MetadataOptions::default()).map_err(failed)?.format;
    let track = format.default_track().ok_or("The recording has no sound in it.")?;
    let id = track.id;
    let mut decoder = symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default()).map_err(failed)?;
    let (mut resample, mut mono, mut bytes) = (None::<Resample>, Vec::<f32>::new(), 0usize);
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(failed(e)),
        };
        if packet.track_id() != id { continue; }
        bytes += packet.buf().len();
        let sound = match decoder.decode(&packet) { Ok(s) => s, Err(Error::DecodeError(_)) => continue, Err(e) => return Err(failed(e)) };
        let (spec, channels) = (*sound.spec(), sound.spec().channels.count().max(1));
        let mut buffer = SampleBuffer::<f32>::new(sound.capacity() as u64, spec);
        buffer.copy_interleaved_ref(sound);
        mono.extend(buffer.samples().chunks(channels).map(|c| c.iter().sum::<f32>() / channels as f32));
        let r = resample.get_or_insert_with(|| Resample::new(spec.rate));
        if mono.len() >= spec.rate as usize {
            f(&r.next(&mono, false), (bytes as f64 / size).min(1.0))?;
            mono.clear();
        }
    }
    if let Some(mut r) = resample { f(&r.next(&mono, true), 1.0)?; }
    Ok(())
}

/// Windowed-sinc resampling to `RATE`, in pieces.
struct Resample { up: usize, down: usize, half: usize, kernels: Vec<Vec<f32>>, past: Vec<f32>, at: usize }

impl Resample {
    fn new(rate: u32) -> Self {
        let gcd = (1..=RATE.min(rate)).rev().find(|d| RATE % d == 0 && rate % d == 0).unwrap_or(1);
        let (up, down) = ((RATE / gcd) as usize, (rate / gcd) as usize);
        let cut = (up as f64 / down as f64).min(1.0);
        let half = (16.0 / cut) as usize;
        let pi = std::f64::consts::PI;
        let kernels = (0..up).map(|phase| (0..=2 * half).map(|k| {
            let d = k as f64 - half as f64 - phase as f64 / up as f64;
            let sinc = if d == 0.0 { 1.0 } else { (pi * cut * d).sin() / (pi * cut * d) };
            (cut * sinc * (0.5 + 0.5 * (pi * d / (half + 1) as f64).cos())) as f32
        }).collect()).collect();
        // Starts in silence, so the first sample has something before it.
        Resample { up, down, half, kernels, past: vec![0.0; half], at: 0 }
    }
    fn next(&mut self, x: &[f32], end: bool) -> Vec<f32> {
        self.past.extend_from_slice(x);
        if end { self.past.extend(std::iter::repeat_n(0.0, self.half)); }
        let mut out = Vec::with_capacity(x.len() * self.up / self.down + 1);
        loop {
            let from = self.at / self.up; // where the kernel starts in `past`
            if from + 2 * self.half >= self.past.len() { break; }
            out.push(self.kernels[self.at % self.up].iter().zip(&self.past[from..]).map(|(k, v)| k * v).sum());
            self.at += self.down;
        }
        let used = (self.at / self.up).min(self.past.len());
        self.past.drain(..used);
        self.at -= used * self.up;
        out
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A 440 Hz tone as a 16-bit WAV file.
    pub fn tone(file: &Path, rate: u32, channels: u16, secs: f64) {
        let n = (secs * rate as f64) as u32;
        let data = n * channels as u32 * 2;
        let mut b = Vec::new();
        b.extend(b"RIFF"); b.extend((36 + data).to_le_bytes()); b.extend(b"WAVEfmt "); b.extend(16u32.to_le_bytes());
        b.extend(1u16.to_le_bytes()); b.extend(channels.to_le_bytes()); b.extend(rate.to_le_bytes());
        b.extend((rate * channels as u32 * 2).to_le_bytes()); b.extend((channels * 2).to_le_bytes()); b.extend(16u16.to_le_bytes());
        b.extend(b"data"); b.extend(data.to_le_bytes());
        for i in 0..n {
            let v = ((i as f64 * 440.0 * std::f64::consts::TAU / rate as f64).sin() * 16000.0) as i16;
            for _ in 0..channels { b.extend(v.to_le_bytes()); }
        }
        std::fs::write(file, b).unwrap();
    }

    #[test]
    fn any_rate_becomes_the_same_sound() {
        for (rate, channels) in [(48000, 2), (44100, 1), (16000, 1), (8000, 1)] {
            let file = std::env::temp_dir().join(format!("tn-speech-{}-{rate}.wav", std::process::id()));
            tone(&file, rate, channels, 2.5);
            let mut all = vec![];
            read(&file, |s, _| { all.extend_from_slice(s); Ok(()) }).unwrap();
            assert!((all.len() as i64 - 40000).abs() <= 2, "{rate}: {}", all.len());
            // Compared with the tone itself, so a click between pieces or a shift would show.
            let worst = (400..39600).map(|i| (all[i] - ((i as f64 * 440.0 * std::f64::consts::TAU / 16000.0).sin() * 16000.0 / 32768.0) as f32).abs()).fold(0.0, f32::max);
            assert!(worst < 0.01, "{rate}: off by {worst}");
        }
    }
}
