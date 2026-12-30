//! The RM-08's whole-chip backup, install and way back over its USB (BACKUP-16, UPD-34; ferrite's `tools/rm08.py`
//! `dump-mcu` / `dump-spi` / `install` / `restore` / `erase-ferrite` and `tools/restorer.py`), the parts Console's
//! Install page needs beyond the RT-950 Pro's (core/src/install.rs, whose reader console, `fdumpz`, backup checks and
//! `STOCK_RESTORE` plan it reuses):
//!
//! - which image a `.binX` is ([`image_kind`]): the reader (its help's `fdump`), the restorer (its mark), or another;
//! - the MCU dump: `sys`'s flash size, `mdump` in 64 KB chunks, each read twice and compared ([`MCU_CHUNK`]);
//! - the clean install's erase (BACKUP-2.2, BACKUP-16.5: [`erase_plan`]): Ferrite's own data, inside the ranges the
//!   restorer names, never calibration, the bootloader's fonts or the update area, read back blank;
//! - the way back's stock image with its icons: `binx::stock_binx` (`rm08.py stock-image`).
//!
//! Nothing here talks to a radio.

use crate::binx;
use crate::firmware;
use crate::install::{self, never_written, RestoreOp, RestorePlan, RestoreStart, OP_CRC, OP_ERASE, READER_MARK, RESTORER_MARK, SECTOR};
use ferrite_core::layout::WRITABLE;

/// The MCU dump's chunk: each read twice, kept only when both reads agree (BACKUP-16.1).
pub const MCU_CHUNK: u32 = 0x1_0000;
/// The reads of each chunk that must agree.
pub const MCU_PASSES: usize = 2;

/// BACKUP-2.2: Ferrite's own data, erased for a clean install (layout 3): the layout header and settings, the
/// presets, HF state and satellites, the pager names, the migration mark, channels through waypoints, the event log
/// and the scratch ring. Kept: the trims (0x003000), the SSB patch (0x008000), the text pack and every part's region
/// (tools/restorer.py `FERRITE_DATA`).
pub const FERRITE_DATA: [(u32, u32); 6] =
    [(0x00_0000, 0x00_3000), (0x00_4000, 0x00_8000), (0x00_C000, 0x00_D000), (0x00_E000, 0x00_F000), (0x01_0000, 0x09_0000), (0x2C_0000, 0x30_0000)];

/// What a `.binX` holds: "reader" (its help names `fdump`: read only by construction), "restorer" (its mark,
/// BACKUP-16.2), "image" (any other RM-08 image), or "" when it isn't an RM-08 file.
pub fn image_kind(file: &[u8]) -> &'static str {
    let Ok(img) = binx::decode(file) else { return "" };
    let has = |m: &[u8]| img.windows(m.len()).any(|w| w == m);
    if has(READER_MARK) {
        "reader"
    } else if has(RESTORER_MARK) {
        "restorer"
    } else {
        "image"
    }
}

/// `sys`'s MCU flash size in bytes ("... flash 960 KB ..."), at most 1 MB; None without one.
pub fn sys_flash(line: &str) -> Option<u32> {
    let i = line.find("flash ")?;
    let n: u32 = line[i + 6..].split_whitespace().next()?.parse().ok()?;
    (line[i + 6..].split_whitespace().nth(1) == Some("KB") && n > 0).then(|| n.min(1024) * 1024)
}

/// The `mdump` line for `n` bytes at `addr`.
pub fn mdump_command(addr: u32, n: u32) -> String {
    format!("mdump {addr:#x} {n}\r")
}

/// One chunk of the MCU dump from `mdump`'s answer: every line at the next address, its byte sum right, then
/// `dump: end`; None when it doesn't add up (read it again).
pub fn parse_mcu_chunk(text: &str, addr: u32, n: u32) -> Option<Vec<u8>> {
    if !text.contains("dump: end") {
        return None;
    }
    install::parse_mdump_range(text, addr, n as usize)
}

/// BACKUP-2.2, BACKUP-16.5: the restorer's requests that erase Ferrite's own data ([`FERRITE_DATA`] inside the
/// ranges `START` named, cut to `layout::WRITABLE`, whole sectors, never calibration, the boot fonts or the update
/// area), each range then read back by CRC as erased. Nothing else is written.
pub fn erase_plan(radio: &RestoreStart) -> RestorePlan {
    let mut ranges = Vec::new();
    for &(a, b) in &FERRITE_DATA {
        for &(s, e) in &radio.ranges {
            for w in &WRITABLE {
                let (s, e) = (a.max(s).max(w.start), b.min(e).min(w.end).min(radio.chip));
                let s = s.div_ceil(SECTOR as u32) * SECTOR as u32;
                let e = e / SECTOR as u32 * SECTOR as u32;
                if s < e {
                    ranges.push((s, e));
                }
            }
        }
    }
    ranges.sort();
    ranges.dedup();
    let mut ops: Vec<RestoreOp> = Vec::new();
    let mut bytes = 0;
    for &(s, e) in &ranges {
        for sec in (s..e).step_by(SECTOR) {
            if never_written(sec, SECTOR as u32) {
                continue;
            }
            ops.push(install::op("erase", OP_ERASE, sec, SECTOR as u32, &[], None));
            bytes += SECTOR as u32;
        }
        let blank = firmware::crc32(&vec![0xFF; (e - s) as usize]);
        ops.push(install::op("crc", OP_CRC, s, e - s, &[], Some(blank)));
    }
    let problems = if ranges.is_empty() { vec!["the restorer named nothing Console may erase".to_string()] } else { vec![] };
    RestorePlan { ops, ranges, bytes, problems, confirm_uid: None }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_core::layout::{BOOT_FONTS, CALIBRATION, UPDATE_AREA};

    fn start() -> RestoreStart {
        // The restorer's START: the chip and layout 3's WRITABLE (ferrite_core::restore)
        RestoreStart { chip: 4 << 20, cal_crc32: 0, ranges: WRITABLE.iter().map(|r| (r.start, r.end)).collect(), uid: None }
    }

    #[test]
    fn images_are_told_apart() {
        let mut raw = binx::test_image(20_000);
        assert_eq!(image_kind(&binx::pack(&raw).unwrap()), "image");
        raw[0x1000..0x1000 + 26].copy_from_slice(b"fdump <addr> <len> [baud]\n");
        assert_eq!(image_kind(&binx::pack(&raw).unwrap()), "reader");
        let mut raw = binx::test_image(20_000);
        raw[0x1200..0x1200 + RESTORER_MARK.len()].copy_from_slice(RESTORER_MARK);
        assert_eq!(image_kind(&binx::pack(&raw).unwrap()), "restorer");
        assert_eq!(image_kind(&[0; 100]), "");
    }

    #[test]
    fn sys_says_the_flash() {
        assert_eq!(sys_flash("v0.9  FreeRTOS 11  clock HEXT 8 MHz  reset cause 00  flash 960 KB  uid 3F2A"), Some(960 * 1024));
        assert_eq!(sys_flash("flash 2048 KB"), Some(1 << 20));
        assert_eq!(sys_flash("no size"), None);
        assert_eq!(mdump_command(0x0801_0000, 65536), "mdump 0x8010000 65536\r");
    }

    #[test]
    fn a_chunk_needs_its_end() {
        let b: Vec<u8> = (0..64u8).collect();
        let line = |a: u32, d: &[u8]| format!("{a:X}:{}*{:02X}\r\n", d.iter().map(|x| format!("{x:02X}")).collect::<String>(), d.iter().fold(0u8, |s, &x| s.wrapping_add(x)));
        let text = line(0x0800_0000, &b[..32]) + &line(0x0800_0020, &b[32..]);
        assert_eq!(parse_mcu_chunk(&text, 0x0800_0000, 64), None, "no dump: end yet");
        assert_eq!(parse_mcu_chunk(&(text.clone() + "dump: end\r\n"), 0x0800_0000, 64), Some(b.clone()));
        let bad = text.replacen("*", "*0", 1);
        assert_eq!(parse_mcu_chunk(&(bad + "dump: end\r\n"), 0x0800_0000, 64), None);
    }

    /// BACKUP-2.2: only Ferrite's own data, never calibration, the trims, the SSB patch, the parts, the boot fonts or
    /// the update area; each range read back blank.
    #[test]
    fn the_erase_keeps_everything_else() {
        let p = erase_plan(&start());
        assert!(p.problems.is_empty());
        let erased: Vec<u32> = p.ops.iter().filter(|o| o.kind == "erase").map(|o| o.addr).collect();
        for a in &erased {
            assert!(FERRITE_DATA.iter().any(|&(s, e)| (s..e).contains(a)), "{a:#x}");
            assert!(!never_written(*a, SECTOR as u32));
            assert!(!CALIBRATION.contains(a) && !BOOT_FONTS.contains(a) && !UPDATE_AREA.contains(a));
            assert!(!(0x3000..0x4000).contains(a) && !(0x8000..0xC000).contains(a) && !(0x9_0000..0x2C_0000).contains(a), "{a:#x}");
        }
        assert_eq!(erased.len(), (0x3000 + 0x4000 + 0x1000 + 0x1000 + 0x8_0000 + 0x4_0000) / 0x1000);
        let crcs: Vec<_> = p.ops.iter().filter(|o| o.kind == "crc").collect();
        assert_eq!(crcs.len(), p.ranges.len());
        assert!(crcs.iter().all(|c| c.expect == Some(firmware::crc32(&vec![0xFF; c.len as usize]))));
        // The radio naming less: only what it names
        let mut s = start();
        s.ranges = vec![(0x01_0000, 0x02_0000)];
        let p = erase_plan(&s);
        assert_eq!(p.ranges, [(0x01_0000, 0x02_0000)]);
        s.ranges = vec![(0x0E_0000, 0x15_D000)];
        assert!(!erase_plan(&s).problems.is_empty(), "the fonts: nothing to erase");
    }
}
