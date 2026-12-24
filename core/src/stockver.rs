//! BACKUP-17: which stock version a backup is from, so Back to stock can name the file to choose. A stock image
//! carries its version as text ("Ver1.00", the hardware's, then "Ver0.30"); an RM-08 backup holds stock's whole app, so
//! its text too. An RT-950 Pro backup holds none of stock's code, but its manifest says where stock kept the SSB patch
//! (INST-10.1), and that address differs in every version seen.
use crate::{binx, firmware, install};
use serde::Serialize;

/// Where the RT-950 Pro's stock application starts in the MCU.
const APP_BASE: u32 = 0x0800_3000;
/// Stock's version text: the hardware's version, a NUL, then the firmware's.
const HARDWARE: &[u8] = b"Ver1.00\0Ver";

/// The MCU address of the SSB patch in each RT-950 Pro stock version (from Radtel's own files).
const SSB_AT: [(u32, &str); 6] = [
    (0x0802_BBC0, "V0.15"),
    (0x0802_C2E8, "V0.18"),
    (0x0802_CE40, "V0.21"),
    (0x0802_B8A0, "V0.27"),
    (0x0802_CAC4, "V0.29"),
    (0x0802_E64C, "V0.30"),
];

/// The stock version text in an unpacked image or an MCU dump ("V0.30"); None when there is none, or two differ.
pub fn version(img: &[u8]) -> Option<String> {
    let mut found: Option<&[u8]> = None;
    for at in 0..img.len().saturating_sub(HARDWARE.len() + 4) {
        if img[at] != b'V' || !img[at..].starts_with(HARDWARE) {
            continue;
        }
        let v = &img[at + HARDWARE.len()..at + HARDWARE.len() + 4];
        if !(v[0].is_ascii_digit() && v[1] == b'.' && v[2].is_ascii_digit() && v[3].is_ascii_digit()) {
            continue;
        }
        if found.is_some_and(|f| f != v) {
            return None;
        }
        found = Some(v);
    }
    found.map(|v| format!("V{}", String::from_utf8_lossy(v)))
}

/// The RT-950 Pro stock version that keeps the SSB patch at `addr`.
pub fn version_at(addr: u32) -> Option<&'static str> {
    SSB_AT.iter().find(|(a, _)| *a == addr).map(|(_, v)| *v)
}

/// What a stock file says of itself: its version, and where it keeps the SSB patch (a `.BTF` only; 0 for none).
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct StockFile {
    pub version: Option<String>,
    pub ssb: u32,
}

/// A stock `.BTF` (RT-950 Pro) or `.binX` (RM-08).
pub fn stock_file(file: &[u8]) -> StockFile {
    if let Ok((img, _)) = firmware::unpack(file) {
        let (off, records) = install::ssb_find(&img);
        return StockFile { version: version(&img), ssb: if records >= 500 { APP_BASE + off as u32 } else { 0 } };
    }
    StockFile { version: binx::decode(file).ok().and_then(|img| version(&img)), ssb: 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_17_version_text() {
        assert_eq!(version(b"\x21\0\0\0Ver1.00\0Ver0.16\0Hardw").as_deref(), Some("V0.16"));
        assert_eq!(version(b"Ver1.00\0Ver0.16\0 Ver1.00\0Ver0.16\0").as_deref(), Some("V0.16"), "twice the same");
        assert_eq!(version(b"Ver1.00\0Ver0.16\0 Ver1.00\0Ver0.15\0"), None, "two that differ");
        assert_eq!(version(b"Ver1.00\0Verx.16\0 Ver0.16"), None);
        assert_eq!(version(b""), None);
    }

    #[test]
    fn backup_17_version_by_address() {
        assert_eq!(version_at(0x0802_E64C), Some("V0.30"));
        assert_eq!(version_at(0x0802_CAC4), Some("V0.29"));
        assert_eq!(version_at(0), None);
        assert_eq!(stock_file(b"not a stock file"), StockFile::default());
    }

    /// The stock files kept beside the checkout, when they are there: each one's text and patch address agree.
    #[test]
    fn backup_17_stock_files_agree() {
        fn walk(d: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("btf")) {
                    out.push(p);
                }
            }
        }
        let mut files = Vec::new();
        walk(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../firmware/stock")), &mut files);
        for p in files {
            let f = stock_file(&std::fs::read(&p).unwrap());
            let v = f.version.as_deref().expect("a version");
            assert!(p.file_name().unwrap().to_string_lossy().contains(v), "{p:?}: {v}");
            assert_eq!(version_at(f.ssb), Some(v), "{p:?}");
        }
    }
}
