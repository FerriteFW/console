//! Your own ACARS frequencies (ACARS-3.2, LINK-74, decision 490): a record of their own on the radio (`what`
//! ACARS_OWN: 8 × u32), up to eight, reached on the radio's ACARS screen with ◀▶ after the fixed list and scanned
//! with SIDE2 (ACARS-12). Radio Settings shows them as a group of their own, each typed in MHz; they ride with the
//! settings as values the settings record doesn't carry ([`Extras`], as Watch and Battery Save do with the radio
//! record), and a write sends the record when they changed.
//!
//! Nothing about the rules is copied: a frequency typed is read and checked by ferrite's own `acars::own_parse`
//! (the airband, 118.000 to 137.000 MHz), and shown as the radio shows it (`acars::own_text`).

use crate::settings::{Extras, GroupView, Item, Kind, NOT_READ};
use ferrite_app::acars::{own_parse, own_text, OWN, OWN_RANGE};
use ferrite_core::link::ACARS_OWN_LEN;

/// The rows' ids: `acars.own.1` to `acars.own.8`.
pub fn id(i: usize) -> String {
    format!("acars.own.{}", i + 1)
}

fn word(f: u32) -> String {
    String::from_utf8_lossy(own_text(f).as_bytes()).into_owned()
}

/// The record read from the radio, as values (one per row, empty for none). A frequency outside the airband reads
/// as none, as on the radio.
pub fn extras_from_record(rec: &[u8]) -> Extras {
    (0..OWN)
        .map(|i| {
            let f = rec.get(4 * i..4 * i + 4).map_or(0, |b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
            (id(i), if OWN_RANGE.contains(&f) { word(f) } else { String::new() })
        })
        .collect()
}

/// The record a write sends: `want`'s values over `base`'s, or None when none of them changed (or they were never
/// read: an older radio without the record).
pub fn record_write(base: &Extras, want: &Extras) -> Option<Vec<u8>> {
    let ids: Vec<String> = (0..OWN).map(id).collect();
    if ids.iter().all(|k| want.get(k).is_none_or(|v| base.get(k) == Some(v))) {
        return None;
    }
    let mut out = Vec::with_capacity(ACARS_OWN_LEN);
    for k in &ids {
        let v = want.get(k).or_else(|| base.get(k))?;
        out.extend_from_slice(&own_parse(v.as_bytes()).ok()?.to_le_bytes());
    }
    Some(out)
}

/// The group as Radio Settings shows it.
pub fn group(ex: &Extras) -> GroupView {
    let read = ex.contains_key(&id(0));
    let items = (0..OWN)
        .map(|i| {
            let value = ex.get(&id(i)).cloned().unwrap_or_default();
            Item {
                id: id(i),
                path: String::new(),
                name: format!("Frequency {}", i + 1),
                sub: String::new(),
                help: if i == 0 { "MHz, in the airband (118.000 to 137.000); empty for none".into() } else { String::new() },
                changed: !value.is_empty(),
                value,
                kind: if read { Kind::Text } else { Kind::Readonly },
                choices: Vec::new(),
                hint: "131.125".into(),
                note: if read { String::new() } else { NOT_READ.into() },
            }
        })
        .collect();
    GroupView {
        path: "acars".into(),
        name: "ACARS frequencies".into(),
        items,
        note: "Your own, after the ACARS screen's list: ◀▶ reach them there, and SIDE2 scans them when two or more are set (Tools › ACARS, MENU 0 3 8).".into(),
    }
}

/// One of your own ACARS frequencies typed: the new values, None when `id` isn't one of them, or why the radio
/// won't take `value`.
pub fn set(ex: &Extras, id_: &str, value: &str) -> Option<Result<Extras, String>> {
    let i = (0..OWN).find(|&i| id(i) == id_)?;
    Some(match own_parse(value.as_bytes()) {
        Ok(f) => {
            let mut n = ex.clone();
            n.insert(id(i), word(f));
            Ok(n)
        }
        Err(why) => Err(format!("Frequency {}: {why}", i + 1)),
    })
}

/// The values `ex` holds of these (a write's read back keeps them: the record, not the dump, carries them).
pub fn only(ex: &Extras) -> Extras {
    (0..OWN).filter_map(|i| ex.get(&id(i)).map(|v| (id(i), v.clone()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(own: [u32; 8]) -> Extras {
        let rec: Vec<u8> = own.iter().flat_map(|f| f.to_le_bytes()).collect();
        extras_from_record(&rec)
    }

    /// ACARS-3.2: eight rows from the radio's record; typed in MHz, checked by ferrite's rules, cleared when empty;
    /// a radio without the record shows them not read.
    #[test]
    fn acars_3_2_typed_and_checked() {
        let ex = read([0, 13_112_500, 0, 0, 0, 0, 0, 0]);
        let g = group(&ex);
        assert_eq!(g.items.len(), 8);
        assert_eq!(g.items[1].value, "131.125");
        assert!(g.items.iter().all(|i| i.kind == Kind::Text));
        let ex = set(&ex, "acars.own.1", "129.35").unwrap().unwrap();
        assert_eq!(ex[&id(0)], "129.350");
        assert_eq!(set(&ex, "acars.own.2", "146.52").unwrap().unwrap_err(), "Frequency 2: in the airband: 118.000 to 137.000 MHz");
        assert!(set(&ex, "acars.own.1", "abc").unwrap().is_err());
        assert_eq!(set(&ex, "acars.own.2", "").unwrap().unwrap()[&id(1)], "");
        assert!(set(&ex, "0 7 1", "x").is_none());
        assert!(group(&Extras::new()).items.iter().all(|i| i.kind == Kind::Readonly && i.note == NOT_READ));
        assert_eq!(read([14_652_000; 8])[&id(0)], "", "outside the airband reads as none");
    }

    /// LINK-74: the record a write sends: only when a value changed, all eight in order.
    #[test]
    fn acars_3_2_record_write() {
        let base = read([0, 13_112_500, 0, 0, 0, 0, 0, 0]);
        assert_eq!(record_write(&base, &base), None);
        let want = set(&base, "acars.own.3", "131.650").unwrap().unwrap();
        let r = record_write(&base, &want).unwrap();
        assert_eq!(r.len(), ACARS_OWN_LEN);
        assert_eq!(read(core::array::from_fn(|i| u32::from_le_bytes(r[4 * i..4 * i + 4].try_into().unwrap()))), want);
        assert_eq!(record_write(&Extras::new(), &Extras::new()), None, "never read: nothing sent");
    }

    /// ACARS-3.2: through Radio Settings: its own set, diff and write plan (the record's write after the settings').
    #[test]
    fn acars_3_2_written_through_the_plan() {
        use crate::radioside::RadioSide;
        use crate::settings::{self, record_of};
        use ferrite_app::settings::Settings;
        let mut ex = settings::read_extras(&mut RadioSide::new());
        ex.extend(read([0; 8]));
        let base = record_of(&Settings::DEFAULT);
        let (want, want_ex) = settings::set(&base, &ex, "acars.own.1", "129.350").unwrap();
        assert_eq!(want, base, "not in the settings record");
        let p = settings::plan(&base, &ex, &want, &want_ex);
        assert!(p.problems.is_empty(), "{:?}", p.problems);
        assert_eq!(p.changes.len(), 1);
        assert_eq!(
            (p.changes[0].group.as_str(), p.changes[0].name.as_str(), p.changes[0].to.as_str()),
            ("ACARS frequencies", "Frequency 1", "129.350")
        );
        assert_eq!(p.ops.len(), 1);
        assert_eq!(p.ops[0].what, "acars");
        assert!(settings::set(&base, &ex, "acars.own.1", "200").is_err());
    }
}
