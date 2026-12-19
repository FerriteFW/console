//! HTCommander's "all regions" channel file (`"format": "htcommander-regions"`, version 1) to and from the table.
//! HTCommander (Apache-2.0) programs Benshi-protocol radios (BTECH UV-Pro, Vero VR-N76 and others); the file holds
//! every region of such a radio with every channel slot, empty ones too. The format is read from its JSON; no code
//! of HTCommander's is used.
//!
//! - A region is a zone (its name), a channel slot `channelId` of region `index` is channel
//!   `index * channelCount + channelId + 1`, so the regions keep their layout (30 a region: 1-30, 31-60 ...). An
//!   empty slot (RX frequency 0) is left out.
//! - Frequencies are in Hz; TX equal to RX is simplex, within 10 MHz a shift, further a split. `txDisable` is RX
//!   only.
//! - Sub-audio: 1000 and up is CTCSS in 0.01 Hz (8850 = 88.5 Hz), 1-999 a DCS code written as its octal digits
//!   (23 = D023, normal polarity: the file has no inverted DCS), 0 none.
//! - `txAtMaxPower` High, `txAtMedPower` Mid, neither Low. `scan` off is skip. `bandwidth` 1 wide (FM, AM), 0
//!   narrow (NFM, NAM). Modulation 0 FM, 1 AM; DMR channels are skipped with a note.
//! - The flags Ferrite has no equivalent for (talk-around, the pre/de-emphasis bypass, mute, the fixed-field locks)
//!   are notes on the import, never dropped silently (issue #85).
//!
//! An export writes one region per zone that has channels, in zone order, and a last region "No zone" for the
//! channels in none; each region's channels in number order at slots 0, 1, 2 ... HTCommander writes a region's
//! slots past the file's as empty, and only as many regions and slots as the radio has.

use crate::channels::{mhz_text, ChanView, ZoneView, MAX_SHIFT};
use crate::chirp::ranges;
use crate::library::{clean_name, clean_zone_name, step_for};
use crate::plan::{check_channel, Set};
use crate::radioside::MAX_ZONES;
use ferrite_app::chan::MAX_CHANNELS;
use ferrite_app::slot::{DCS_FLAG, DCS_INV};
use serde::{Deserialize, Serialize};

pub const FORMAT: &str = "htcommander-regions";
/// The most slots a region gets on export (Benshi radios have 32 or fewer).
pub const MAX_SLOTS: usize = 32;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct File {
    format: String,
    version: u32,
    #[serde(default)]
    region_count: usize,
    #[serde(default)]
    channel_count: usize,
    #[serde(default)]
    regions: Vec<Region>,
}

#[derive(Deserialize, Serialize)]
struct Region {
    #[serde(default)]
    index: usize,
    #[serde(default)]
    name: String,
    #[serde(default)]
    channels: Vec<Chan>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct Chan {
    channel_id: usize,
    name: String,
    rx_freq: u64,
    tx_freq: u64,
    tx_sub_audio: u32,
    rx_sub_audio: u32,
    scan: bool,
    tx_at_max_power: bool,
    tx_at_med_power: bool,
    talk_around: bool,
    pre_de_emph_bypass: bool,
    sign: bool,
    tx_disable: bool,
    mute: bool,
    fixed_freq: bool,
    fixed_bandwidth: bool,
    fixed_tx_power: bool,
    tx_mod: u8,
    rx_mod: u8,
    bandwidth: u8,
}

/// Whether the text is an HTCommander regions file (its `format` marker), so the caller can pick this reader.
pub fn is_file(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with('{') && t.contains(FORMAT) && serde_json::from_str::<File>(text).is_ok_and(|f| f.format == FORMAT)
}

/// What an import gives: as CHIRP's import, the channels, notes and skipped count, and `zones`: the table's zones with a new
/// one after them for each region not already there by name (the channels' `zone` indexes this list).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct HtImport {
    pub channels: Vec<ChanView>,
    pub notes: Vec<String>,
    pub skipped: usize,
    pub zones: Vec<ZoneView>,
}

/// A sub-audio value to a tone word, or why not.
fn tone_of(v: u32) -> Result<u16, String> {
    match v {
        0 => Ok(0),
        1..=999 => {
            let digits = v.to_string();
            match u16::from_str_radix(&digits, 8) {
                Ok(c) if digits.len() <= 3 => Ok(DCS_FLAG | c),
                _ => Err(format!("sub-audio {v}: not a DCS code (000 to 777)")),
            }
        }
        _ => {
            let t = crate::channels::parse_tone(&format!("{}.{:02}", v / 100, v % 100)).map_err(|e| format!("sub-audio {v}: {e}"))?;
            Ok(t)
        }
    }
}

/// A tone word to sub-audio (`inverted`: a DCS code written normal, as the file has no inverted DCS).
fn sub_audio_of(t: u16, inverted: &mut bool) -> u32 {
    if t == 0 {
        0
    } else if t & DCS_FLAG == 0 {
        t as u32 * 10
    } else {
        *inverted |= t & DCS_INV != 0;
        format!("{:o}", t & 0x1FF).parse().unwrap_or(0)
    }
}

/// A file to channels; `zones` (the table's) gives a region the zone of its name, else a new one after them.
pub fn import(text: &str, zones: &[ZoneView]) -> Result<HtImport, String> {
    let f: File = serde_json::from_str(text).map_err(|e| format!("not an HTCommander regions file: {e}"))?;
    if f.format != FORMAT {
        return Err(format!("not an HTCommander regions file (format {:?})", f.format));
    }
    if f.version != 1 {
        return Err(format!("HTCommander regions file version {}: Console reads version 1", f.version));
    }
    let per = f.channel_count.max(f.regions.iter().flat_map(|r| r.channels.iter().map(|c| c.channel_id + 1)).max().unwrap_or(0));
    let mut out = HtImport { zones: zones.to_vec(), ..Default::default() };
    let mut regions: Vec<&Region> = f.regions.iter().collect();
    regions.sort_by_key(|r| r.index);
    for r in regions {
        let rname = if r.name.trim().is_empty() { format!("Region {}", r.index + 1) } else { r.name.clone() };
        let mut used = r.channels.iter().filter(|c| c.rx_freq != 0).peekable();
        if used.peek().is_none() {
            continue;
        }
        let zname = clean_zone_name(rname.trim());
        let zone = match out.zones.iter().position(|z| z.name.trim_end().eq_ignore_ascii_case(&zname)) {
            Some(i) => Some(i as u16),
            None if out.zones.len() < MAX_ZONES => {
                out.zones.push(ZoneView::new(out.zones.len() as u16 + 1, &zname));
                Some(out.zones.len() as u16 - 1)
            }
            None => {
                out.notes.push(format!("region {rname:?}: no zone left (the radio holds {MAX_ZONES}): its channels are in no zone"));
                None
            }
        };
        for c in used {
            let at = format!("{rname} slot {}", c.channel_id + 1);
            let mut note = |m: String| out.notes.push(format!("{at}: {m}"));
            let number = r.index * per + c.channel_id + 1;
            if number > MAX_CHANNELS as usize {
                note(format!("channel {number}: the radio has channels 1 to {MAX_CHANNELS}: skipped"));
                out.skipped += 1;
                continue;
            }
            if c.rx_mod >= 2 || c.tx_mod >= 2 {
                note("DMR: skipped".into());
                out.skipped += 1;
                continue;
            }
            if c.rx_freq % 10 != 0 || c.tx_freq % 10 != 0 {
                note("a frequency finer than 10 Hz: rounded".into());
            }
            let rx = ((c.rx_freq + 5) / 10) as u32;
            let tx = ((c.tx_freq + 5) / 10) as u32;
            let mut v = ChanView::new(number as u16, rx);
            v.name = clean_name(c.name.trim());
            if v.name != c.name.trim() {
                note(format!("name {:?} written {:?}", c.name, v.name));
            }
            v.step = step_for(rx).into();
            let wide = c.bandwidth == 1;
            v.mode = match (c.rx_mod, wide) {
                (1, true) => "AM",
                (1, false) => "NAM",
                (_, true) => "FM",
                (_, false) => "NFM",
            }
            .into();
            if c.tx_mod != c.rx_mod {
                note("TX modulation differs from RX: RX's kept".into());
            }
            (v.duplex, v.offset) = if tx == 0 || tx == rx {
                (String::new(), String::new())
            } else if tx.abs_diff(rx) <= MAX_SHIFT {
                ((if tx > rx { "+" } else { "-" }).into(), mhz_text(tx.abs_diff(rx)))
            } else {
                ("split".into(), mhz_text(tx))
            };
            v.rx_only = c.tx_disable || tx == 0;
            match (tone_of(c.rx_sub_audio), tone_of(c.tx_sub_audio)) {
                (Ok(r), Ok(t)) => {
                    v.rx_tone = crate::channels::tone_word(r);
                    v.tx_tone = crate::channels::tone_word(t);
                }
                (r, t) => {
                    for e in [r.err(), t.err()].into_iter().flatten() {
                        note(format!("{e}: tones left off"));
                    }
                }
            }
            v.power = (if c.tx_at_max_power {
                "High"
            } else if c.tx_at_med_power {
                "Mid"
            } else {
                "Low"
            })
            .into();
            v.skip = !c.scan;
            v.zone = zone;
            let not_kept: Vec<&str> = [
                (c.talk_around, "talk-around"),
                (c.pre_de_emph_bypass, "the pre/de-emphasis bypass"),
                (c.mute, "mute"),
                (c.fixed_freq || c.fixed_bandwidth || c.fixed_tx_power, "the fixed-field locks"),
            ]
            .into_iter()
            .filter_map(|(on, what)| on.then_some(what))
            .collect();
            if !not_kept.is_empty() {
                note(format!("{} not kept (Ferrite has no such setting)", not_kept.join(", ")));
            }
            if let Some(e) = check_channel(&v, out.zones.len() as u16) {
                note(format!("channel {number}: {e}: skipped"));
                out.skipped += 1;
                continue;
            }
            out.channels.push(v.normal().map_err(|e| format!("{at}: {e}"))?);
        }
    }
    out.channels.sort_by_key(|c| c.number);
    Ok(out)
}

/// A file as a table of its own: the regions as zones, the channels as [`import`] numbers them; with the notes.
pub fn to_set(text: &str) -> Result<(Set, HtImport), String> {
    let i = import(text, &[])?;
    Ok((Set { zones: i.zones.clone(), channels: i.channels.clone() }, i))
}

/// The import's channels as new zones at the end of the table's, a zone per region (its name, " 2" ... when the
/// table has it), each at free numbers as [`crate::chirp::into_new_zone`] places them: `room` says why it can't be.
pub fn into_new_zones(imp: &HtImport, table: &Set) -> crate::chirp::NewZone {
    let mut out = crate::chirp::NewZone::default();
    let mut t = table.clone();
    let mut groups: Vec<(String, Vec<ChanView>)> = Vec::new();
    for c in &imp.channels {
        let name = c.zone.and_then(|z| imp.zones.get(z as usize)).map_or("HTCommander".to_string(), |z| z.name.trim_end().to_string());
        match groups.iter_mut().find(|g| g.0 == name) {
            Some(g) => g.1.push(c.clone()),
            None => groups.push((name, vec![c.clone()])),
        }
    }
    let mut nums = Vec::new();
    for (name, list) in groups {
        let taken = |n: &str| t.zones.iter().any(|z| z.name.trim_end().eq_ignore_ascii_case(n));
        let mut zn = name.clone();
        for k in 2..=MAX_ZONES + 1 {
            if !taken(&zn) {
                break;
            }
            let sfx = format!(" {k}");
            let cut: String = name.chars().take(16 - sfx.len()).collect();
            zn = format!("{}{sfx}", cut.trim_end());
        }
        let nz = crate::chirp::into_new_zone(&list, &t, &zn);
        if !nz.room.is_empty() || !nz.name_error.is_empty() {
            out.room = format!("region {name:?}: {}", if nz.room.is_empty() { &nz.name_error } else { &nz.room });
            return out;
        }
        nums.extend(nz.channels.iter().map(|c| c.number));
        t.zones.extend(nz.zones.iter().cloned());
        t.channels.extend(nz.channels.iter().cloned());
        out.zones.extend(nz.zones);
        out.channels.extend(nz.channels);
    }
    if out.channels.is_empty() {
        out.room = "no channels to add".into();
    }
    nums.sort_unstable();
    out.numbers = ranges(&nums);
    out
}

/// What [`export`] gives: the file, the channels written, those left out by number, and notes.
#[derive(Clone, Debug, Default, Serialize)]
pub struct HtExport {
    pub text: String,
    pub channels: usize,
    pub regions: usize,
    pub left_out: Vec<u16>,
    pub notes: Vec<String>,
}

/// The table as an HTCommander regions file (issue #85: what doesn't go in is said).
pub fn export(set: &Set) -> HtExport {
    let mut rep = HtExport::default();
    let mut groups: Vec<(String, Vec<&ChanView>)> = set.zones.iter().map(|z| (z.name.trim_end().to_string(), Vec::new())).collect();
    let mut loose = Vec::new();
    let mut chans: Vec<&ChanView> = set.channels.iter().collect();
    chans.sort_by_key(|c| c.number);
    for c in chans {
        match c.zone.and_then(|z| groups.get_mut(z as usize)) {
            Some(g) => g.1.push(c),
            None => loose.push(c),
        }
    }
    groups.push(("No zone".into(), loose));
    let (mut unsupported, mut full, mut inverted_at) = (Vec::new(), Vec::new(), Vec::new());
    let mut regions = Vec::new();
    for (name, list) in groups.into_iter().filter(|g| !g.1.is_empty()) {
        let mut out = Vec::new();
        for v in list {
            let Ok(c) = v.channel() else {
                rep.left_out.push(v.number);
                continue;
            };
            let g = &c.cfg;
            let (rx_mod, wide) = match v.mode.as_str() {
                "FM" => (0, true),
                "NFM" => (0, false),
                "AM" => (1, true),
                "NAM" => (1, false),
                _ => {
                    unsupported.push(v.number);
                    rep.left_out.push(v.number);
                    continue;
                }
            };
            if out.len() >= MAX_SLOTS {
                full.push(v.number);
                rep.left_out.push(v.number);
                continue;
            }
            let tx = if g.split { g.offset.max(0) as u32 } else { (c.rx as i64 + g.offset as i64).clamp(0, u32::MAX as i64) as u32 };
            let mut inv = false;
            let ch = Chan {
                channel_id: out.len(),
                name: v.name.trim().to_string(),
                rx_freq: c.rx as u64 * 10,
                tx_freq: tx as u64 * 10,
                tx_sub_audio: sub_audio_of(g.tx_tone, &mut inv),
                rx_sub_audio: sub_audio_of(g.rx_tone, &mut inv),
                scan: !v.skip,
                tx_at_max_power: v.power == "High",
                tx_at_med_power: v.power == "Mid",
                sign: true,
                tx_disable: v.rx_only,
                tx_mod: rx_mod,
                rx_mod,
                bandwidth: wide as u8,
                ..Default::default()
            };
            if inv {
                inverted_at.push(v.number);
            }
            out.push(ch);
        }
        if !out.is_empty() {
            rep.channels += out.len();
            regions.push(Region { index: regions.len(), name, channels: out });
        }
    }
    rep.regions = regions.len();
    let per = regions.iter().map(|r| r.channels.len()).max().unwrap_or(0);
    let f = File { format: FORMAT.into(), version: 1, region_count: regions.len(), channel_count: per, regions };
    rep.text = serde_json::to_string_pretty(&f).unwrap_or_default();
    rep.left_out.sort_unstable();
    let plural = |n: usize| if n == 1 { "channel" } else { "channels" };
    let mut say = |list: &mut Vec<u16>, why: &str| {
        if !list.is_empty() {
            list.sort_unstable();
            rep.notes.push(format!("{} {} {why}: {}", list.len(), plural(list.len()), ranges(list)));
        }
    };
    say(&mut unsupported, "left out (HTCommander's radios have FM and AM only)");
    say(&mut full, &format!("left out (a region holds {MAX_SLOTS} at most)"));
    say(&mut inverted_at, "with an inverted DCS code written normal (the file has no inverted DCS)");
    rep
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(chans: &str) -> String {
        format!(r#"{{"format":"htcommander-regions","version":1,"regionCount":2,"channelCount":30,"regions":[{chans}]}}"#)
    }

    /// A region per zone, the slots' numbers, tones (CTCSS, DCS), power, shift and split, skip, RX only.
    #[test]
    fn reads_regions_and_channels() {
        let text = file(
            r#"{"index":0,"name":"GMRS","channels":[
                {"channelId":0,"name":"RES","rxFreq":464550000,"txFreq":464550000,"txSubAudio":6700,"rxSubAudio":6700,"scan":true,"txAtMaxPower":true,"bandwidth":1},
                {"channelId":1,"name":"","rxFreq":0,"txFreq":0},
                {"channelId":2,"name":"RPT","rxFreq":462550000,"txFreq":467550000,"txSubAudio":23,"rxSubAudio":23,"scan":false,"txAtMedPower":true,"bandwidth":0}]},
               {"index":1,"name":"Fire","channels":[
                {"channelId":4,"name":"AIR","rxFreq":168625000,"txFreq":0,"txSubAudio":0,"rxSubAudio":0,"txDisable":true,"bandwidth":0},
                {"channelId":5,"name":"SPL","rxFreq":159360000,"txFreq":170475000,"txSubAudio":11090,"rxSubAudio":0,"bandwidth":0,"talkAround":true}]}"#,
        );
        let i = import(&text, &[]).unwrap();
        let names: Vec<&str> = i.zones.iter().map(|z| z.name.as_str()).collect();
        assert_eq!(names, ["GMRS", "Fire"]);
        let n: Vec<u16> = i.channels.iter().map(|c| c.number).collect();
        assert_eq!(n, [1, 3, 35, 36], "region * 30 + slot + 1; the empty slot left out");
        let c = &i.channels[0];
        assert_eq!((c.mode.as_str(), c.rx_tone.as_str(), c.tx_tone.as_str(), c.power.as_str(), c.skip), ("FM", "67.0", "67.0", "High", false));
        let c = &i.channels[1];
        assert_eq!((c.mode.as_str(), c.duplex.as_str(), c.offset.as_str(), c.rx_tone.as_str(), c.power.as_str(), c.skip), ("NFM", "+", "5.00000", "D023N", "Mid", true));
        let c = &i.channels[2];
        assert!(c.rx_only && c.zone == Some(1) && c.power == "Low");
        let c = &i.channels[3];
        assert_eq!((c.duplex.as_str(), c.offset.as_str(), c.tx_tone.as_str(), c.rx_tone.as_str()), ("split", "170.47500", "110.9", "off"));
        assert!(i.notes.iter().any(|n| n.contains("talk-around")), "{:?}", i.notes);
    }

    /// A region whose name the table has goes in that zone; DMR is skipped with a note; another format refused.
    #[test]
    fn existing_zone_dmr_and_refusals() {
        let text = file(
            r#"{"index":0,"name":"gmrs","channels":[
                {"channelId":0,"name":"A","rxFreq":462562500,"txFreq":462562500,"bandwidth":1},
                {"channelId":1,"name":"D","rxFreq":446100000,"txFreq":446100000,"rxMod":2,"txMod":2}]}"#,
        );
        let i = import(&text, &[ZoneView::new(1, "Local"), ZoneView::new(2, "GMRS")]).unwrap();
        assert_eq!(i.zones.len(), 2, "no new zone");
        assert_eq!(i.channels[0].zone, Some(1));
        assert_eq!(i.skipped, 1);
        assert!(i.notes.iter().any(|n| n.contains("DMR")));
        assert!(import(r#"{"format":"other","version":1}"#, &[]).is_err());
        assert!(import(&text.replace("\"version\":1", "\"version\":2"), &[]).is_err());
        assert!(is_file(&text) && !is_file("Location,Name,Frequency"));
    }

    /// Export and import keep zones, frequencies, tones, power, skip and RX only; SSB is left out with a note.
    #[test]
    fn export_round_trip() {
        let text = file(
            r#"{"index":0,"name":"GMRS","channels":[
                {"channelId":0,"name":"RES","rxFreq":464550000,"txFreq":464550000,"txSubAudio":6700,"rxSubAudio":6700,"scan":true,"txAtMaxPower":true,"bandwidth":1},
                {"channelId":1,"name":"RPT","rxFreq":462550000,"txFreq":467550000,"txSubAudio":23,"rxSubAudio":23,"txAtMedPower":true}]},
               {"index":1,"name":"Fire","channels":[
                {"channelId":0,"name":"AIR","rxFreq":168625000,"txFreq":168625000,"txDisable":true,"scan":true}]}"#,
        );
        let (mut set, _) = to_set(&text).unwrap();
        let mut ssb = ChanView::new(200, 1_420_000);
        ssb.mode = "USB".into();
        set.channels.push(ssb);
        let e = export(&set);
        assert_eq!((e.channels, e.regions, e.left_out.as_slice()), (3, 2, &[200u16][..]));
        assert!(e.notes[0].contains("FM and AM only"), "{:?}", e.notes);
        let back = import(&e.text, &[]).unwrap();
        let strip = |v: &[ChanView]| v.iter().filter(|c| c.mode != "USB").map(|c| (c.name.clone(), c.rx.clone(), c.duplex.clone(), c.offset.clone(), c.rx_tone.clone(), c.tx_tone.clone(), c.power.clone(), c.skip, c.rx_only, c.zone)).collect::<Vec<_>>();
        assert_eq!(strip(&back.channels), strip(&set.channels));
    }

    /// An inverted DCS code is written normal, with a note; CTCSS in 0.01 Hz.
    #[test]
    fn export_tones() {
        let mut v = ChanView::new(1, 14_652_000);
        v.tx_tone = "D023I".into();
        v.rx_tone = "88.5".into();
        let e = export(&Set { zones: vec![], channels: vec![v] });
        assert!(e.text.contains("\"txSubAudio\": 23") && e.text.contains("\"rxSubAudio\": 8850"), "{}", e.text);
        assert!(e.notes.iter().any(|n| n.contains("inverted")));
        assert!(e.text.contains("\"name\": \"No zone\""));
    }

    /// New zones: one per region, named after it (" 2" when the table has that name), after the table's channels.
    #[test]
    fn new_zones_per_region() {
        let text = file(
            r#"{"index":0,"name":"GMRS","channels":[{"channelId":0,"name":"A","rxFreq":462562500,"txFreq":462562500,"bandwidth":1}]},
               {"index":1,"name":"Fire","channels":[{"channelId":0,"name":"B","rxFreq":168625000,"txFreq":168625000},
                                                    {"channelId":1,"name":"C","rxFreq":168650000,"txFreq":168650000}]}"#,
        );
        let mut table = Set { zones: vec![ZoneView::new(1, "GMRS")], channels: vec![ChanView::new(1, 14_652_000)] };
        table.channels[0].zone = Some(0);
        let i = import(&text, &table.zones).unwrap();
        let nz = into_new_zones(&i, &table);
        assert!(nz.room.is_empty(), "{}", nz.room);
        let names: Vec<&str> = nz.zones.iter().map(|z| z.name.as_str()).collect();
        assert_eq!(names, ["GMRS 2", "Fire"]);
        let got: Vec<(u16, Option<u16>)> = nz.channels.iter().map(|c| (c.number, c.zone)).collect();
        assert_eq!(got, [(2, Some(1)), (3, Some(2)), (4, Some(2))]);
        assert_eq!(nz.numbers, "2-4");
    }
}
