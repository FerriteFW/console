//! Install's recovery (console#177): the channels, zones, settings and contacts an earlier Ferrite left on a
//! radio's chip, read back from the backup Install takes before its clean start (BACKUP-1.6, BACKUP-2.2) clears
//! them.
//!
//! The backup is never written to the radio. It is decoded here with Ferrite's own record code (ferrite-store's
//! `records`, `settings`, `logs` and `scratch`, over the backup's bytes in memory), as layout migration reads a
//! chip: only records whose CRC checks out count, and a pending scratch rewrite is finished first, as the radio
//! would at power-on. A layout 2 chip goes through migration's translation ([`crate::migrate::translate`]) first;
//! another layout, or a move left half done, gives nothing, said plainly.
//!
//! What comes out is the `.ferrite` codeplug's own parts (channels.json, settings.json, contacts.json), so Console
//! saves them with its usual codeplug save and puts them back with each page's usual write: every record is built
//! again from them, so nothing of the old storage itself reaches the new one.

use crate::channels::{ChanView, Position, ZoneView};
use crate::migrate::{self, Copy, V2_REGIONS};
use crate::plan::{self, Set};
use crate::settings::{self as cset, Extras};
use ferrite_app::chan::{Name, NO_ZONE};
use ferrite_app::data::ZoneCfg;
use ferrite_app::persist::{Persist, SliceSource};
use ferrite_app::settings::Settings;
use ferrite_core::layout::{CONTACTS, LAYOUT_HEADER, LAYOUT_VERSION, MIGRATE_MARK, SCRATCH_RING, V2_HEADER};
use ferrite_store::io::Flash;
use ferrite_store::logs::Contacts;
use ferrite_store::records::{ch_decode, ch_held, ch_position, ch_addr, zone_addr, zone_decode, CH_LEN, ZONE_LEN};
use ferrite_store::store::{MARK_LEN, MARK_MAGIC};
use ferrite_store::{block, scratch, settings, Nor, NorError, SECTOR};
use serde::Serialize;
use std::collections::BTreeMap;

/// What the backup held, and the codeplug's parts made from it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Recovered {
    /// The storage layout the backup's data was in (2 or 3), or None when there was none Console can read.
    pub layout: Option<u16>,
    pub channels: u32,
    pub zones: u32,
    /// A settings record was found (its CRC good).
    pub settings: bool,
    pub contacts: u32,
    /// When nothing was found: why, in a sentence for the owner.
    pub why: String,
    /// Anything changed on the way (a channel whose zone wasn't there).
    pub notes: Vec<String>,
    /// The codeplug's parts (each as the part's own save writes it), present when something of it was found.
    pub parts: Parts,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Parts {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channels: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contacts: Option<String>,
}

impl Recovered {
    /// Anything to save or put back.
    pub fn any(&self) -> bool {
        self.channels > 0 || self.zones > 0 || self.settings || self.contacts > 0
    }
}

/// The backup's bytes as a NOR chip, in memory: reads past its end are erased, programs only clear bits. The
/// scratch recovery and the packed lists' mount may write to it; the backup itself is a copy and stays as it was.
struct Image(Vec<u8>);

impl Nor for Image {
    fn read(&mut self, addr: u32, buf: &mut [u8]) -> Result<(), NorError> {
        for (i, b) in buf.iter_mut().enumerate() {
            *b = self.0.get(addr as usize + i).copied().unwrap_or(0xFF);
        }
        Ok(())
    }
    fn start_program(&mut self, addr: u32, data: &[u8]) -> Result<(), NorError> {
        let s = self.0.get_mut(addr as usize..addr as usize + data.len()).ok_or(NorError)?;
        for (d, &b) in s.iter_mut().zip(data) {
            *d &= b;
        }
        Ok(())
    }
    fn start_erase(&mut self, addr: u32) -> Result<(), NorError> {
        self.0.get_mut(addr as usize..(addr + SECTOR) as usize).ok_or(NorError)?.fill(0xFF);
        Ok(())
    }
    fn busy(&mut self) -> Result<bool, NorError> {
        Ok(false)
    }
    fn pause() {}
    async fn pause_async() {}
}

/// Which layout the backup's Ferrite storage is in: its header's version (layout 3's place, then layout 2's), or
/// the migration mark of a move not finished (Err), or nothing (None).
fn layout_of(b: &[u8]) -> Result<Option<u16>, ()> {
    if let Some(v) = crate::install::ferrite_header(b, LAYOUT_HEADER.start as usize) {
        return Ok(Some(v));
    }
    if crate::install::ferrite_header(b, V2_HEADER.start as usize).is_some() {
        return Ok(Some(2));
    }
    let (s, e) = (MIGRATE_MARK.start as usize, (MIGRATE_MARK.end as usize).min(b.len()));
    let moving = (s..e).step_by(MARK_LEN).filter_map(|a| b.get(a..a + MARK_LEN)).any(|m| {
        u32::from_le_bytes([m[0], m[1], m[2], m[3]]) == MARK_MAGIC
            && u32::from_le_bytes([m[12], m[13], m[14], m[15]]) == crate::firmware::crc32(&m[..12])
    });
    if moving {
        Err(())
    } else {
        Ok(None)
    }
}

/// The chip as layout 3 lays it out: the backup itself, or a layout 2 backup moved by migration's translation.
fn as_layout3(b: &[u8], layout: u16) -> Result<(Vec<u8>, Vec<String>), String> {
    let size = b.len().max(SCRATCH_RING.end as usize);
    if layout == LAYOUT_VERSION {
        let mut v = b.to_vec();
        v.resize(size, 0xFF);
        return Ok((v, Vec::new()));
    }
    let regions = V2_REGIONS
        .iter()
        .filter_map(|&(s, n)| b.get(s as usize..(s + n) as usize).map(|d| (s, d.to_vec())))
        .collect();
    let t = migrate::translate(&Copy { layout: 2, uid: None, regions })?;
    let mut v = vec![0xFF; size];
    for r in &t.regions {
        v[r.start as usize..r.start as usize + r.data.len()].copy_from_slice(&r.data);
    }
    Ok((v, t.notes))
}

/// Install's recovery: the backup's old Ferrite data, decoded. `saved` and `radio` go in the parts as a save
/// writes them.
pub fn recover(backup: &[u8], saved: &str, radio: BTreeMap<String, String>) -> Recovered {
    let mut r = Recovered::default();
    let layout = match layout_of(backup) {
        Ok(Some(v)) => v,
        Ok(None) => {
            r.why = "The backup holds no Ferrite data Console can read.".into();
            return r;
        }
        Err(()) => {
            r.why = "The old Ferrite data was part way through a storage update, so Console can't read it safely.".into();
            return r;
        }
    };
    if layout != 2 && layout != LAYOUT_VERSION {
        r.why = if layout > LAYOUT_VERSION {
            format!("The old Ferrite data is in a newer storage layout ({layout}) than this Console reads: update Ferrite Console to read it.")
        } else {
            format!("The old Ferrite data is in storage layout {layout}, which Console can't read.")
        };
        return r;
    }
    let (img, notes) = match as_layout3(backup, layout) {
        Ok(x) => x,
        Err(e) => {
            r.why = format!("Console couldn't read the old Ferrite data: {e}");
            return r;
        }
    };
    r.layout = Some(layout);
    r.notes = notes;
    let f = Flash::new(Image(img));
    // A rewrite the radio was making when it was last switched off, finished as the radio would at power-on.
    let _ = block(scratch::recover(&f));

    // Zones: each held one at its number; a number below the last held one with no record (deleted, or never
    // named) still exists on the radio, with no name.
    let mut zrec: Vec<Option<(Name, ZoneCfg)>> = Vec::new();
    let mut z = [0u8; ZONE_LEN];
    for k in 0..ferrite_app::chan::MAX_ZONES {
        if f.read(zone_addr(k), &mut z).is_err() {
            break;
        }
        zrec.push(zone_decode(&z));
    }
    let n_zones = zrec.iter().rposition(|z| z.is_some()).map_or(0, |i| i + 1);
    let mut set = Set::default();
    let mut unnamed = Vec::new();
    for (i, z) in zrec[..n_zones].iter().enumerate() {
        let (name, cfg) = z.unwrap_or((Name::new(), ZoneCfg::default()));
        // A write needs a name (1 to 16 characters): a zone with none (deleted, or never named) gets its number's.
        let name = if name.as_bytes().is_empty() {
            unnamed.push((i + 1).to_string());
            format!("Zone {}", i + 1).into_bytes()
        } else {
            name.as_bytes().to_vec()
        };
        set.zones.push(ZoneView::of(i as u16, &name, &cfg));
    }
    match unnamed.len() {
        0 => {}
        1 => r.notes.push(format!("Zone {} had no name (deleted on the radio): it's named Zone {} now.", unnamed[0], unnamed[0])),
        _ => r.notes.push(format!("Zones {} had no names (deleted on the radio): each is named by its number now.", unnamed.join(", "))),
    }

    // Channels: each held record (its CRC, its format, a zone that can be), at its own number.
    let mut c = [0u8; CH_LEN];
    let mut lost_zone = 0;
    for num in 0..crate::channels::MAX_CHANNELS {
        if f.read(ch_addr(num), &mut c).is_err() || !ch_held(&c) {
            continue;
        }
        let Some(mut ch) = ch_decode(num, &c) else { continue };
        if ch.zone != NO_ZONE && ch.zone as usize >= n_zones {
            ch.zone = NO_ZONE;
            lost_zone += 1;
        }
        let mut v = ChanView::of(&ch);
        v.pos = ch_position(&c).map(|p| Position { lat: p.lat, lon: p.lon });
        set.channels.push(v);
    }
    if lost_zone > 0 {
        r.notes.push(format!("{lost_zone} channels named a zone that wasn't in the backup: they have no zone now."));
    }
    r.zones = set.zones.len() as u32;
    r.channels = set.channels.len() as u32;
    if r.channels > 0 || r.zones > 0 {
        match plan::backup(&set, saved, radio.clone()) {
            Ok(t) => r.parts.channels = Some(t),
            Err(p) => {
                r.notes.push(format!("The channels couldn't be kept: {} {}: {}", p.what, p.number, p.error));
                (r.channels, r.zones) = (0, 0);
            }
        }
    }

    // Settings: the newest record of the two copies whose CRC is good; its settings as the radio loads them.
    if let Ok(Some(s)) = settings::latest(&f) {
        let mut p = vec![0u8; s.len as usize];
        if s.len >= 2 && f.raw_read(s.at, &mut p).is_ok() {
            let n = (u16::from_le_bytes([p[0], p[1]]) as usize).min(p.len() - 2);
            let mut st = Settings::DEFAULT;
            st.mic_v2 = false; // VOX-15.1: a record from before 0.9.6 doesn't carry it
            st.load(&mut SliceSource(&p[2..2 + n]));
            st.mic_upgrade();
            st.sanitize();
            let rec = cset::record_of(&st);
            r.parts.settings = Some(cset::codeplug_part(&rec, &Extras::new(), saved, radio.clone()));
            r.settings = true;
        }
    }

    // Contacts: the packed list, each record's CRC good.
    let list = Contacts::new(CONTACTS.start);
    if block(list.0.mount(&f)).is_ok() {
        let found: Vec<_> = (0..list.0.len()).filter_map(|i| list.get(&f, i)).collect();
        if !found.is_empty() {
            r.contacts = found.len() as u32;
            let mut list: Vec<_> = found
                .iter()
                .map(|c| serde_json::json!({ "call": String::from_utf8_lossy(c.call.as_bytes()), "name": String::from_utf8_lossy(c.name.as_bytes()) }))
                .collect();
            list.sort_by(|a, b| a["call"].as_str().cmp(&b["call"].as_str()));
            let file = serde_json::json!({
                "format": "ferrite-console-contacts",
                "version": 1,
                "saved": saved,
                "radio": radio,
                "contacts": list,
            });
            r.parts.contacts = serde_json::to_string_pretty(&file).ok();
        }
    }

    if !r.any() {
        r.why = "The backup's old Ferrite data holds no channels, zones, settings or contacts Console can read.".into();
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_app::chan::Channel;
    use ferrite_app::data::{Contact, Data, NoData, Op, Pos};
    use ferrite_app::screens::alert::AlertInfo;
    use ferrite_app::slot::DEFAULT_CFG;
    use ferrite_app::App;
    use ferrite_store::records::NEW_ZONE;
    use ferrite_store::sim::{SimFlash, HIGH, LOW};
    use ferrite_store::store::header_bytes;
    use ferrite_store::FlashStore;
    use ferrite_ui::text::Buf;

    type Store = FlashStore<SimFlash, NoData>;

    fn chan(n: u16, zone: u16) -> Channel {
        let mut c = Channel { num: n, zone, rx: 14_400_000 + n as u32 * 125, name: [0; 16], cfg: DEFAULT_CFG, flags: 0, tones: 0 };
        c.set_name(format!("CH {n}").as_bytes());
        c
    }

    /// A whole-chip backup (4 MB) of a radio whose Ferrite store wrote: settings (callsign VA7REC), three zones, 40
    /// channels (one with a position, some in no zone), three contacts.
    fn backup() -> Vec<u8> {
        let st = Store::mount(SimFlash::new(), NoData);
        let set = Box::leak(Box::new(Settings::DEFAULT));
        let mut app = App::new(set, Box::leak(Box::new(AlertInfo::NONE)));
        app.settings_mut().set_callsign(b"VA7REC");
        app.settings_mut().setup_done = true;
        assert!(st.save(&app));
        for name in ["Local", "Repeaters", "Air"] {
            assert!(st.add_zone(name.as_bytes(), &NEW_ZONE));
        }
        for n in 0..40u16 {
            let zone = match n {
                0..=9 => 0,
                10..=29 => 1,
                30..=34 => 2,
                _ => NO_ZONE,
            };
            let pos = (n == 3).then_some(Pos { lat: 491_234_567, lon: -1_231_234_567 });
            assert!(st.put_with_position(chan(n * 2, zone), pos));
        }
        for call in ["VE7ABC", "VA7XYZ-9", "VE7AAA"] {
            assert!(st.request(Op::SaveContact(Contact { call: Buf::from(call.as_bytes()), name: Buf::from(b"Friend".as_slice()) })));
        }
        let mem = st.into_parts().0.mem;
        let mut chip = vec![0xFFu8; 4 << 20];
        chip[..LOW].copy_from_slice(&mem[..LOW]);
        let h = HIGH.start as usize;
        chip[h..HIGH.end as usize].copy_from_slice(&mem[LOW..LOW + (HIGH.end - HIGH.start) as usize]);
        chip
    }

    fn radio() -> BTreeMap<String, String> {
        BTreeMap::new()
    }

    /// console#177: a layout 3 backup gives every channel, zone, the settings and the contacts, counted right, as
    /// the codeplug's parts.
    #[test]
    fn layout_3_backup_recovers_everything() {
        let b = backup();
        assert_eq!(&b[..4], &header_bytes()[..4], "the store set up its header");
        let r = recover(&b, "2026-12-09T00:00:00Z", radio());
        assert_eq!(r.layout, Some(3));
        assert_eq!((r.channels, r.zones, r.settings, r.contacts), (40, 3, true, 3), "{:?}", r.notes);
        assert!(r.why.is_empty() && r.notes.is_empty(), "{:?} {:?}", r.why, r.notes);
        // The channels part restores to the same set, positions and zones included.
        let (set, _) = plan::restore(r.parts.channels.as_deref().unwrap()).unwrap();
        assert_eq!(set.zones.iter().map(|z| z.name.as_str()).collect::<Vec<_>>(), ["Local", "Repeaters", "Air"]);
        assert_eq!(set.channels.len(), 40);
        let c3 = set.channels.iter().find(|c| c.number == 7).unwrap();
        assert_eq!(c3.name, "CH 6");
        assert_eq!(c3.pos, Some(Position { lat: 491_234_567, lon: -1_231_234_567 }));
        // The settings part is a codeplug's (no PIN lock) with the callsign.
        let (rec, _) = cset::restore(r.parts.settings.as_deref().unwrap()).unwrap();
        assert_eq!(cset::settings_of(&rec).callsign.as_bytes(), b"VA7REC");
        let contacts: serde_json::Value = serde_json::from_str(r.parts.contacts.as_deref().unwrap()).unwrap();
        assert_eq!(contacts["format"], "ferrite-console-contacts");
        let calls: Vec<_> = contacts["contacts"].as_array().unwrap().iter().map(|c| c["call"].as_str().unwrap().to_string()).collect();
        assert_eq!(calls, ["VA7XYZ-9", "VE7AAA", "VE7ABC"]);
    }

    /// The parts round-trip: written again through the plan from an empty radio, then read back, they are the same
    /// set; the settings record reads back as the same settings.
    #[test]
    fn codeplug_parts_round_trip() {
        let r = recover(&backup(), "2026-12-09T00:00:00Z", radio());
        let text = r.parts.channels.unwrap();
        let (set, _) = plan::restore(&text).unwrap();
        let again = plan::backup(&set, "2026-12-09T00:00:00Z", radio()).unwrap();
        assert_eq!(again, text, "the channels part writes back as it read");
        let p = plan::plan(&Set::default(), &set);
        assert!(p.problems.is_empty(), "the write from a fresh radio runs clean: {:?}", p.problems);
        let s = r.parts.settings.unwrap();
        let (rec, b) = cset::restore(&s).unwrap();
        assert_eq!(cset::codeplug_part(&rec, &b.extras, &b.saved, b.radio.clone()), s);
    }

    /// Only records whose CRC checks out count: a channel, a zone and a contact with a flipped byte are left out,
    /// and a settings copy whose CRC fails leaves the older good one (here: none, so no settings).
    #[test]
    fn corrupt_records_are_skipped() {
        let mut b = backup();
        b[ch_addr(0) as usize + 32] ^= 0x01; // channel 1's name
        let z = zone_addr(2) as usize; // the last zone: the others keep their numbers
        b[z] ^= 0x01;
        let set = settings::latest(&Flash::new(Image(b.clone()))).unwrap().unwrap();
        b[set.at as usize + 4] ^= 0x01;
        b[CONTACTS.start as usize + 32 + 3] ^= 0x01; // the second contact: the packed list ends before it
        let r = recover(&b, "", radio());
        assert_eq!(r.channels, 39);
        assert_eq!(r.zones, 2);
        assert!(!r.settings || cset::settings_of(&cset::restore(r.parts.settings.as_deref().unwrap()).unwrap().0).callsign.as_bytes() != b"VA7REC");
        assert_eq!(r.contacts, 1);
        assert_eq!(r.notes, ["5 channels named a zone that wasn't in the backup: they have no zone now."]);
    }

    /// A layout 2 backup goes through migration's translation; a stock chip, a move half done and a newer layout
    /// give nothing, with the reason.
    #[test]
    fn other_layouts() {
        let mut chip = vec![0xFFu8; 4 << 20];
        let built = migrate::tests::build();
        for (s, d) in &built.copy.regions {
            chip[*s as usize..*s as usize + d.len()].copy_from_slice(d);
        }
        let r = recover(&chip, "", radio());
        assert_eq!(r.layout, Some(2));
        assert_eq!((r.channels, r.settings, r.contacts), (1000, true, 3), "{:?}", r.why);
        assert_eq!(r.zones, 7, "six zone numbers, and the split's new one");
        assert!(r.notes.iter().any(|n| n == "Zone 5 had no name (deleted on the radio): it's named Zone 5 now."), "{:?}", r.notes);
        let (set, _) = plan::restore(r.parts.channels.as_deref().unwrap()).unwrap();
        assert_eq!(set.zones[4].name, "Zone 5");
        let p = plan::plan(&Set::default(), &set);
        assert!(p.problems.is_empty(), "the write from a fresh radio runs clean: {:?}", p.problems);

        let stock = vec![0x5Au8; 4 << 20];
        let r = recover(&stock, "", radio());
        assert!(!r.any() && r.layout.is_none() && r.why.contains("no Ferrite data"), "{}", r.why);

        let mut moving = vec![0xFFu8; 4 << 20];
        let m = MIGRATE_MARK.start as usize;
        moving[m..m + MARK_LEN].copy_from_slice(&ferrite_store::store::mark_bytes(2));
        let r = recover(&moving, "", radio());
        assert!(!r.any() && r.why.contains("part way through"), "{}", r.why);

        let mut newer = backup();
        let mut h = header_bytes();
        h[4..6].copy_from_slice(&9u16.to_le_bytes());
        let c = crate::firmware::crc32(&h[..16]);
        h[16..20].copy_from_slice(&c.to_le_bytes());
        newer[..20].copy_from_slice(&h);
        let r = recover(&newer, "", radio());
        assert!(!r.any() && r.why.contains("newer storage layout (9)"), "{}", r.why);
    }
}
