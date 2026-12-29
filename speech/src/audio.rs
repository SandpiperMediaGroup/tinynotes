//! Reads a recording as mono samples at `RATE`, a second or so at a time.
use crate::resample::Resample;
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
        let r = resample.get_or_insert_with(|| Resample::new(spec.rate, RATE));
        if mono.len() >= spec.rate as usize {
            f(&r.next(&mono, false), (bytes as f64 / size).min(1.0))?;
            mono.clear();
        }
    }
    if let Some(mut r) = resample { f(&r.next(&mono, true), 1.0)?; }
    Ok(())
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

    /// What TinyNotes records on this system. `cargo test recorder` in the folder above makes it.
    #[test]
    #[ignore = "needs TINYNOTES_SOUND"]
    fn a_recording_is_heard_whole() {
        let file = std::env::var_os("TINYNOTES_SOUND").unwrap();
        let mut all = vec![];
        read(Path::new(&file), |s, _| { all.extend_from_slice(s); Ok(()) }).unwrap();
        assert!((all.len() as f64 / RATE as f64 - 5.0).abs() < 0.2, "{}", all.len());
        for part in all[4000..76000].chunks(8000) {
            let loud = (part.iter().map(|v| v * v).sum::<f32>() / part.len() as f32).sqrt();
            let turns = part.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f64 * RATE as f64 / part.len() as f64;
            assert!((loud - 0.194).abs() < 0.02 && (turns - 440.0).abs() < 8.0, "{loud} {turns}");
        }
    }
}
