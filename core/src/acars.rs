//! Decoders › ACARS (ferrite ACARS-13, LINK-77, decision 588; Ferrite 0.9.15): the radio's ACARS list read over the
//! link, as Ferrite Pocket reads it. `ACARS` (0x39) empty answers the header (listening, the frequency, the count,
//! the list's version); with a message's index (0 the newest) and a text offset, the header, that message and its
//! text from the offset, at most 194 characters a frame, so a long joined message (ACARS-2.4) is read in steps.
//! Subscribed with mask 64, the radio sends the header as event kind 8 whenever it changes.
//!
//! Nothing about the format is copied: the layout's numbers are ferrite's (`ferrite_core::link::acars`), the labels'
//! names its `acars::label` (ACARS-10, the radio's words), a data report's kind its `acars::data_kind` (ACARS-4.3),
//! and the airline of a flight its `Msg::airline` rule over the airline list packed by its own packer (ACARS-6.1).

use ferrite_core::acars::{data_kind, label, label_text, trim_reg, DataKind, DEL};
use ferrite_core::link::acars::{FIXED, HEAD, LISTENING, TEXT};
use serde::Serialize;
use std::collections::BTreeMap;

/// What an empty `ACARS` answers (and event kind 8 carries).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Head {
    /// The radio is listening for ACARS now (ACARS-11: its screen open, the receiver on the frequency).
    pub listening: bool,
    /// The frequency listened on, else the one picked, in Hz (0: none yet).
    pub hz: u64,
    /// Messages held (up to 16, in RAM: ACARS-8).
    pub count: u8,
    /// Changes with every message heard or repeated, and when the list is cleared.
    pub version: u32,
}

/// The header from the start of an answer (or an event's payload after its kind byte); None when it's short.
pub fn head(b: &[u8]) -> Option<Head> {
    let b = b.get(..HEAD)?;
    Some(Head {
        listening: b[0] & LISTENING != 0,
        hz: u32::from_le_bytes([b[1], b[2], b[3], b[4]]) as u64 * 10,
        count: b[5],
        version: u32::from_le_bytes([b[6], b[7], b[8], b[9]]),
    })
}

/// One message as the radio keeps it (a block, or blocks joined), with the text this answer carries.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Message {
    /// Seconds since it came (the last time, for a repeat).
    pub ago_s: u32,
    pub crc_ok: bool,
    /// From a ground station (an uplink), not the aircraft.
    pub up: bool,
    /// The joined blocks ran past what the radio keeps (ACARS-2.4).
    pub cut: bool,
    /// A block was skipped, or the last never came.
    pub gaps: bool,
    /// Data for a machine, not words (ACARS-4.3).
    pub data: bool,
    /// The label as shown (`_d` for the general response).
    pub label: String,
    /// The label's short tag and meaning, as the radio names it (ACARS-10).
    pub tag: String,
    pub meaning: String,
    /// A data report's kind (ACARS-4.3), from the label and the text's start; empty for words.
    pub kind: String,
    pub mode: String,
    pub block: String,
    /// Blocks joined (1 for one block).
    pub blocks: u8,
    /// Heard again since (ACARS-4.1).
    pub repeats: u8,
    /// Characters with bad parity.
    pub parity: u8,
    /// The frequency it came on, in Hz.
    pub hz: u64,
    /// Registration, flight and message number, trimmed (empty: none).
    pub reg: String,
    pub flight: String,
    pub msgno: String,
    /// The airline's two-letter code from the flight (`Msg::airline`); empty when it has none.
    pub airline: String,
    /// The text's whole length.
    pub text_len: u16,
    /// The text from the offset asked, as far as this answer carries it: 7-bit ASCII, each byte one character
    /// (anything else a dot, CR and LF kept), so its length is the bytes read.
    pub text: String,
}

/// The characters of ACARS text: printable ASCII, CR and LF; anything else a dot (one character a byte).
pub fn text(b: &[u8]) -> String {
    b.iter().map(|&c| if c == b'\n' || c == b'\r' || (0x20..0x7F).contains(&c) { c as char } else { '.' }).collect()
}

/// A fixed field as text: printable ASCII up to a NUL, without the dots a registration is padded with, trimmed.
fn field(b: &[u8]) -> String {
    let b = &b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())];
    let s: String = b.iter().map(|&c| if (0x20..0x7F).contains(&c) { c as char } else { ' ' }).collect();
    s.trim_matches(|c| c == '.' || c == ' ').to_string()
}

/// The message of an `ACARS` answer with an index (the header first, then the message and its text); None when
/// it's short.
pub fn message(answer: &[u8]) -> Option<Message> {
    let b = answer.get(HEAD..)?;
    if b.len() < FIXED {
        return None;
    }
    let flags = b[4];
    let code = [b[5], b[6]];
    let chunk = &b[FIXED..b.len().min(FIXED + TEXT)];
    let named = label(code);
    let kind = if flags & ferrite_core::acars::DATA != 0 {
        match data_kind(code, chunk) {
            Some(DataKind::Named(n)) => n.to_string(),
            Some(DataKind::Sub(s)) => format!("data (#{})", String::from_utf8_lossy(&s)),
            None => "Data".to_string(),
        }
    } else {
        String::new()
    };
    let flight = field(&b[24..30]);
    let fb = flight.as_bytes();
    // the airline's code as the radio takes it (`Msg::airline`): letters or a digit with a letter, then more
    let airline =
        if fb.len() >= 3 && fb[..2].iter().all(u8::is_ascii_alphanumeric) && !fb[..2].iter().all(u8::is_ascii_digit) {
            flight[..2].to_ascii_uppercase()
        } else {
            String::new()
        };
    let one = |c: u8| if (0x20..0x7F).contains(&c) { (c as char).to_string() } else { String::new() };
    Some(Message {
        ago_s: u32::from_le_bytes([b[0], b[1], b[2], b[3]]),
        crc_ok: flags & ferrite_core::acars::CRC_BAD == 0,
        up: flags & ferrite_core::acars::UP != 0,
        cut: flags & ferrite_core::acars::CUT != 0,
        gaps: flags & ferrite_core::acars::GAP != 0,
        data: flags & ferrite_core::acars::DATA != 0,
        label: String::from_utf8_lossy(&label_text(code)).into_owned(),
        tag: named.tag.to_string(),
        meaning: named.meaning.to_string(),
        kind,
        mode: one(b[7]),
        block: if b[9] == DEL { String::new() } else { one(b[9]) },
        blocks: b[10],
        repeats: b[11],
        parity: b[12],
        hz: u32::from_le_bytes([b[13], b[14], b[15], b[16]]) as u64 * 10,
        reg: field(trim_reg(&b[17..24])),
        flight,
        msgno: field(&b[30..34]),
        airline,
        text_len: u16::from_le_bytes([b[34], b[35]]),
        text: text(chunk),
    })
}

/// The `ACARS` request: the header alone (no index), or message `index` (0 the newest) and its text from `offset`.
pub fn request(index: Option<u8>, offset: u16) -> Vec<u8> {
    match index {
        None => Vec::new(),
        Some(i) => {
            let o = offset.to_le_bytes();
            vec![i, o[0], o[1]]
        }
    }
}

/// The airline list's CSV (data.ferritefw.dev's `airlines/airlines.csv`) as IATA code -> name, read by ferrite's own
/// packer (the names cut as the radio's table has them). Empty when the list doesn't read.
pub fn airline_names(csv: &str) -> BTreeMap<String, String> {
    use ferrite_core::airlines::{HEADER, NAME, ROW};
    let Ok(t) = crate::airlines::pack(csv) else { return BTreeMap::new() };
    t.get(HEADER..)
        .unwrap_or_default()
        .as_chunks::<ROW>()
        .0
        .iter()
        .map(|r| {
            let n = &r[5..5 + NAME];
            let n = &n[..n.iter().position(|&c| c == 0).unwrap_or(NAME)];
            (String::from_utf8_lossy(&r[..2]).into_owned(), String::from_utf8_lossy(n).trim().to_string())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_core::acars::{Msg, CRC_BAD, DATA, UP};
    use ferrite_core::link::acars as la;
    use ferrite_core::link::MAX_PAYLOAD;

    /// An answer as the radio builds it (ferrite's own encoder).
    fn answer(m: &Msg, ago: u32, text: &[u8], offset: usize) -> Vec<u8> {
        let mut b = [0u8; MAX_PAYLOAD];
        let n = la::head(true, 13_155_000, 3, 7, &mut b);
        let k = la::msg(m, ago, text, offset, &mut b[n..]);
        b[..n + k].to_vec()
    }

    fn msg(label: &[u8; 2], flags: u8) -> Msg {
        let mut m = Msg::default();
        m.label = *label;
        m.reg = *b".C-FIUA";
        m.flight.copy_from_slice(b"AC0115");
        m.msgno.copy_from_slice(b"M01A");
        m.freq = 13_155_000;
        (m.mode, m.ack, m.block, m.flags, m.blocks, m.parity, m.repeats) = (b'2', 0x15, b'3', flags, 2, 1, 4);
        m
    }

    #[test]
    fn the_header() {
        let mut b = [0u8; 10];
        la::head(true, 13_155_000, 5, 0x0102_0304, &mut b);
        assert_eq!(head(&b), Some(Head { listening: true, hz: 131_550_000, count: 5, version: 0x0102_0304 }));
        la::head(false, 0, 0, 0, &mut b);
        assert_eq!(head(&b).map(|h| (h.listening, h.hz)), Some((false, 0)));
        assert_eq!(head(&b[..9]), None, "short");
    }

    #[test]
    fn a_message_and_its_fields() {
        let text = b"POSN49123W123158,0712,350\r\nCYVR,KSFO";
        let a = answer(&msg(b"H1", 0), 75, text, 0);
        let m = message(&a).unwrap();
        assert_eq!((m.ago_s, m.crc_ok, m.up, m.cut, m.gaps, m.data), (75, true, false, false, false, false));
        assert_eq!((m.label.as_str(), m.tag.as_str(), m.meaning.as_str()), ("H1", "TEXT", "Message to/from crew"));
        assert_eq!(
            (m.reg.as_str(), m.flight.as_str(), m.msgno.as_str(), m.airline.as_str()),
            ("C-FIUA", "AC0115", "M01A", "AC")
        );
        assert_eq!(
            (m.mode.as_str(), m.block.as_str(), m.blocks, m.repeats, m.parity, m.hz),
            ("2", "3", 2, 4, 1, 131_550_000)
        );
        assert_eq!((m.text_len as usize, m.text.as_bytes()), (text.len(), &text[..]));
        assert_eq!(message(&a[..HEAD + FIXED - 1]), None, "short");
    }

    #[test]
    fn flags_labels_and_data() {
        let m = message(&answer(&msg(&[b'_', DEL], UP | CRC_BAD), 1, b"", 0)).unwrap();
        assert_eq!(
            (m.up, m.crc_ok, m.label.as_str(), m.tag.as_str(), m.meaning.as_str()),
            (true, false, "_d", "ACK", "General response")
        );
        assert_eq!((m.text_len, m.text.as_str(), m.kind.as_str()), (0, "", ""));
        let m = message(&answer(&msg(b"H1", DATA), 1, b"- #DFB/A320", 0)).unwrap();
        assert_eq!((m.data, m.kind.as_str()), (true, "Aircraft data report"));
        let m = message(&answer(&msg(b"H1", DATA), 1, b"#ZZZ12", 0)).unwrap();
        assert_eq!(m.kind, "data (#ZZZ)");
        let m = message(&answer(&msg(b"B6", DATA), 1, b"/XYZ", 0)).unwrap();
        assert_eq!(m.kind, "ADS-C report");
        let m = message(&answer(&msg(b"7Q", 0), 1, b"x", 0)).unwrap();
        assert_eq!(
            (m.tag.as_str(), m.meaning.as_str()),
            ("AIRL", "Airline defined"),
            "a digit first: the airline's own"
        );
    }

    #[test]
    fn no_airline_without_a_flight_code() {
        let mut m = msg(b"H1", 0);
        m.flight = [0; 6];
        assert_eq!(message(&answer(&m, 1, b"", 0)).unwrap().airline, "");
        m.flight.copy_from_slice(b"123456");
        assert_eq!(message(&answer(&m, 1, b"", 0)).unwrap().airline, "", "two digits are no airline");
    }

    #[test]
    fn a_long_text_in_steps() {
        // ACARS-2.4: a joined message longer than a frame is read from where the last answer stopped
        let text: Vec<u8> = (0..500).map(|i| b'A' + (i % 26) as u8).collect();
        let mut got = String::new();
        while got.len() < text.len() {
            let m = message(&answer(&msg(b"H1", 0), 1, &text, got.len())).unwrap();
            assert!(!m.text.is_empty() && m.text.len() <= TEXT);
            got += &m.text;
        }
        assert_eq!(got.as_bytes(), &text[..]);
        assert_eq!(TEXT, 194, "LINK-77's 194 characters an answer");
    }

    #[test]
    fn odd_bytes_are_dots_one_each() {
        assert_eq!(text(b"A\x01B\xffC\r\n"), "A.B.C\r\n");
    }

    #[test]
    fn requests() {
        assert_eq!(request(None, 0), Vec::<u8>::new());
        assert_eq!(request(Some(3), 388), vec![3, 0x84, 0x01]);
    }

    #[test]
    fn airline_names_from_the_list() {
        let names = airline_names("iata,icao,name\nAC,ACA,Air Canada\nws,WJA,WestJet\n");
        assert_eq!(names.get("AC").map(String::as_str), Some("Air Canada"));
        assert_eq!(names.get("WS").map(String::as_str), Some("WestJet"));
        assert!(airline_names("nonsense").is_empty());
    }
}
