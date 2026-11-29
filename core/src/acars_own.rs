//! Your own ACARS frequencies (ACARS-3.2, decision 490): `Settings::acars_own` in the settings record, up to eight,
//! reached on the radio's ACARS screen with ◀▶ after the fixed list and scanned with SIDE2 (ACARS-12). Not in the
//! menu tree, so Radio Settings shows them as a group of their own, each typed in MHz.
//!
//! Nothing about the rules is copied: a frequency typed is read and checked by ferrite's own `acars::own_parse`
//! (the airband, 118.000 to 137.000 MHz), and shown as the radio shows it (`acars::own_text`).

use crate::settings::{GroupView, Item, Kind};
use ferrite_app::acars::{own_parse, own_text, OWN};
use ferrite_app::settings::Settings;

/// The rows' ids: `acars.own.1` to `acars.own.8`.
fn id(i: usize) -> String {
    format!("acars.own.{}", i + 1)
}

/// A frequency as the radio shows it ("131.125"), empty for none.
fn word(f: u32) -> String {
    String::from_utf8_lossy(own_text(f).as_bytes()).into_owned()
}

/// The group as Radio Settings shows it.
pub fn group(s: &Settings) -> GroupView {
    let items = (0..OWN)
        .map(|i| Item {
            id: id(i),
            path: String::new(),
            name: format!("Frequency {}", i + 1),
            sub: String::new(),
            help: if i == 0 { "MHz, in the airband (118.000 to 137.000); empty for none".into() } else { String::new() },
            value: word(s.acars_own[i]),
            changed: s.acars_own[i] != 0,
            kind: Kind::Text,
            choices: Vec::new(),
            hint: "131.125".into(),
            note: String::new(),
        })
        .collect();
    GroupView {
        path: "acars".into(),
        name: "ACARS frequencies".into(),
        items,
        note: "Your own, after the ACARS screen's list: ◀▶ reach them there, and SIDE2 scans them when two or more are set (Tools › ACARS, MENU 0 3 8).".into(),
    }
}

/// One of your own ACARS frequencies typed: the new settings, None when `id` isn't one of them, or why the radio
/// won't take `value`.
pub fn set(s: &Settings, id_: &str, value: &str) -> Option<Result<Settings, String>> {
    let i = (0..OWN).find(|&i| id(i) == id_)?;
    Some(match own_parse(value.as_bytes()) {
        Ok(f) => {
            let mut n = *s;
            n.acars_own[i] = f;
            Ok(n)
        }
        Err(why) => Err(format!("Frequency {}: {why}", i + 1)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ACARS-3.2: eight rows, empty by default; typed in MHz, checked by ferrite's rules, cleared when empty.
    #[test]
    fn acars_3_2_typed_and_checked() {
        let g = group(&Settings::DEFAULT);
        assert_eq!(g.items.len(), 8);
        assert!(g.items.iter().all(|i| i.value.is_empty() && !i.changed && i.kind == Kind::Text));
        let s = set(&Settings::DEFAULT, "acars.own.2", "131.125").unwrap().unwrap();
        assert_eq!(s.acars_own[1], 13_112_500);
        assert_eq!(group(&s).items[1].value, "131.125");
        assert_eq!(set(&s, "acars.own.2", "146.52").unwrap().unwrap_err(), "Frequency 2: in the airband: 118.000 to 137.000 MHz");
        assert!(set(&s, "acars.own.1", "abc").unwrap().is_err());
        assert_eq!(set(&s, "acars.own.2", "").unwrap().unwrap().acars_own[1], 0);
        assert!(set(&s, "0 7 1", "x").is_none());
    }

    /// ACARS-3.2: through the settings record: Radio Settings' own set, diff and write plan (ferrite's link session
    /// keeps it).
    #[test]
    fn acars_3_2_written_through_the_record() {
        use crate::radioside::RadioSide;
        use crate::settings::{self, record_of};
        let ex = settings::read_extras(&mut RadioSide::new());
        let base = record_of(&Settings::DEFAULT);
        let (want, _) = settings::set(&base, &ex, "acars.own.1", "129.350").unwrap();
        let p = settings::plan(&base, &ex, &want, &ex);
        assert!(p.problems.is_empty(), "{:?}", p.problems);
        assert_eq!(p.changes.len(), 1);
        assert_eq!(
            (p.changes[0].group.as_str(), p.changes[0].name.as_str(), p.changes[0].to.as_str()),
            ("ACARS frequencies", "Frequency 1", "129.350")
        );
        assert!(settings::set(&base, &ex, "acars.own.1", "200").is_err());
    }
}
