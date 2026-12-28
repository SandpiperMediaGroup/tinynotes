//! NVIDIA Parakeet v3, which reads up to half a minute at once and knows 25 European languages.
use crate::{Engine, Piece, Res, RATE};
use std::path::Path;
use transcribe_rs::onnx::parakeet::{ParakeetModel, ParakeetParams, TimestampGranularity};
use transcribe_rs::onnx::Quantization;

const WINDOW: usize = RATE as usize * 30;

pub struct Parakeet { model: ParakeetModel, waiting: Vec<f32>, done: f64, id: u32 }

impl Parakeet {
    pub fn load(dir: &Path) -> Res<Self> {
        let model = ParakeetModel::load(dir, &Quantization::Int8).map_err(|e| format!("The speech model can’t be opened: {e}"))?;
        Ok(Parakeet { model, waiting: vec![], done: 0.0, id: 0 })
    }

    fn read(&mut self, n: usize) -> Res<Vec<Piece>> {
        let part: Vec<f32> = self.waiting.drain(..n).collect();
        let from = self.done;
        self.done += n as f64 / RATE as f64;
        if !part.iter().any(|v| v.abs() > 0.001) { return Ok(vec![]); }
        let params = ParakeetParams { timestamp_granularity: Some(TimestampGranularity::Segment), ..Default::default() };
        let heard = self.model.transcribe_with(&part, &params).map_err(|e| format!("The recording couldn’t be transcribed: {e}"))?;
        Ok(heard.segments.unwrap_or_default().into_iter().filter(|s| !s.text.trim().is_empty()).map(|s| {
            self.id += 1;
            let at = |t: f32| from + (t.max(0.0) as f64).min(n as f64 / RATE as f64);
            Piece { id: self.id, start: at(s.start), end: at(s.end), text: s.text.trim().to_string(), last: true }
        }).collect())
    }
}

/// The quietest 50 ms in the second half: the least likely to be inside a word.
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
            let cut = quietest(&self.waiting[..WINDOW]);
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
}
