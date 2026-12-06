//! BACKUP-9.6: the radio's own `fdumpz` sender (ferrite_core::reader) against Console's receiver ([`Fdump`]) over a
//! simulated cable, on whole images: our radios' (FERRITE_DUMPS, a folder of raw 2/4/8 MB images) and images whose
//! stock data is filled with patterns (channel-like records, "FD" runs, noise). Every image must arrive whole.

use ferrite_console_core::install::Fdump;
use ferrite_core::reader::{self as r, Link, ZWork, ZCHUNK};
use std::collections::VecDeque;

static NAKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

struct Cable {
    fd: Fdump,
    rx: VecDeque<u8>,
    now: u32,
    error: Option<String>,
    done: bool,
    /// Cable errors: one byte in about `noise` flipped or a write's tail lost (0: a perfect cable).
    noise: u64,
    seed: u64,
}

impl Cable {
    fn step(&mut self, mut st: ferrite_console_core::install::FdStep) {
        loop {
            if let Some(e) = st.error.take() {
                self.error.get_or_insert(e);
                return;
            }
            if st.inflate {
                let z = self.fd.take_inflate();
                let out = miniz_oxide::inflate::decompress_to_vec(&z).unwrap_or_default();
                st = self.fd.inflated(&out);
                continue;
            }
            self.rx.extend(st.send.iter().copied());
            if st.nak {
                self.fd.resume();
                self.rx.push_back(r::NAK);
            }
            self.done |= st.done;
            return;
        }
    }
}

impl Link for Cable {
    fn write(&mut self, b: &[u8]) {
        if self.noise > 0 && b.len() > 16 && rng(&mut self.seed) % self.noise < b.len() as u64 {
            let mut v = b.to_vec();
            let at = (rng(&mut self.seed) % v.len() as u64) as usize;
            if rng(&mut self.seed) % 2 == 0 {
                v[at] ^= 0x5A; // a flipped byte
            } else {
                v.truncate(at); // the rest lost
            }
            let st = self.fd.feed(&v);
            return self.step(st);
        }
        let st = self.fd.feed(b);
        self.step(st);
    }
    fn getc(&mut self, ms: u32) -> Option<u8> {
        match self.rx.pop_front() {
            Some(b) => Some(b),
            None => {
                self.now += ms;
                // Console's own wait: a frame begun and not finished in its budget is asked again (a NAK)
                if self.fd.frame_budget_ms(230_400) > 0 && self.now % 1000 < ms {
                    let st = self.fd.timeout();
                    self.step(st);
                }
                self.rx.pop_front()
            }
        }
    }
    fn clear_rx(&mut self) {
        // only the host's sync words are ever dropped here; its ACKs come after the radio writes
        while self.rx.front().is_some_and(|&b| b != r::ACK && b != r::NAK && b != r::CAN) {
            self.rx.pop_front();
        }
    }
    fn ms(&mut self) -> u32 {
        self.now
    }
    fn pause(&mut self, ms: u32) {
        self.now += ms;
    }
}

fn send(img: &[u8]) -> Result<(), String> {
    send_noisy(img, 0, 1)
}

fn send_noisy(img: &[u8], noise: u64, seed: u64) -> Result<(), String> {
    let mut c = Cable { fd: Fdump::new_z(0, img.len() as u32), rx: VecDeque::new(), now: 0, error: None, done: false, noise, seed };
    c.rx.extend(b"FDS1");
    let mut buf = Box::new([0u8; ZCHUNK]);
    let mut z = Box::new(ZWork::new());
    let res = r::fdumpz_run(&mut c, &mut buf, &mut z, 0, img.len() as u32, |a, b| b.copy_from_slice(&img[a as usize..a as usize + b.len()]), |_, _| true);
    if noise > 0 {
        NAKS.fetch_add(c.fd.naks, std::sync::atomic::Ordering::Relaxed);
    }
    if let Some(e) = c.error {
        return Err(format!("host: {e}"));
    }
    res.map_err(|s| format!("radio stopped at {:06X}: {}", s.at, s.why))?;
    let got = c.fd.take_data();
    if got != img {
        let at = got.iter().zip(img).position(|(a, b)| a != b).unwrap_or(got.len().min(img.len()));
        return Err(format!("data differs at {at:06X} (got {} B of {})", got.len(), img.len()));
    }
    Ok(())
}

fn rng(seed: &mut u64) -> u64 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    *seed
}

#[test]
fn real_images_arrive_whole() {
    let Ok(dir) = std::env::var("FERRITE_DUMPS") else { return };
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        let img = std::fs::read(&p).unwrap();
        if ![2 << 20, 4 << 20, 8 << 20].contains(&img.len()) {
            continue;
        }
        let t = std::time::Instant::now();
        let r = send(&img);
        eprintln!("{}: {:?} in {:?}", p.display(), r, t.elapsed());
        assert!(r.is_ok(), "{}: {r:?}", p.display());
    }
}

#[test]
fn patterned_stock_data_arrives_whole() {
    let mut seed = 0x9E37_79B9_7F4A_7C15u64;
    for case in 0..24 {
        let mut img = vec![0xFFu8; 1 << 20];
        img[0xF000..0x10000].fill(0x5A); // calibration not blank
        let (s, e) = (0x10000usize, 0x10000 + ((rng(&mut seed) % 0x80000) as usize & !0xF) + 0x1000);
        for (k, b) in img[s..e].iter_mut().enumerate() {
            let x = rng(&mut seed);
            *b = match case % 6 {
                0 => x as u8,                                                         // noise
                1 => b"FD"[k % 2],                                                    // FD runs
                2 => [b'F', b'D', b'B', 0, (k >> 8) as u8, 0, 0x40, 0][k % 8],       // fake frame headers
                3 => if k % 32 < 12 { b"CH-NAME-0123"[k % 12] } else { (k / 32 * 125 + k % 32) as u8 }, // records
                4 => if x % 3 == 0 { 0xFF } else { (k % 7) as u8 * 0x11 },           // half-erased
                _ => [0x46, 0x44, 0x06, 0x15, 0x18, 0x0D, 0x3E, 0x20][x as usize % 8], // FD, ACK, NAK, CAN, CR, "> "
            };
        }
        let r = send(&img);
        assert!(r.is_ok(), "case {case} ({s:X}..{e:X}): {r:?}");
    }
}

#[test]
fn noisy_cable_with_patterned_data() {
    let mut seed = 0x1234_5678_9ABC_DEF1u64;
    let mut fails = Vec::new();
    for case in 0..60 {
        let mut img = vec![0xFFu8; 1 << 20];
        img[0xF000..0x10000].fill(0x5A);
        for (k, b) in img[0x10000..0x90000].iter_mut().enumerate() {
            let x = rng(&mut seed);
            *b = match case % 4 {
                0 => x as u8,
                1 => b"FD"[k % 2],
                2 => [b'F', b'D', b'Z', 0, (k >> 8) as u8, 0, 0x40, 0][k % 8],
                _ => [0x46, 0x44, 0x06, 0x15, 0x18, 0x0D][x as usize % 6],
            };
        }
        if let Err(e) = send_noisy(&img, 300_000, seed | 1) {
            fails.push(format!("case {case}: {e}"));
        }
    }
    let mut clean = Vec::new();
    for case in 0..20 {
        let mut img = vec![0xFFu8; 1 << 20];
        img[0xF000..0x10000].fill(0x5A);
        for b in img[0x10000..0x90000].iter_mut() {
            *b = 0x3C;
        }
        if let Err(e) = send_noisy(&img, 300_000, seed.wrapping_add(case) | 1) {
            clean.push(format!("plain case {case}: {e}"));
        }
    }
    eprintln!("patterned failures {}/60, plain failures {}/20, NAKs {}", fails.len(), clean.len(), NAKS.load(std::sync::atomic::Ordering::Relaxed));
    for f in fails.iter().chain(&clean).take(12) {
        eprintln!("  {f}");
    }
    assert!(fails.is_empty() && clean.is_empty());
}
