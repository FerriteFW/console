//! The fixture drift of Dec 8-9, 2026: ferrite's settings record grew three times in a night (the talk permit, PTT B,
//! Dim and the audio filters; console PRs #193, #198, #199), and each time Console's main went red on fixtures that
//! hold a whole record. These checks fail first, and say what to run, when a record's length no longer matches the
//! ferrite Console builds against.

use ferrite_console_core::{aprs_settings, settings};

const HOW: &str = "ferrite's record length changed: write the fixtures again with \
     `FERRITE_WRITE_CODEPLUG_EXAMPLE=1 FERRITE_WRITE_MIGRATE_FIXTURE=1 cargo test -p ferrite-console-core`, \
     then check the diff";

fn fixture(name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/codeplug").join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// The settings record in `settings-with-pin.hex` (codeplug_example's `no_pin_in_the_settings_part`, read by
/// tests/unit/codeplug.test.ts) is as long as ferrite's.
#[test]
fn settings_fixture_is_ferrites_length() {
    let hex = fixture("settings-with-pin.hex");
    let got = hex.trim().len() / 2;
    let want = settings::record_len();
    assert_eq!(got, want, "settings-with-pin.hex holds a {got}-byte settings record, ferrite's is {want} bytes: {HOW}");
}

/// The APRS record in the codeplug example's `aprs.json` is as long as ferrite's.
#[test]
fn aprs_fixture_is_ferrites_length() {
    let v: serde_json::Value = serde_json::from_str(&fixture("aprs.json")).unwrap();
    let got = v["record"].as_str().expect("aprs.json's record").len() / 2;
    let want = aprs_settings::RECORD_LEN;
    assert_eq!(got, want, "aprs.json holds a {got}-byte APRS record, ferrite's is {want} bytes: {HOW}");
}
