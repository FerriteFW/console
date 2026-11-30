//! The radio's airline table (ACARS-6.1, decision 495): data.ferritefw.dev's list (`airlines/airlines.csv`, CC0),
//! packed by ferrite's own packer (`ferrite_core::airlines::pack_csv`, the bytes every `.ffw`'s `airlines.bin` has)
//! and written to the radio's AIRLINES region as the installer writes a part ([`crate::ffw::write_plan`]: erased,
//! programmed, read back by CRC, then the layout stamp, on which the radio restarts). The page compares the radio's
//! table (its header, then the rows' CRC read back) with the latest list's.

use crate::ffw::{self, Part};
use crate::migrate::Step;
use ferrite_core::airlines::{self as air, HEADER, ROW};
use ferrite_core::layout::AIRLINES;
use serde::Serialize;

/// A table's summary: its airlines and the rows' CRC-32 (the header's), which tells two tables apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Table {
    pub rows: u16,
    pub crc: u32,
    /// The rows' address and length on the radio, for the CRC read back that confirms them.
    pub rows_at: u32,
    pub rows_len: u32,
}

/// The list's CSV packed as the radio reads it.
pub fn pack(csv: &str) -> Result<Vec<u8>, String> {
    let mut out = vec![0u8; AIRLINES.len()];
    let p = air::pack_csv(csv, &mut out).ok_or("the airline list doesn't read (no iata, icao and name columns, or more than the radio holds)")?;
    if p.rows == 0 {
        return Err("the airline list has no airlines".into());
    }
    out.truncate(p.len);
    Ok(out)
}

/// A table's header (the first 16 bytes, from the radio or a packed table): None when it isn't one (an erased
/// region, another version, no rows or more than the region holds).
pub fn header(h: &[u8]) -> Option<Table> {
    let h = h.get(..HEADER)?;
    let rows = u16::from_le_bytes([h[6], h[7]]);
    if h[..4] != air::MAGIC || u16::from_le_bytes([h[4], h[5]]) != air::VERSION || rows == 0 || rows > air::MAX_ROWS {
        return None;
    }
    let crc = u32::from_le_bytes([h[8], h[9], h[10], h[11]]);
    Some(Table { rows, crc, rows_at: AIRLINES.start + HEADER as u32, rows_len: rows as u32 * ROW as u32 })
}

/// The raw writes that put `table` (from [`pack`]) on the radio: one part, then the stamp.
pub fn write_plan(table: &[u8]) -> Result<Vec<Step>, String> {
    if air::check_table(table).is_none() {
        return Err("not an airline table".into());
    }
    ffw::write_plan(&[Part { file: format!("spi/{}", air::FILE), addr: AIRLINES.start, data: table.to_vec() }])
}

/// The list's CSV as an update with one part (for the installer's writer: Console's `FfwFile`) and its raw writes.
pub fn update(csv: &str) -> Result<(ffw::Ffw, Vec<Step>), String> {
    let table = pack(csv)?;
    let steps = write_plan(&table)?;
    let manifest = ffw::Manifest {
        format: ffw::FORMAT.into(),
        build: String::new(),
        version: String::new(),
        model: ffw::MODEL.into(),
        kind: "airlines".into(),
        layout: ferrite_core::layout::LAYOUT_VERSION,
        files: Vec::new(),
    };
    let parts = vec![Part { file: format!("spi/{}", air::FILE), addr: AIRLINES.start, data: table }];
    Ok((ffw::Ffw { manifest, signed: None, btf: Vec::new(), parts }, steps))
}

/// ferrite's fixture list (ten airlines) and the table its packer made from it.
#[cfg(test)]
pub const FIXTURE_CSV: &str = include_str!("../../../ferrite/tools/mkairlines-fixture.csv");

#[cfg(test)]
mod tests {
    use super::*;

    /// ACARS-6.1: the list packs to the bytes ferrite's Python packer makes (its fixture), the header reads back,
    /// and the plan writes one part at 0x0C0000, read back by CRC, then stamps.
    #[test]
    fn acars_6_1_packs_and_plans() {
        let t = pack(FIXTURE_CSV).unwrap();
        assert_eq!(&t[..], &include_bytes!("../../../ferrite/tools/mkairlines-fixture.bin")[..]);
        let h = header(&t).unwrap();
        assert_eq!((h.rows, h.rows_at, h.rows_len), (10, 0x0C_0010, 290));
        assert_eq!(h.crc, crate::firmware::crc32(&t[HEADER..]));
        assert_eq!(header(&[0xFF; 16]), None, "erased");
        assert_eq!(header(&t[..10]), None);
        let plan = write_plan(&t).unwrap();
        assert_eq!(plan.iter().filter(|s| s.kind == "erase").map(|s| s.addr).collect::<Vec<_>>(), [0x0C_0000]);
        let crc = plan.iter().find(|s| s.kind == "crc").unwrap();
        assert_eq!((crc.addr, crc.len, crc.expect), (0x0C_0000, t.len() as u32, Some(crate::firmware::crc32(&t))));
        assert_eq!(plan.last().unwrap().kind, "stamp");
        assert!(write_plan(&t[..t.len() - 1]).is_err());
        assert!(pack("iata,icao,name\n").is_err(), "no airlines");
        assert!(pack("nothing here\n").is_err());
        let (f, steps) = update(FIXTURE_CSV).unwrap();
        assert_eq!((f.parts.len(), f.parts[0].data.len(), steps.len()), (1, t.len(), plan.len()));
    }
}
