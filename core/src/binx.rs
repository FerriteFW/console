//! The RM-08's `.binX` update files, ported from Ferrite's `tools/binx.py` (and `tools/rm08.py`'s checks): the
//! XOR transform (its own inverse), the checks a file must pass before it goes to the radio, and `pack` for a flat
//! Ferrite image. Radtel's flasher sends a `.binX` as it is on disk; the bootloader decodes it.
//!
//! Layout (FINDINGS ".binX format"):
//! - 0x000-0x7FF plain (the vectors; the model tag `C8000       ` at 0x3E0 and 0x7E0);
//! - from 0x800 a repeating 0xA8-byte stride, its phase from file offset 0x818: +0x00-0x37 XOR "KDHT"[i % 4],
//!   +0x38-0x6F XOR "RBGI"[i % 4], +0x70-0xA7 plain; a byte equal to 0x00, 0xFF, the key byte or its complement is
//!   left as it is;
//! - the last 10 packets (560 bytes) plain (V0.14's; `pack` ends with at least 1 KB of 0xFF, which the XOR never
//!   changes, so the rule doesn't matter for our images).
//!
//! Nothing here talks to a radio.

pub const APP_BASE: u32 = 0x0800_4000;
/// The 1 MB part less the 16 KB bootloader.
pub const APP_MAX: usize = 0x0810_0000 - APP_BASE as usize;
pub const MODEL_TAG: &[u8; 12] = b"C8000       ";
pub const TAG_OFFSETS: [usize; 2] = [0x3E0, 0x7E0];
/// The bootloader's data bytes per packet.
pub const PACKET: usize = 56;
pub const PAD_MIN: usize = 1024;
pub const PLAIN_TAIL: usize = 10 * PACKET;
const ENC_START: usize = 0x800;
const PHASE: usize = 0x818;
const STRIDE: usize = 0xA8;
const SEG: usize = 0x38;
const KEYS: [Option<&[u8; 4]>; 3] = [Some(b"KDHT"), Some(b"RBGI"), None];

/// The transform with an explicit plain tail (binx.py's `crypt(buf, plain_tail=...)`).
pub fn crypt_tail(buf: &[u8], plain_tail: usize) -> Vec<u8> {
    let mut out = buf.to_vec();
    let end = out.len().saturating_sub(plain_tail).max(ENC_START);
    for i in ENC_START..end.min(out.len()) {
        let Some(key) = KEYS[((i - PHASE % STRIDE + STRIDE) % STRIDE) / SEG] else { continue };
        let (k, p) = (key[i % 4], out[i]);
        if p != 0x00 && p != 0xFF && p != k && p != k ^ 0xFF {
            out[i] = p ^ k;
        }
    }
    out
}

/// Encodes or decodes (the same operation) a whole file.
pub fn crypt(buf: &[u8]) -> Vec<u8> {
    crypt_tail(buf, PLAIN_TAIL)
}

/// The RM-08's menu icons end here: 24 tiles of 58 x 58 RGB565 from 0x08080000. Stock V0.16 carries them in its
/// own file; earlier stock files don't (the factory wrote them).
pub const ICONS_END: u32 = 0x080A_76C0;

/// A `.binX` in the form the bootloader takes. Stock V0.16 (Dec 2026) ships the image as Intel HEX text under the
/// same XOR (Radtel's HidBootloader 1.1.0 reads the HEX on the PC); that becomes the flat image packed the old way
/// (padded, encoded). Any other file is returned as it is. A HEX file starts with ':' (the first 2 KB are plain);
/// an image can't, since its first byte is the low byte of an 8-byte-aligned stack address.
pub fn normalize(file: &[u8]) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    if file.first() != Some(&b':') {
        return Ok(std::borrow::Cow::Borrowed(file));
    }
    let img = from_hex(&crypt(file))?;
    Ok(std::borrow::Cow::Owned(crypt(&pad(&img))))
}

/// Intel HEX (decoded) as a flat image from APP_BASE, gaps 0xFF, trailing 0xFF dropped. Every record's checksum is
/// checked; nothing below APP_BASE or past the flash is allowed; anything after the end record is ignored. Works on
/// bytes, so any input is refused rather than panicking.
pub fn from_hex(text: &[u8]) -> Result<Vec<u8>, String> {
    let (mut base, mut img, mut ended) = (0u32, Vec::<u8>::new(), false);
    let nib = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    for (n, line) in text.split(|c| *c == b'\r' || *c == b'\n').filter(|l| !l.is_empty()).enumerate() {
        let bad = || format!("HEX: line {} isn't a valid record", n + 1);
        let hex = line.strip_prefix(b":").ok_or_else(bad)?;
        if hex.len() % 2 != 0 || hex.len() < 10 {
            return Err(bad());
        }
        let b: Vec<u8> = hex.chunks(2).map(|p| Some(nib(p[0])? << 4 | nib(p[1])?)).collect::<Option<_>>().ok_or_else(bad)?;
        let (len, addr, kind) = (b[0] as usize, u16::from_be_bytes([b[1], b[2]]) as u32, b[3]);
        if b.len() != len + 5 || b.iter().fold(0u8, |s, x| s.wrapping_add(*x)) != 0 {
            return Err(bad());
        }
        let data = &b[4..4 + len];
        match kind {
            0 => {
                let at = base + addr;
                if at < APP_BASE || at as u64 + len as u64 > FLASH_END as u64 {
                    return Err(format!("HEX: data at {at:#010x}, outside the app area"));
                }
                let o = (at - APP_BASE) as usize;
                if img.len() < o + len {
                    img.resize(o + len, 0xFF);
                }
                img[o..o + len].copy_from_slice(data);
            }
            1 => {
                ended = true;
                break;
            }
            2 if len == 2 => base = (u16::from_be_bytes([data[0], data[1]]) as u32) << 4,
            4 if len == 2 => base = (u16::from_be_bytes([data[0], data[1]]) as u32) << 16,
            3 | 5 => {} // the start address: the vector table says it
            _ => return Err(bad()),
        }
    }
    if !ended {
        return Err("HEX: no end record".into());
    }
    while img.last() == Some(&0xFF) {
        img.pop();
    }
    if img.is_empty() {
        return Err("HEX: no data".into());
    }
    Ok(img)
}

fn u32le(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// Why `data` (a `.binX`, old or HEX ([`normalize`]), or its decoded image: the first 2 KB are plain in both) can't
/// go to an RM-08; empty when it can (`tools/rm08.py` `image_problems`, what `flash` refuses).
pub fn problems(data: &[u8]) -> Vec<String> {
    if data.starts_with(b"Rar!") || data.starts_with(b"PK\x03\x04") {
        return vec!["an archive (.rar or .zip): unpack it and choose the .binX inside".into()];
    }
    match normalize(data) {
        Ok(d) => problems_of(&d),
        Err(e) => vec![e],
    }
}

fn problems_of(data: &[u8]) -> Vec<String> {
    let mut bad = Vec::new();
    if data.len() <= ENC_START {
        return vec![format!("{} bytes: too short for an image", data.len())];
    }
    if data.len() > APP_MAX {
        bad.push(format!("{} bytes: more than the app area ({APP_MAX})", data.len()));
    }
    for off in TAG_OFFSETS {
        if &data[off..off + 12] != MODEL_TAG {
            bad.push(format!(
                "the model tag at {off:#05x} is {:?}, not \"C8000       \": not an RM-08 image",
                String::from_utf8_lossy(&data[off..off + 12])
            ));
        }
    }
    let (sp, reset) = (u32le(data, 0), u32le(data, 4));
    if !(0x2000_0000 < sp && sp <= 0x2003_8000) {
        bad.push(format!("initial stack {sp:#010x} not in SRAM"));
    }
    if !(reset & 1 == 1 && APP_BASE <= reset && (reset as u64) < APP_BASE as u64 + data.len() as u64) {
        bad.push(format!("reset vector {reset:#010x} not Thumb code inside the image at {APP_BASE:#010x}"));
    }
    bad
}

/// The end of the RM-08's MCU flash (960 KB): the bootloader writes nothing past it, and a read past it faults.
pub const FLASH_END: u32 = 0x080F_0000;
/// Where the bootloader looks for a staged update, and the magic that makes it install from there (binx.py).
pub const STAGED_AT: u32 = 0x0808_0000;
pub const STAGED_MAGIC: [u8; 2] = [0x5A, 0xA5];

/// binx.py's `check_image`, for a flat image (`pack`'s, a decoded `.binX`, an update file's RM-08 image): the model
/// tags, the stack in the 96 KB of RAM, the reset vector past the vector table, inside the 960 KB of flash, and no
/// staged-update magic where the bootloader would take it for one.
pub fn check_flat(raw: &[u8]) -> Vec<String> {
    if raw.len() < ENC_START + 16 {
        return vec![format!("too short: {} bytes", raw.len())];
    }
    let mut bad = Vec::new();
    for off in TAG_OFFSETS {
        if &raw[off..off + 12] != MODEL_TAG {
            bad.push(format!("the model tag at {off:#x} is not \"C8000       \""));
        }
    }
    let (sp, reset) = (u32le(raw, 0), u32le(raw, 4));
    if !(0x2000_0000 < sp && sp <= 0x2001_8000) {
        bad.push(format!("initial stack {sp:#010x} is not in RAM"));
    }
    if !(reset & 1 == 1 && APP_BASE + 0x100 <= reset && (reset as u64) < APP_BASE as u64 + raw.len() as u64) {
        bad.push(format!("reset vector {reset:#010x} is not Thumb code inside the image"));
    }
    if APP_BASE as u64 + raw.len() as u64 > FLASH_END as u64 {
        bad.push("runs past the end of the MCU's flash".into());
    }
    let o = (STAGED_AT - APP_BASE) as usize;
    if raw.get(o..o + 2) == Some(&STAGED_MAGIC[..]) {
        bad.push(format!("0xA55A at {STAGED_AT:#x}: the bootloader's staged-update magic (it would try to install from there)"));
    }
    bad
}

/// At least 1 KB of 0xFF, then up to a whole 56-byte packet.
pub fn pad(raw: &[u8]) -> Vec<u8> {
    let mut n = raw.len() + PAD_MIN;
    n += (PACKET - n % PACKET) % PACKET;
    let mut v = raw.to_vec();
    v.resize(n, 0xFF);
    v
}

/// A flat Ferrite image (load 0x08004000) as a `.binX`: checked, padded, encoded, round-tripped.
pub fn pack(raw: &[u8]) -> Result<Vec<u8>, Vec<String>> {
    let bad = check_flat(raw);
    if !bad.is_empty() {
        return Err(bad);
    }
    let padded = pad(raw);
    let enc = crypt(&padded);
    if crypt(&enc) != padded || enc[..ENC_START] != padded[..ENC_START] {
        return Err(vec!["the round trip failed".into()]);
    }
    Ok(enc)
}

/// The decoded image of a `.binX` (checked first).
pub fn decode(binx: &[u8]) -> Result<Vec<u8>, Vec<String>> {
    let binx = normalize(binx).map_err(|e| vec![e])?;
    let bad = problems_of(&binx);
    if !bad.is_empty() {
        return Err(bad);
    }
    Ok(crypt(&binx))
}

/// The bootloader's packets: 56 bytes each, the last zero-padded (Radtel's flasher).
pub fn packets(data: &[u8]) -> Vec<[u8; PACKET]> {
    data.chunks(PACKET)
        .map(|c| {
            let mut p = [0u8; PACKET];
            p[..c.len()].copy_from_slice(c);
            p
        })
        .collect()
}

/// The MCU dump's base (the reader's `mdump` from 0x08000000: the bootloader, then the app).
pub const MCU_BASE: u32 = 0x0800_0000;

/// Stock as it was on the radio (`tools/rm08.py stock-image`, BACKUP-16.2): Radtel's app (`stock`, its `.binX`
/// decoded, trailing 0xFF dropped) and, after it, what stock keeps in MCU flash past its own image (its menu icons at
/// 0x08080000, which no `.binX` carries), taken from the backup's MCU dump (`mcu`, 0x08000000 up). Only bytes from
/// APP_BASE up: the bootloader (0x08000000-0x08003FFF) is never part of it. The dump must be of this stock: the last
/// 128 KB of its app match the file's (the reader only wrote over the app's start). Returns the image from APP_BASE
/// and what it holds, one note a line.
pub fn stock_image(stock: &[u8], mcu: &[u8]) -> Result<(Vec<u8>, Vec<String>), String> {
    let stock = normalize(stock).map_err(|e| format!("the stock file isn't an RM-08 image: {e}"))?;
    let mut app = crypt(&stock);
    while app.last() == Some(&0xFF) {
        app.pop();
    }
    let bad = problems_of(&app);
    if !bad.is_empty() {
        return Err(format!("the stock file isn't an RM-08 image: {}", bad.join("; ")));
    }
    if APP_BASE as usize + app.len() > STAGED_AT as usize {
        // V0.16 and later carry the icons themselves (no earlier stock reaches 0x08080000): nothing from the backup
        if APP_BASE as usize + app.len() > FLASH_END as usize {
            return Err("the stock file runs past the end of the MCU's flash".into());
        }
        let notes = vec![
            format!("stock app with its icons {APP_BASE:#010x}-{:#010x} ({} bytes, all from the stock file)", APP_BASE as usize + app.len() - 1, app.len()),
            format!("bootloader {MCU_BASE:#010x}-{:#010x}: not in the file", APP_BASE - 1),
        ];
        return Ok((app, notes));
    }
    let need = (FLASH_END - MCU_BASE) as usize;
    if mcu.len() < need {
        return Err(format!("the MCU dump is {} bytes: it must reach {FLASH_END:#x}", mcu.len()));
    }
    let off = (APP_BASE - MCU_BASE) as usize; // the dump's offset of APP_BASE: never below it
    let tail = 0x2_0000usize;
    if app.len() < tail || off + app.len() > need || mcu[off + app.len() - tail..off + app.len()] != app[app.len() - tail..] {
        return Err("the backup's stock app doesn't match this stock file (another version?)".into());
    }
    let mut end = need;
    while end > off + app.len() && mcu[end - 1] == 0xFF {
        end -= 1;
    }
    let extra = &mcu[off + app.len()..end];
    let mut img = app.clone();
    img.extend_from_slice(extra);
    debug_assert!(APP_BASE as usize + img.len() <= FLASH_END as usize);
    let at = |o: usize| MCU_BASE as usize + o;
    let notes = vec![
        format!("stock app {APP_BASE:#010x}-{:#010x} ({} bytes, from the stock file)", APP_BASE as usize + app.len() - 1, app.len()),
        format!("from the backup {:#010x}-{:#010x} ({} bytes: the icons)", at(off + app.len()), at(end) - 1, extra.len()),
        format!("bootloader {MCU_BASE:#010x}-{:#010x}: not in the file", APP_BASE - 1),
    ];
    Ok((img, notes))
}

/// [`stock_image`] packed as a `.binX` (`rm08.py stock-image`'s file): padded with at least 1 KB of 0xFF to whole
/// packets and encoded. Not [`pack`]: stock's vectors aren't Ferrite's, so only [`problems`] holds for it.
pub fn stock_binx(stock: &[u8], mcu: &[u8]) -> Result<(Vec<u8>, Vec<String>), String> {
    let (img, notes) = stock_image(stock, mcu)?;
    Ok((crypt(&pad(&img)), notes))
}

#[cfg(test)]
pub(crate) fn test_image(n: usize) -> Vec<u8> {
    // binx.py's tests use random bytes; a fixed pattern here, the same in tests/unit/rm08usb.test.ts
    let mut raw: Vec<u8> = (0..n).map(|i| ((i * 13 + 5) & 0xFF) as u8).collect();
    raw[0..4].copy_from_slice(&0x2001_8000u32.to_le_bytes());
    raw[4..8].copy_from_slice(&(APP_BASE + 0x801).to_le_bytes());
    for off in TAG_OFFSETS {
        raw[off..off + 12].copy_from_slice(MODEL_TAG);
    }
    raw
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_core::sha256::sha256;

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn its_own_inverse() {
        for n in [0usize, 0x7FF, 0x800, 0x900, 5000, 123_457] {
            let x: Vec<u8> = (0..n).map(|i| (i.wrapping_mul(2654435761) >> 7) as u8).collect();
            assert_eq!(crypt(&crypt(&x)), x, "{n}");
        }
    }

    #[test]
    fn header_and_skip_rule() {
        let x: Vec<u8> = (0..256 * 40).map(|i| i as u8).collect();
        let y = crypt(&x);
        assert_eq!(y[..0x800], x[..0x800]);
        for i in 0x800..x.len() - PLAIN_TAIL {
            if x[i] == 0 || x[i] == 0xFF {
                assert_eq!(y[i], x[i]);
            }
        }
        assert_eq!(y[x.len() - PLAIN_TAIL..], x[x.len() - PLAIN_TAIL..]);
    }

    /// The keys' placement, packet by packet (binx.py's docstring): from packet 37 on, p % 3 == 1 "KDHT",
    /// p % 3 == 2 "RBGI", p % 3 == 0 plain.
    #[test]
    fn key_by_packet() {
        let x = vec![0x5Au8; 60 * PACKET];
        let y = crypt_tail(&x, 0);
        for p in 37..60 {
            let i = p * PACKET;
            let want = match p % 3 {
                1 => 0x5A ^ b"KDHT"[i % 4],
                2 => 0x5A ^ b"RBGI"[i % 4],
                _ => 0x5A,
            };
            assert_eq!(y[i], want, "packet {p}");
        }
    }

    /// A vector shared with the TypeScript side (tests/unit/rm08usb.test.ts) and with binx.py: the SHA-256 of
    /// `pack(test_image(20000))`, checked with `python3 -c 'import binx; ...'` when it was written.
    #[test]
    fn pack_vector() {
        let raw = test_image(20000);
        let enc = pack(&raw).unwrap();
        assert_eq!(enc.len(), 21056);
        assert_eq!(enc.len() % PACKET, 0);
        assert_eq!(enc[..0x800], raw[..0x800]);
        assert_eq!(crypt(&enc)[..raw.len()], raw[..]);
        assert!(crypt(&enc)[raw.len()..].iter().all(|&b| b == 0xFF));
        assert_eq!(crypt_tail(&enc, 0), crypt(&enc));
        assert_eq!(hex(&sha256(&enc)), PACK_VECTOR_SHA256);
        assert!(problems(&enc).is_empty());
        assert_eq!(decode(&enc).unwrap(), pad(&raw));
    }

    /// binx.py's `crypt` of 5,000 bytes `(i * 2654435761 >> 7) & 0xFF`, unpadded and untagged.
    #[test]
    fn crypt_vector() {
        let x: Vec<u8> = (0..5000u64).map(|i| ((i * 2654435761) >> 7) as u8).collect();
        assert_eq!(hex(&sha256(&crypt(&x))), "bdddc4adf0f9ddbc408d5210482ff925a7b03118e66a07a1d065ba82d192711c");
    }

    pub(crate) const PACK_VECTOR_SHA256: &str = "dad4bd23047b123ce6c1c51e57b4afe6eb638401b23fc6a61180a88294c016d3";

    #[test]
    fn refusals() {
        let mut raw = test_image(20000);
        raw[0x7E0..0x7E5].copy_from_slice(b"RT-95");
        assert!(pack(&raw).is_err());
        assert!(!problems(&raw).is_empty());
        let mut raw = test_image(20000);
        raw[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
        assert!(pack(&raw).is_err());
        assert!(!problems(&raw).is_empty());
        assert!(!problems(&test_image(20000)[..300]).is_empty());
        let mut big = test_image(20000);
        big.resize(APP_MAX + 1, 0xFF);
        assert!(!problems(&big).is_empty());
        let mut rt = test_image(20000);
        rt[0x3E0..0x3EC].copy_from_slice(b"RT-950      ");
        assert!(problems(&rt).iter().any(|p| p.contains("0x3e0")));
        assert!(decode(&rt).is_err());
    }

    #[test]
    fn packets_pad_the_last() {
        assert_eq!(packets(&[0u8; 435_064]).len(), 7769);
        let p = packets(&[1u8; 60]);
        assert_eq!(p.len(), 2);
        assert_eq!(p[1][..4], [1, 1, 1, 1]);
        assert!(p[1][4..].iter().all(|&b| b == 0));
    }

    /// BACKUP-16.2 (`rm08.py stock-image`): stock's app from its file and, after it, the icons from the MCU dump;
    /// never a byte below APP_BASE; refused for a dump of another stock, a short dump, a file that isn't the RM-08's.
    #[test]
    fn stock_with_icons() {
        let app = test_image(0x3_0000); // stock's app: a vector table and tags, 192 KB
        let stock = crypt(&pad(&app));
        let mut mcu = vec![0xFFu8; (FLASH_END - MCU_BASE) as usize];
        mcu[..0x4000].fill(0xB0); // the bootloader
        let off = (APP_BASE - MCU_BASE) as usize;
        mcu[off..off + app.len()].copy_from_slice(&app);
        mcu[off..off + 0x8000].fill(0x5E); // the reader over the app's start
        let icons = (0x0808_0000 - MCU_BASE) as usize;
        mcu[icons..icons + 1000].fill(0x42);
        let (img, notes) = stock_image(&stock, &mcu).unwrap();
        assert_eq!(img[..app.len()], app[..], "the app from the file, not the dump's reader");
        assert_eq!(img.len(), icons + 1000 - off, "to the icons' last byte");
        assert_eq!(img[icons - off..], [0x42; 1000]);
        assert_eq!(notes.len(), 3);
        let (bx, _) = stock_binx(&stock, &mcu).unwrap();
        assert_eq!(bx.len() % PACKET, 0);
        assert_eq!(crypt(&bx)[..img.len()], img[..]);
        assert!(problems(&bx).is_empty());
        let mut other = mcu.clone();
        other[off + app.len() - 10] ^= 1;
        assert!(stock_image(&stock, &other).unwrap_err().contains("doesn't match"));
        assert!(stock_image(&stock, &mcu[..0x8_0000]).unwrap_err().contains("must reach"));
        let mut rt = app.clone();
        rt[0x3E0..0x3EC].copy_from_slice(b"RT-950      ");
        assert!(stock_image(&crypt(&pad(&rt)), &mcu).unwrap_err().contains("isn't an RM-08 image"));
    }

    /// `img` (from APP_BASE) as stock V0.16 ships it: Intel HEX lines of 16 bytes with extended-address records, the
    /// end record, a few 0xFF after it, the whole file under the XOR.
    fn v016_file(img: &[u8]) -> Vec<u8> {
        let rec = |kind: u8, addr: u16, data: &[u8]| {
            let mut b = vec![data.len() as u8, (addr >> 8) as u8, addr as u8, kind];
            b.extend_from_slice(data);
            b.push(b.iter().fold(0u8, |s, x| s.wrapping_sub(*x)));
            format!(":{}\r\n", hex(&b).to_uppercase())
        };
        let mut t = String::new();
        let mut seg = u32::MAX;
        for (i, c) in img.chunks(16).enumerate() {
            let at = APP_BASE + (i * 16) as u32;
            if at >> 16 != seg {
                seg = at >> 16;
                t += &rec(4, 0, &(seg as u16).to_be_bytes());
            }
            t += &rec(0, at as u16, c);
        }
        t += &rec(5, 0, &(APP_BASE + 0x801).to_be_bytes());
        t += ":00000001FF\r\n";
        let mut f = t.into_bytes();
        f.extend_from_slice(&[0xFF; 28]);
        crypt(&f)
    }

    /// Stock V0.16's file (Intel HEX under the XOR) is taken like the old ones: checked, decoded, and repacked the
    /// old way for the bootloader; a damaged or misplaced record is refused.
    #[test]
    fn hex_binx_v016() {
        let img = test_image(0x1_0123);
        let file = v016_file(&img);
        assert_eq!(file[0], b':');
        assert!(problems(&file).is_empty(), "{:?}", problems(&file));
        assert_eq!(normalize(&file).unwrap().as_ref(), &crypt(&pad(&img))[..]);
        assert_eq!(decode(&file).unwrap()[..img.len()], img[..]);
        assert_eq!(crate::rm08install::image_kind(&file), "image");
        let old = crypt(&pad(&img));
        assert!(matches!(normalize(&old).unwrap(), std::borrow::Cow::Borrowed(_)), "an old file is left as it is");
        let mut text = crypt(&file);
        let at = text.windows(3).position(|w| w == b"\r\n:").unwrap() + 20; // inside the second record's data
        text[at] = if text[at] == b'0' { b'1' } else { b'0' };
        assert!(problems(&crypt(&text))[0].contains("isn't a valid record"));
        let low = test_image(0x900);
        let mut f = crypt(&v016_file(&low));
        let s = String::from_utf8_lossy(&f).replace(":020000040800F2", ":020000040700F3");
        f = s.into_bytes();
        assert!(problems(&crypt(&f))[0].contains("outside the app area"));
        assert!(problems(b"Rar!\x1a\x07\x01\x00 and the rest")[0].contains("unpack it"), "V0.16 comes as a .rar");
        // the reviewer's input: a multi-byte character in a record is refused, not a panic
        assert!(problems(b":0\xC3\xA9000000000\r\n:00000001FF")[0].contains("isn't a valid record"));
        assert!(problems(b":zz\r\n:00000001FF")[0].contains("isn't a valid record"));
        assert!(problems(b":00000001FF")[0].contains("no data"));
        // LF only, a lowercase end record and an extended segment address (type 02) are all valid Intel HEX
        let mut text = crypt(&file);
        let end = text.windows(11).position(|w| w == b":00000001FF").unwrap();
        text.truncate(end);
        let lf: Vec<u8> = text.iter().copied().filter(|c| *c != b'\r').collect();
        let mut v = lf.clone();
        v.extend_from_slice(b":00000001ff\n");
        assert_eq!(normalize(&crypt(&v)).unwrap().as_ref(), &old[..]);
        let s2 = String::from_utf8(lf).unwrap().replacen(":020000040800F2", ":020000020800F4\n:020000040800F2", 1);
        let mut v = s2.into_bytes();
        v.extend_from_slice(b":00000001FF");
        assert_eq!(normalize(&crypt(&v)).unwrap().as_ref(), &old[..]);
    }

    /// Stock V0.16 and later carry the menu icons, so the way back takes the whole image from the file, even with a
    /// backup made on an older stock (whose app doesn't match).
    #[test]
    fn stock_v016_icons_from_the_file() {
        let mut app = test_image((ICONS_END - APP_BASE) as usize + 0x900);
        let icons = (0x0808_0000 - APP_BASE) as usize;
        app[icons..icons + 1000].fill(0x42);
        let mut mcu = vec![0xFFu8; (FLASH_END - MCU_BASE) as usize];
        mcu[..0x4000].fill(0xB0);
        mcu[0x4000..0x4000 + 0x3_0000].fill(0x33); // an older stock's app
        let (img, notes) = stock_image(&v016_file(&app), &mcu).unwrap();
        assert_eq!(img, app);
        assert!(notes[0].contains("all from the stock file"));
        let (bx, _) = stock_binx(&v016_file(&app), &mcu).unwrap();
        assert_eq!(crypt(&bx)[..app.len()], app[..]);
        assert!(problems(&bx).is_empty());
    }

    /// The stock V0.16 file (`RM08_BINX16`, unpacked from its rar) decodes to the image in ~/Code/rm08, icons
    /// included, and makes the way back's file with no help from a backup's icons (never in the repository).
    #[test]
    fn stock_v016_when_present() {
        let (Ok(enc), Ok(home)) = (std::env::var("RM08_BINX16"), std::env::var("HOME")) else { return };
        let dec = std::path::Path::new(&home).join("Code/rm08/RM_08_V0.16_decoded.bin");
        if let (Ok(d), Ok(e)) = (std::fs::read(dec), std::fs::read(enc)) {
            assert!(problems(&e).is_empty(), "{:?}", problems(&e));
            assert_eq!(decode(&e).unwrap()[..d.len()], d[..]);
            let (img, notes) = stock_image(&e, &vec![0xFF; (FLASH_END - MCU_BASE) as usize]).unwrap();
            assert_eq!(img, d);
            assert!(notes[0].contains("all from the stock file"));
        }
    }

    /// The stock V0.14 file decodes to the known image, where those files are (never in the repository).
    #[test]
    fn stock_v014_when_present() {
        // the stock file lives in a zip there; `RM08_BINX` names it unpacked (binx.py's check-stock does the same)
        let (Ok(enc), Ok(home)) = (std::env::var("RM08_BINX"), std::env::var("HOME")) else { return };
        let dec = std::path::Path::new(&home).join("Code/rm08/RM08_V0.14_decoded.bin");
        if let (Ok(d), Ok(e)) = (std::fs::read(dec), std::fs::read(enc)) {
            assert_eq!(crypt(&e), d);
            assert_eq!(crypt(&d), e);
            assert!(problems(&e).is_empty());
        }
    }
}
