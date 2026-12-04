//! The event log over the link (`LOG_READ`, LINK-42; Appendix G "Event log records"): the Activity Log's rows.
//! Ages are seconds before the answer: the radio's clock may have no date, so the PC dates them from its own.

use crate::aprs::Rd;
use ferrite_core::link::{LOG_FIXED, LOG_POS, LOG_UNREAD};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// DEC-4.5 (LINK-42): the flags of a long page's records. Ferrite's own constants (`ferrite_core::link`) once the
/// firmware that sends them is what Console builds against; old firmware never sets them.
/// A long page's first record: its text goes on in later records.
pub const LOG_LONG: u8 = 4;
/// A long page's later part; its number, 1 to 3, in bits 4-5 ([`LOG_PART_SHIFT`]).
pub const LOG_PART: u8 = 8;
/// Where a [`LOG_PART`] record's part number sits in the flags.
pub const LOG_PART_SHIFT: u8 = 4;
/// DEC-4.5: how many newer records a long page's parts are looked for in (the radio's own window).
const PART_LOOK: u32 = 8;

/// INBOX-6.1: the `ago_s` of a record whose time the radio doesn't know (stored before a restart without GPS
/// time): `ferrite_app::data::AGO_UNKNOWN`, sent as it is. The page shows "Before restart"; the CSV leaves the time
/// blank.
pub const AGO_UNKNOWN: u32 = u32::MAX;

/// The sources a record names (LINK-42).
pub const SOURCES: [&str; 8] = ["APRS", "Pager", "SAME", "DSC", "AIS", "DTMF", "Selcall", "GPS"];

/// One record, with what its source's ID, x and y mean spelled out (`detail`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Record {
    pub seq: u32,
    pub ago_s: u32,
    pub source: String,
    pub slot: u8,
    /// "A", "B", "C" (or the number).
    pub slot_name: String,
    pub unread: bool,
    /// 10 Hz units, and as MHz text ("144.39000").
    pub freq: u32,
    pub mhz: String,
    pub id: u32,
    pub x: u16,
    pub y: u16,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub name: String,
    pub text: String,
    /// The ID, x and y as words for its source ("capcode 1234567, 1200 baud"), empty when they say nothing.
    pub detail: String,
    /// DEC-4.5: a long page's first record ([`LOG_LONG`]): its parts' text follows in newer records.
    #[serde(default)]
    pub long: bool,
    /// DEC-4.5: a long page's later part, 1 to 3 ([`LOG_PART`]); 0 for every other record.
    #[serde(default)]
    pub part: u8,
}

/// `LOG_READ`'s answer: the next sequence number, the records held, and these (newest first).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Page {
    pub next: u32,
    pub held: u16,
    pub records: Vec<Record>,
}

/// `LOG_READ`'s payload: records below `before` (0xFFFFFFFF from the newest), at most `max` (0: as many as fit).
pub fn read_payload(before: u32, max: u8) -> Vec<u8> {
    let mut p = before.to_le_bytes().to_vec();
    p.push(max);
    p
}

fn detail(source: u8, id: u32, x: u16, y: u16) -> String {
    match source {
        1 => format!("capcode {id}, {x} baud, function {y}"),
        3 => {
            let cat = ["routine", "safety", "urgency", "distress"].get(x as usize).copied().unwrap_or("?");
            format!("MMSI {id}, {cat}")
        }
        4 => format!("MMSI {id}, course {x}°, {:.1} kn", y as f64 / 10.0),
        6 => format!("unit {id}"),
        _ => String::new(),
    }
}

pub(crate) fn record(r: &mut Rd) -> Option<Record> {
    let fixed = r.bytes(LOG_FIXED)?;
    let mut f = Rd(fixed);
    let seq = f.u32()?;
    let ago_s = f.u32()?;
    let src = f.u8()?;
    let slot = f.u8()?;
    let flags = f.u8()?;
    let freq = f.u32()?;
    let id = f.u32()?;
    let x = f.u16()?;
    let y = f.u16()?;
    let (mut lat, mut lon) = (None, None);
    if flags & LOG_POS != 0 {
        lat = Some(r.i32()? as f64 / 1e7);
        lon = Some(r.i32()? as f64 / 1e7);
    }
    let name = r.text()?;
    let text = r.text()?;
    Some(Record {
        seq,
        ago_s,
        source: SOURCES.get(src as usize).map_or_else(|| format!("source {src}"), |s| s.to_string()),
        slot,
        slot_name: ["A", "B", "C"].get(slot as usize).map_or_else(|| slot.to_string(), |s| s.to_string()),
        unread: flags & LOG_UNREAD != 0,
        freq,
        mhz: format!("{}.{:05}", freq / 100_000, freq % 100_000),
        id,
        x,
        y,
        lat,
        lon,
        name,
        text,
        detail: detail(src, id, x, y),
        long: flags & LOG_LONG != 0,
        part: if flags & LOG_PART != 0 { (flags >> LOG_PART_SHIFT) & 3 } else { 0 },
    })
}

/// DEC-4.5: what each record shows as, in the same order: `None` for a long page's later part (never a row of its
/// own, joined or orphaned), else its text, a long page's first record's with its parts' joined on. The parts are
/// the next [`PART_LOOK`] newer records' from the same capcode, numbered 1, 2, 3 in turn: the join stops at a
/// missing part or at another page from that capcode. Records from old firmware (no flags) keep their own text.
pub fn joined(records: &[Record]) -> Vec<Option<String>> {
    let pager = SOURCES[1];
    let by_seq: HashMap<u32, &Record> = records.iter().map(|r| (r.seq, r)).collect();
    records
        .iter()
        .map(|head| {
            if head.part != 0 {
                return None;
            }
            let mut text = head.text.clone();
            if head.long && head.source == pager {
                let mut want = 1;
                for s in (1..=PART_LOOK).filter_map(|k| head.seq.checked_add(k)) {
                    let Some(e) = by_seq.get(&s) else { continue };
                    if e.source != pager || e.id != head.id {
                        continue; // another event in between
                    }
                    if e.part != want {
                        break; // a page of its own, or a part out of turn
                    }
                    text.push_str(&e.text);
                    want += 1;
                    if want > 3 {
                        break;
                    }
                }
            }
            Some(text)
        })
        .collect()
}

/// DEC-4.5: the rows to show: each long page as one record with its whole text, the parts dropped.
pub fn join(records: &[Record]) -> Vec<Record> {
    records.iter().zip(joined(records)).filter_map(|(r, t)| t.map(|text| Record { text, ..r.clone() })).collect()
}

pub fn parse_page(rest: &[u8]) -> Option<Page> {
    let mut r = Rd(rest);
    let next = r.u32()?;
    let held = r.u16()?;
    let n = r.u8()?;
    let records = (0..n).map(|_| record(&mut r)).collect::<Option<Vec<_>>>()?;
    Some(Page { next, held, records })
}

/// The rows as a CSV file (RFC 4180 quoting), dated by `times` (the PC's local time text for each, in order).
pub fn csv(records: &[Record], times: &[String]) -> String {
    let q = |s: &str| {
        if s.contains([',', '"', '\n', '\r']) {
            format!("\"{}\"", s.replace('"', "\"\""))
        } else {
            s.to_string()
        }
    };
    let mut out = String::from("time,seq,source,slot,frequency_mhz,name,text,detail,latitude,longitude,unread\r\n");
    for (i, r) in records.iter().enumerate() {
        let pos = |v: Option<f64>| v.map(|x| format!("{x:.5}")).unwrap_or_default();
        out.push_str(&format!(
            "{},{},{},{},{},{},{},{},{},{},{}\r\n",
            q(times.get(i).map_or("", |s| s.as_str())),
            r.seq,
            q(&r.source),
            r.slot_name,
            r.mhz,
            q(&r.name),
            q(&r.text),
            q(&r.detail),
            pos(r.lat),
            pos(r.lon),
            r.unread as u8
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::aprs::tests::ask_sample;
    use ferrite_core::link::msg;

    /// LINK-42: the sample store's log through ferrite's link session: newest first, every source's fields, paged
    /// by sequence number down to the oldest.
    #[test]
    fn log_pages_from_ferrites_session() {
        let (s, rest) = ask_sample(msg::LOG_READ, &read_payload(u32::MAX, 0));
        assert_eq!(s, 0);
        let p = parse_page(&rest).unwrap();
        assert!(p.records.len() >= 2 && p.held as usize >= p.records.len());
        assert!(p.records.windows(2).all(|w| w[0].seq > w[1].seq), "newest first");
        let last = p.records.last().unwrap().seq;
        let mut all = p.records.clone();
        let mut before = last;
        loop {
            let (_, rest) = ask_sample(msg::LOG_READ, &read_payload(before, 0));
            let q = parse_page(&rest).unwrap();
            if q.records.is_empty() {
                break;
            }
            before = q.records.last().unwrap().seq;
            all.extend(q.records);
        }
        assert_eq!(all.len(), p.held as usize);
        assert!(all.iter().any(|r| r.source == "Pager" && r.detail.starts_with("capcode")));
        let c = csv(&all[..1], &["2026-10-20 12:00".into()]);
        assert!(c.starts_with("time,seq") && c.lines().count() == 2);
    }

    #[test]
    fn csv_quotes() {
        let r = Record {
            seq: 1,
            ago_s: 0,
            source: "APRS".into(),
            slot: 2,
            slot_name: "C".into(),
            unread: true,
            freq: 14_439_000,
            mhz: "144.39000".into(),
            id: 0,
            x: 0,
            y: 0,
            lat: Some(45.5),
            lon: Some(-75.25),
            name: "VA3RTX".into(),
            text: "Net, \"8 pm\"".into(),
            detail: String::new(),
            long: false,
            part: 0,
        };
        let c = csv(&[r], &["t".into()]);
        assert!(c.contains("\"Net, \"\"8 pm\"\"\""), "{c}");
        assert!(c.contains("45.50000,-75.25000,1"));
    }

    /// INBOX-6.1: a record whose time the radio doesn't know comes through as AGO_UNKNOWN, not as an age; its
    /// position too (the sample log has none since decision 276).
    #[test]
    fn unknown_age_passes_through() {
        let mut p = vec![];
        p.extend(5u32.to_le_bytes()); // next
        p.extend(1u16.to_le_bytes()); // held
        p.push(1); // records
        p.extend(4u32.to_le_bytes()); // seq
        p.extend(AGO_UNKNOWN.to_le_bytes());
        p.extend([0, 2, LOG_POS]); // APRS, slot C, a position
        p.extend(14_439_000u32.to_le_bytes());
        p.extend(0u32.to_le_bytes());
        p.extend([0; 4]); // x, y
        p.extend(454_000_000i32.to_le_bytes());
        p.extend((-757_000_000i32).to_le_bytes());
        p.extend([2, b'V', b'A', 0]); // name "VA", empty text
        let page = parse_page(&p).unwrap();
        assert_eq!(page.records[0].ago_s, AGO_UNKNOWN);
        assert_eq!((page.records[0].lat, page.records[0].lon), (Some(45.4), Some(-75.7)));
        assert!(csv(&page.records, &["".into()]).lines().nth(1).unwrap().starts_with(",4,APRS"));
    }

    fn page(seq: u32, id: u32, flags: u8, text: &str) -> Record {
        let mut p = vec![];
        p.extend((seq + 1).to_le_bytes());
        p.extend(1u16.to_le_bytes());
        p.push(1);
        p.extend(seq.to_le_bytes());
        p.extend(60u32.to_le_bytes());
        p.extend([1, 2, flags]); // Pager, slot C
        p.extend(43_962_500u32.to_le_bytes());
        p.extend(id.to_le_bytes());
        p.extend(1200u16.to_le_bytes());
        p.extend(3u16.to_le_bytes());
        p.push(0); // no name
        p.push(text.len() as u8);
        p.extend(text.as_bytes());
        parse_page(&p).unwrap().records.remove(0)
    }

    fn other(seq: u32) -> Record {
        Record { seq, source: "APRS".into(), id: 0, text: "Net at 8".into(), ..page(seq, 0, 0, "") }
    }

    fn chunk(c: char) -> String {
        std::iter::repeat_n(c, 64).collect()
    }

    /// DEC-4.5: the flags parse into `long` and `part`; a page of 64 characters is a row of its own, as from old
    /// firmware.
    #[test]
    fn long_page_flags_parse() {
        let head = page(10, 1234, LOG_UNREAD | LOG_LONG, "a");
        assert!(head.long && head.unread && head.part == 0);
        let p = page(11, 1234, LOG_PART | 2 << LOG_PART_SHIFT, "b");
        assert!(!p.long && !p.unread && p.part == 2);
        let one = page(12, 1234, LOG_UNREAD, &chunk('x'));
        assert_eq!(join(std::slice::from_ref(&one)), vec![one.clone()]);
    }

    /// DEC-4.5: a three-part page (four records) with another event between its parts is one row with the whole
    /// text, newest first as the log; the other event stays.
    #[test]
    fn long_page_joins_across_other_events() {
        let recs = vec![
            page(15, 1234, LOG_PART | 3 << LOG_PART_SHIFT, "dd"),
            page(14, 1234, LOG_PART | 2 << LOG_PART_SHIFT, &chunk('c')),
            other(13),
            page(12, 1234, LOG_PART | 1 << LOG_PART_SHIFT, &chunk('b')),
            page(11, 1234, LOG_UNREAD | LOG_LONG, &chunk('a')),
        ];
        let rows = join(&recs);
        assert_eq!(rows.iter().map(|r| r.seq).collect::<Vec<_>>(), [13, 11]);
        assert_eq!(rows[1].text, format!("{}{}{}dd", chunk('a'), chunk('b'), chunk('c')));
        assert_eq!(rows[1].text.len(), 194);
        assert!(rows[1].unread);
        assert_eq!(rows[0], recs[2]);
    }

    /// DEC-4.5: a missing part 2 stops the join (part 3 isn't added after it); a page of its own from the same
    /// capcode stops it too.
    #[test]
    fn long_page_stops_at_a_gap() {
        let recs = vec![
            page(13, 1234, LOG_PART | 3 << LOG_PART_SHIFT, "c"),
            page(12, 1234, LOG_PART | 1 << LOG_PART_SHIFT, "b"),
            page(11, 1234, LOG_LONG, "a"),
        ];
        assert_eq!(join(&recs).iter().map(|r| r.text.as_str()).collect::<Vec<_>>(), ["ab"]);
        let recs = vec![
            page(13, 1234, LOG_PART | 1 << LOG_PART_SHIFT, "x"),
            page(12, 1234, LOG_LONG, "new"),
            page(11, 1234, LOG_LONG, "old"),
        ];
        assert_eq!(join(&recs).iter().map(|r| r.text.as_str()).collect::<Vec<_>>(), ["newx", "old"]);
    }

    /// DEC-4.5: parts whose first record is gone (the log wrapped) show nowhere; parts further than eight
    /// records on aren't joined.
    #[test]
    fn orphan_parts_hidden() {
        let recs = vec![other(14), page(13, 1234, LOG_PART | 2 << LOG_PART_SHIFT, "c"), page(12, 1234, LOG_PART | 1 << LOG_PART_SHIFT, "b")];
        assert_eq!(join(&recs).iter().map(|r| r.seq).collect::<Vec<_>>(), [14]);
        let recs = vec![page(20, 1234, LOG_PART | 1 << LOG_PART_SHIFT, "far"), page(11, 1234, LOG_LONG, "a")];
        assert_eq!(join(&recs).iter().map(|r| r.text.as_str()).collect::<Vec<_>>(), ["a"]);
    }

    /// Old firmware sets no long-page flags: every record shows as it came, pages from one capcode included.
    #[test]
    fn records_without_flags_unchanged() {
        let recs = vec![page(3, 1234, 0, "two"), other(2), page(1, 1234, LOG_UNREAD, "one")];
        assert_eq!(join(&recs), recs);
        assert_eq!(joined(&recs), [Some("two".into()), Some("Net at 8".into()), Some("one".into())]);
    }
}
