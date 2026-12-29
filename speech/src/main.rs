//! `tinynotes-speech`: turns a recording into text, in a process of its own so that the model's memory
//! goes when it's done, and so that TinyNotes itself needs no speech engine to build or run.
//!
//!     tinynotes-speech <audio file> <engine> <model folder>
//!
//! Prints a line of JSON for each piece of text (`Piece`), `{"progress": 0.4}` as it goes, and at the
//! end `{"done": true}` or `{"error": "…"}`. TinyNotes knows nothing else about engines.
//!
//! `tinynotes-speech --check` only exits: it tells whether this computer can start it at all. With an
//! engine and a model folder, it also tells whether that model opens (exit code 0) or not.
//!
//! To add an engine: write an `Engine`, add it to `engine`, and add its files to `models.json`. A
//! realtime engine returns pieces from `accept` as they come, with `last: false` while they may change.
mod audio;
mod parakeet;
mod resample;

use serde::Serialize;
use std::io::Write;
use std::path::Path;

pub type Res<T> = Result<T, String>;

/// What every engine is given: mono samples at this rate.
pub const RATE: u32 = 16000;

/// A sentence or less. A later piece with the same `id` replaces it, until one is `last`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Piece {
    pub id: u32,
    /// Seconds into the recording.
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(rename = "final")]
    pub last: bool,
}

pub trait Engine {
    /// The next samples, in any amount.
    fn accept(&mut self, samples: &[f32]) -> Res<Vec<Piece>>;
    /// No more are coming: whatever is left.
    fn finish(&mut self) -> Res<Vec<Piece>>;
}

fn engine(name: &str, model: &Path) -> Res<Box<dyn Engine>> {
    match name {
        "parakeet" => Ok(Box::new(parakeet::Parakeet::load(model)?)),
        _ => Err(format!("This version of TinyNotes doesn’t know the speech engine “{name}”.")),
    }
}

/// Reads the file through the engine, handing each line of output to `say`.
fn run(file: &Path, engine: &mut dyn Engine, mut say: impl FnMut(serde_json::Value)) -> Res<()> {
    let mut shown = -1;
    audio::read(file, |samples, progress| {
        for p in engine.accept(samples)? { say(serde_json::json!(p)); }
        let percent = (progress * 100.0) as i32;
        if percent > shown { shown = percent; say(serde_json::json!({ "progress": progress })); }
        Ok(())
    })?;
    for p in engine.finish()? { say(serde_json::json!(p)); }
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|a| a == "--check") {
        let bad = args.get(2).zip(args.get(3)).is_some_and(|(name, model)| engine(name, Path::new(model)).is_err());
        std::process::exit(bad as i32);
    }
    let mut out = std::io::stdout();
    let mut say = |v: serde_json::Value| {
        // TinyNotes is gone or has cancelled: nobody wants the rest.
        if writeln!(out, "{v}").and_then(|()| out.flush()).is_err() { std::process::exit(1); }
    };
    let [_, file, name, model] = args.as_slice() else {
        return say(serde_json::json!({ "error": "usage: tinynotes-speech <audio file> <engine> <model folder>" }));
    };
    let done = engine(name, Path::new(model)).and_then(|mut e| run(Path::new(file), e.as_mut(), &mut say));
    say(match done { Ok(()) => serde_json::json!({ "done": true }), Err(e) => serde_json::json!({ "error": e }) });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Says a word per second, changing its mind about each one first, as a realtime engine does.
    #[derive(Default)]
    struct Realtime { heard: usize, said: u32 }
    impl Engine for Realtime {
        fn accept(&mut self, samples: &[f32]) -> Res<Vec<Piece>> {
            self.heard += samples.len();
            let mut out = vec![];
            while self.heard >= (self.said as usize + 1) * RATE as usize {
                let (id, start) = (self.said, self.said as f64);
                for (text, last) in [("wor", false), ("word", true)] { out.push(Piece { id, start, end: start + 1.0, text: text.into(), last }); }
                self.said += 1;
            }
            Ok(out)
        }
        fn finish(&mut self) -> Res<Vec<Piece>> { Ok(vec![Piece { id: self.said, start: self.said as f64, end: self.said as f64, text: "end".into(), last: true }]) }
    }

    #[test]
    fn a_realtime_engine_fits_too() {
        let file = std::env::temp_dir().join(format!("tn-speech-{}.wav", std::process::id()));
        audio::tests::tone(&file, 48000, 2, 3.5);
        let mut lines = vec![];
        run(&file, &mut Realtime::default(), |v| lines.push(v)).unwrap();
        let of = |last: bool| lines.iter().filter(|l| l["final"] == last).map(|l| l["text"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(of(false), ["wor"; 3]);
        assert_eq!(of(true), ["word", "word", "word", "end"]);
        assert!(lines.iter().filter_map(|l| l["progress"].as_f64()).last().unwrap() > 0.9);
        assert!(engine("nothing", Path::new(".")).is_err());
    }

    #[test]
    fn every_model_has_an_engine_and_checked_files() {
        let models: Vec<serde_json::Value> = serde_json::from_str(include_str!("../models.json")).unwrap();
        for m in &models {
            let e = engine(m["engine"].as_str().unwrap(), Path::new("/nowhere")).err().unwrap();
            assert!(!e.contains("doesn’t know"), "{e}");
            assert!(m["base"].as_str().unwrap().starts_with("https://"));
            for f in m["files"].as_array().unwrap() { assert_eq!(f["sha256"].as_str().unwrap().len(), 64); assert!(f["size"].as_u64().unwrap() > 0); }
        }
    }
}
