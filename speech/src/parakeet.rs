//! NVIDIA Parakeet v3, which reads up to half a minute at once and knows 25 European languages.
use crate::{Engine, Piece, Res, RATE};
use ort::{inputs, session::Session, value::TensorRef};
use std::path::Path;

const WINDOW: usize = RATE as usize * 30;

pub struct Parakeet { model: Model, waiting: Vec<f32>, done: f64, id: u32 }

/// Tells pauses from speech this finely.
const FRAME: usize = RATE as usize / 20;
/// A pause this long, in frames, ends a stretch. The model drops words that come after a longer one.
const PAUSE: usize = 20;
/// Quiet kept around a stretch, in frames, so soft beginnings and endings stay whole.
const AROUND: usize = 6;

impl Parakeet {
    pub fn load(dir: &Path) -> Res<Self> { Ok(Parakeet { model: Model::load(dir)?, waiting: vec![], done: 0.0, id: 0 }) }

    /// Transcribes what's waiting up to `n`, one stretch between pauses at a time.
    fn read(&mut self, n: usize) -> Res<Vec<Piece>> {
        let part: Vec<f32> = self.waiting.drain(..n).collect();
        let from = self.done;
        self.done += n as f64 / RATE as f64;
        let mut out = vec![];
        for (a, b) in stretches(&part) {
            let words = self.model.hear(&part[a..b]).map_err(|e| format!("The recording couldn’t be transcribed: {e}"))?;
            for (start, end, text) in sentences(&words) {
                self.id += 1;
                let at = |t: f64| from + (a as f64 / RATE as f64 + t).min(b as f64 / RATE as f64);
                out.push(Piece { id: self.id, start: at(start), end: at(end), text, last: true });
            }
        }
        Ok(out)
    }
}

/// A part of a word, and when it was said, in seconds.
struct Token { start: f64, end: f64, text: String }

/// Joins tokens into sentences. One ends at a token like "." with a new word after it, not in "3.5".
fn sentences(tokens: &[Token]) -> Vec<(f64, f64, String)> {
    let mut out: Vec<(f64, f64, String)> = vec![];
    let mut ended = true;
    for t in tokens {
        match out.last_mut().filter(|_| !(ended && t.text.starts_with(' '))) {
            Some(s) => { s.1 = t.end; s.2.push_str(&t.text); }
            None => out.push((t.start, t.end, t.text.clone())),
        }
        ended = t.text.ends_with(['.', '?', '!']);
    }
    for s in &mut out { s.2 = s.2.trim().to_string(); }
    out.retain(|s| !s.2.is_empty());
    out
}

/// The model's four files. A sound becomes features, those become a row of numbers for every 80 ms, and
/// the decoder walks along the rows: each step gives a token or a blank, and how many rows to go on.
struct Model { features: Session, encoder: Session, decoder: Session, tokens: Vec<String>, blank: usize }

const ROW: f64 = 0.08;
/// Never this many tokens in one row, whatever the model says.
const MOST_IN_ROW: usize = 10;

impl Model {
    fn load(dir: &Path) -> Res<Self> {
        let bad = |e: &dyn std::fmt::Display| format!("The speech model can’t be opened: {e}");
        // Leaves some of the computer to whoever is using it.
        let threads = std::thread::available_parallelism().map_or(2, |n| n.get().div_ceil(2)).clamp(1, 8);
        let open = |name: &str, threads: usize| Session::builder().map_err(|e| bad(&e))?
            .with_intra_threads(threads).map_err(|e| bad(&e))?.commit_from_file(dir.join(name)).map_err(|e| bad(&e));
        let vocab = std::fs::read_to_string(dir.join("vocab.txt")).map_err(|e| bad(&e))?;
        let tokens: Vec<String> = vocab.lines().filter_map(|l| Some(l.rsplit_once(' ')?.0.replace('▁', " "))).collect();
        let blank = tokens.iter().position(|t| t == "<blk>").ok_or_else(|| bad(&"no blank token"))?;
        Ok(Model { features: open("nemo128.onnx", 1)?, encoder: open("encoder-model.int8.onnx", threads)?,
            decoder: open("decoder_joint-model.int8.onnx", 1)?, tokens, blank })
    }

    fn hear(&mut self, x: &[f32]) -> ort::Result<Vec<Token>> {
        let n = [x.len() as i64];
        let f = self.features.run(inputs!["waveforms" => TensorRef::from_array_view(([1, x.len()], x))?,
            "waveforms_lens" => TensorRef::from_array_view(([1], &n[..]))?])?;
        let e = self.encoder.run(inputs!["audio_signal" => &f["features"], "length" => &f["features_lens"]])?;
        // Numbers per row, then rows.
        let (shape, rows) = e["outputs"].try_extract_tensor::<f32>()?;
        let (wide, long) = (shape[1] as usize, shape[2] as usize);
        let count = (e["encoded_lengths"].try_extract_tensor::<i64>()?.1[0] as usize).min(long);

        let memory = |name: &str| -> Vec<i64> {
            let i = self.decoder.inputs().iter().find(|i| i.name() == name);
            i.and_then(|i| i.dtype().tensor_shape()).map(|s| s.iter().map(|d| (*d).max(1)).collect()).unwrap_or_default()
        };
        let (s1, s2) = (memory("input_states_1"), memory("input_states_2"));
        let mut state = (vec![0f32; s1.iter().product::<i64>() as usize], vec![0f32; s2.iter().product::<i64>() as usize]);
        let (mut out, mut last, mut at, mut here) = (vec![], self.blank as i32, 0, 0);
        while at < count {
            let row: Vec<f32> = (0..wide).map(|i| rows[i * long + at]).collect();
            let d = self.decoder.run(inputs![
                "encoder_outputs" => TensorRef::from_array_view(([1, wide, 1], &row[..]))?,
                "targets" => TensorRef::from_array_view(([1usize, 1], &[last][..]))?,
                "target_length" => TensorRef::from_array_view(([1usize], &[1i32][..]))?,
                "input_states_1" => TensorRef::from_array_view((s1.clone(), &state.0[..]))?,
                "input_states_2" => TensorRef::from_array_view((s2.clone(), &state.1[..]))?])?;
            let scores = d["outputs"].try_extract_tensor::<f32>()?.1;
            let (words, steps) = scores.split_at(self.tokens.len());
            let (token, step) = (highest(words), highest(steps));
            if token != self.blank {
                out.push(Token { start: at as f64 * ROW, end: (at + step.max(1)) as f64 * ROW, text: self.tokens[token].clone() });
                last = token as i32;
                here += 1;
                state = (d["output_states_1"].try_extract_tensor::<f32>()?.1.to_vec(), d["output_states_2"].try_extract_tensor::<f32>()?.1.to_vec());
            }
            if step > 0 { at += step; here = 0; }
            else if token == self.blank || here == MOST_IN_ROW { at += 1; here = 0; }
        }
        Ok(out)
    }
}

fn highest(x: &[f32]) -> usize { x.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).map_or(0, |b| b.0) }

/// Which frames are quiet. When in doubt a frame isn't: words matter more than a clean cut.
fn quiet(x: &[f32]) -> Vec<bool> {
    let level: Vec<f32> = x.chunks(FRAME).map(|f| (f.iter().map(|v| v * v).sum::<f32>() / f.len() as f32).sqrt()).collect();
    let mut sorted = level.clone();
    sorted.sort_by(f32::total_cmp);
    let at = |share: f32| sorted.get((sorted.len() as f32 * share) as usize).copied().unwrap_or(0.0);
    // Above the room's own noise, but well below the voice.
    let limit = (at(0.1) * 3.0).min(at(0.95) * 0.1).max(0.0005);
    level.iter().map(|l| *l < limit).collect()
}

/// The parts of `x` between longer pauses, with a little of the quiet around each.
fn stretches(x: &[f32]) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = vec![];
    for (i, q) in quiet(x).into_iter().enumerate() {
        if q { continue; }
        match out.last_mut().filter(|s| i - s.1 < PAUSE) { Some(s) => s.1 = i + 1, None => out.push((i, i + 1)) }
    }
    out.into_iter().map(|(a, b)| (a.saturating_sub(AROUND) * FRAME, ((b + AROUND) * FRAME).min(x.len()))).collect()
}

/// Where to cut a full window: the middle of the last longer pause, or else the quietest 50 ms in the
/// second half, which is the least likely to be inside a word.
fn cut(x: &[f32]) -> usize {
    let s = stretches(x);
    match s.len() {
        0 => x.len(),
        1 if s[0].1 < x.len() => s[0].1,
        1 => quietest(x),
        n => s[n - 1].0,
    }
}

fn quietest(x: &[f32]) -> usize {
    let n = RATE as usize / 20;
    let energy = |i: usize| x[i..i + n].iter().map(|v| v * v).sum::<f32>();
    let best = (x.len() / 2..x.len() - n).step_by(n).min_by(|a, b| energy(*a).total_cmp(&energy(*b)));
    best.unwrap_or(x.len() / 2) + n / 2
}

impl Engine for Parakeet {
    fn accept(&mut self, samples: &[f32]) -> Res<Vec<Piece>> {
        self.waiting.extend_from_slice(samples);
        let mut out = vec![];
        while self.waiting.len() >= WINDOW {
            let cut = cut(&self.waiting[..WINDOW]);
            out.extend(self.read(cut)?);
        }
        Ok(out)
    }
    fn finish(&mut self) -> Res<Vec<Piece>> {
        let n = self.waiting.len();
        if n == 0 { Ok(vec![]) } else { self.read(n) }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn it_cuts_in_the_quiet() {
        let mut x = vec![0.5; 16000 * 30];
        x[16000 * 21..16000 * 22].fill(0.0);
        let cut = super::quietest(&x) / 16000;
        assert_eq!(cut, 21);
    }

    #[test]
    fn sentences_end_where_a_new_word_follows() {
        let t: Vec<_> = [" It", "'s", " 3", ".", "5", ".", " Good", "."].iter().enumerate()
            .map(|(i, t)| super::Token { start: i as f64, end: i as f64 + 0.5, text: t.to_string() }).collect();
        assert_eq!(super::sentences(&t), [(0.0, 5.5, "It's 3.5.".to_string()), (6.0, 7.5, "Good.".to_string())]);
    }

    #[test]
    fn a_longer_pause_parts_what_is_read() {
        let (voice, room) = (vec![0.2; 32000], vec![0.002; 32000]);
        let mut x = [&voice[..], &room[..8000], &voice[..], &room[..], &voice[..]].concat();
        let near = |a: usize, b: f64| (a as f64 / 16000.0 - b).abs() < 0.4;
        let s = super::stretches(&x);
        assert_eq!(s.len(), 2, "{s:?}");
        assert!(near(s[0].0, 0.0) && near(s[0].1, 4.5) && near(s[1].0, 6.5) && near(s[1].1, 8.5), "{s:?}");
        assert_eq!(super::cut(&x), s[1].0, "the last one may go on");
        x.fill(0.0);
        assert!(super::stretches(&x).is_empty());
        assert_eq!(super::cut(&x), x.len());
    }
}
