//! Changes the sample rate. TinyNotes itself uses this file too, for recordings.

/// Windowed-sinc resampling, in pieces.
pub struct Resample { up: usize, down: usize, half: usize, kernels: Vec<Vec<f32>>, past: Vec<f32>, at: usize }

impl Resample {
    pub fn new(from: u32, to: u32) -> Self {
        let gcd = (1..=to.min(from)).rev().find(|d| to % d == 0 && from % d == 0).unwrap_or(1);
        let (up, down) = ((to / gcd) as usize, (from / gcd) as usize);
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
    pub fn next(&mut self, x: &[f32], end: bool) -> Vec<f32> {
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
