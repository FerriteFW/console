//! An HTCommander regions file to a Ferrite Console channel file (and a CHIRP CSV beside it), with the notes:
//! `cargo run -p ferrite-console-core --example htc_convert -- IN.json OUT-BASE`.
use ferrite_console_core::{chirp, htcommander, plan};

fn main() {
    let mut a = std::env::args().skip(1);
    let (src, base) = (a.next().expect("usage: htc_convert IN.json OUT-BASE"), a.next().expect("OUT-BASE"));
    let text = std::fs::read_to_string(&src).expect("read the file");
    let (set, imp) = htcommander::to_set(&text).expect("an HTCommander regions file");
    for n in &imp.notes {
        eprintln!("note: {n}");
    }
    eprintln!("{} channels in {} zones, {} skipped", set.channels.len(), set.zones.len(), imp.skipped);
    let saved = std::env::var("SAVED").unwrap_or_default();
    let json = plan::backup(&set, &saved, Default::default()).expect("a channel file");
    let (back, _) = plan::restore(&json).expect("Console reads it back");
    assert_eq!(back.channels.len(), set.channels.len());
    std::fs::write(format!("{base}.json"), json).expect("write the channel file");
    std::fs::write(format!("{base}-chirp.csv"), chirp::export_report(&set.channels, &set.zones).text).expect("write the CSV");
}
