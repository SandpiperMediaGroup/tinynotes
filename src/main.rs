// No console window for the release app (stdio still works when an agent launches `tinynotes mcp`).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_stickies;
mod app;
mod appicon;
mod arrange;
mod corner;
mod assistants;
mod capture;
mod clipboard;
mod film;
mod frontmatter;
mod hotkey;
mod images;
mod launch;
mod layers;
mod library;
mod merge;
mod links;
mod mcp;
mod menu;
mod notemenu;
mod notify;
mod otherapps;
mod recorder;
mod recording;
#[path = "../speech/src/resample.rs"]
mod resample;
mod screen;
mod search;
mod selfupdate;
mod sound;
mod speech;
mod stacks;
mod starcard;
mod startup;
mod stickies;
mod transcripts;
mod updates;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("mcp") => mcp::run(),
        Some("record") => recorder::run(&args[2..]),
        _ => app::run(args.iter().any(|a| a == "--background") || launch::quiet_requested()),
    }
}
