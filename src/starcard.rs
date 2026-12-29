//! When the "Star on GitHub" card shows in the main window. Nothing here uses the network: the
//! count of days used and the answer stay in `star-card.json` in the app's settings folder.
//! Shared word for word with the sibling app.

use serde::{Deserialize, Serialize};
use std::path::Path;

const HOUR: i64 = 3_600;
/// The card waits until the app has been used on this many different days.
const DAYS_USED: u32 = 4;
/// Uses closer together than this are one sitting, whatever the time zone.
const NEW_DAY: i64 = 12 * HOUR;
/// Later, or quitting without answering, brings the card back once after this long.
const LATER: i64 = 21 * 24 * HOUR;
const MOST_TIMES: u32 = 2;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct State {
    days_used: u32,
    last_counted: i64,
    times_shown: u32,
    again_at: i64,
    closed: bool,
}

impl State {
    fn due(&mut self, now: i64) -> bool {
        if self.closed || self.times_shown >= MOST_TIMES { return false; }
        if now < self.last_counted {
            // The clock moved back: count from here instead of waiting for it to catch up.
            self.last_counted = now;
        } else if now - self.last_counted >= NEW_DAY {
            self.days_used = self.days_used.saturating_add(1);
            self.last_counted = now;
        }
        let due = if self.times_shown == 0 { self.days_used >= DAYS_USED } else { now >= self.again_at };
        if due {
            self.times_shown += 1;
            self.again_at = now + LATER;
        }
        due
    }
}

/// A missing file is a new start. One that can't be read is an error, so the card stays away
/// rather than coming back to someone who closed it.
fn load(file: &Path) -> Result<State, String> {
    match std::fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(e.to_string()),
    }
}

fn save(file: &Path, state: &State) -> Result<(), String> {
    let bytes = serde_json::to_vec(state).map_err(|e| e.to_string())?;
    std::fs::write(file, bytes).map_err(|e| e.to_string())
}

/// Counts today's use and says whether to show the card now. A showing is saved before the card
/// appears, so it can never show more than twice.
pub fn due(file: &Path, now: i64) -> Result<bool, String> {
    let mut state = load(file)?;
    let due = state.due(now);
    save(file, &state)?;
    Ok(due)
}

/// Starred or closed: never show the card again.
pub fn close(file: &Path) -> Result<(), String> {
    save(file, &State { closed: true, ..load(file).unwrap_or_default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 24 * HOUR;
    const START: i64 = 1_800_000_000;

    fn used_until_shown(state: &mut State) -> i64 {
        (0..30).map(|d| START + d * DAY).find(|now| state.due(*now)).expect("the card shows")
    }

    #[test]
    fn waits_for_the_fourth_day_of_use() {
        let mut state = State::default();
        // One long sitting is one day, however often it asks.
        for hour in 0..11 { assert!(!state.due(START + hour * HOUR)); }
        assert_eq!(state.days_used, 1);
        assert!(!state.due(START + DAY));
        assert!(!state.due(START + 9 * DAY));
        assert!(state.due(START + 10 * DAY));
    }

    #[test]
    fn later_brings_it_back_once() {
        let mut state = State::default();
        let shown = used_until_shown(&mut state);
        assert!(!state.due(shown + HOUR));
        assert!(!state.due(shown + LATER - 1));
        assert!(state.due(shown + LATER));
        assert!(!state.due(shown + 10 * LATER));
    }

    #[test]
    fn a_clock_that_moves_back_does_not_stop_the_count() {
        let mut state = State::default();
        assert!(!state.due(START + 900 * DAY));
        assert!(!state.due(START));
        assert_eq!(state.days_used, 1);
        assert!(!state.due(START + DAY));
        assert_eq!(state.days_used, 2);
    }

    #[test]
    fn closing_is_kept_on_disk_and_a_damaged_file_shows_nothing() {
        let file = std::env::temp_dir().join(format!("star-card-test-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&file);
        for day in 0..3 { assert_eq!(due(&file, START + day * DAY), Ok(false)); }
        assert_eq!(due(&file, START + 3 * DAY), Ok(true));
        close(&file).unwrap();
        assert_eq!(due(&file, START + 90 * DAY), Ok(false));
        std::fs::write(&file, b"{ not json").unwrap();
        assert!(due(&file, START + 90 * DAY).is_err());
        close(&file).unwrap();
        assert_eq!(due(&file, START + 90 * DAY), Ok(false));
        std::fs::remove_file(&file).unwrap();
    }
}
