//! Only on the throwaway test branch: makes this build a separate app from the installed
//! TinyNotes, with its own settings folder and its own notes, however it is started.

use std::fs;

pub const ON: bool = true;

const GUIDE: &str = include_str!("testcopy-guide.md");

pub fn init() {
    let Some(home) = dirs::home_dir() else { panic!("no home folder") };
    if std::env::var_os("TINYNOTES_DATA_DIR").is_none() {
        std::env::set_var("TINYNOTES_DATA_DIR", home.join(".tinynotes-test"));
    }
    if std::env::var_os("TINYNOTES_LIBRARY").is_none() {
        let notes = home.join("TinyNotes Test Notes");
        if !notes.exists() {
            let _ = fs::create_dir_all(&notes);
            let _ = fs::write(notes.join("What to try.md"), GUIDE);
        }
        std::env::set_var("TINYNOTES_LIBRARY", notes);
    }
    // The star card normally waits for the fourth day of use. Start on the third, so that it
    // shows about 20 seconds after the first launch.
    let star = crate::library::data_dir().join("star-card.json");
    if !star.exists() { let _ = fs::write(star, r#"{"days_used":3}"#); }
}
