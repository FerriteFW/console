//! The RM-08's stock-side USB protocols, ported from Ferrite's `tools/rm08.py` (its reference; the facts and what
//! is still a guess are in Ferrite's `tools/RM08-USB.md`):
//!
//! - [`Flasher`]: a `.binX` through Radtel's HID bootloader: `0x01 "BOOTLOADER"`, `0x04` with the packet count,
//!   `0x03` per 56-byte packet (`arg` = its index), `0x45` to finish; each waits for ACK (0x06), 1 s per reply, at
//!   most 4 sends (3 resends); a data error (0xE2) is resent, 0xE1 / 0xE3 / 0xE4 or a bad reply stop at once.
//! - [`EnterBootloader`]: 'U' (stock's app after its handshake and version, or Ferrite after its handshake: both
//!   acknowledge and jump to the bootloader).
//! - [`Backup`]: stock's settings area, 0x0000-0xFFFF of the SPI flash, through CPS 'R' (2,048 reads of 32 bytes):
//!   handshake, 0x02, 'F', 'R'..., 'E'. The nine windows stock answers from RAM, not flash, are marked.
//!
//! Read only towards stock by construction: no write, erase, picture or package command exists here ('W', 'T',
//! 'X', 0x13, 0x12 / 0x05 / 0x06 packages, 0x10 pictures), which `core/tests/rm08usb.rs` checks in the source.
//!
//! Each is a machine without I/O: [`Step::Send`] a report and wait up to `wait_ms` for one reply, then call
//! `reply` with it or `timeout`; [`Step::Wait`] means that reply wasn't for us (keep waiting out the same time).

use serde::Serialize;

use crate::binx;
use crate::usbhid::{
    self, decode, request, status, status_text, Firmware, ACK, APP_HELLO, BOOT_HELLO, CPS_END, CPS_READ, CPS_SESSION,
    CPS_TO_BOOTLOADER, CPS_VERSION, E_DATA, HANDSHAKE, REPORT_LEN,
};

/// The bootloader's commands (the flasher's; FINDINGS "USB update protocol").
pub const BL_DATA: u8 = 0x03;
pub const BL_COUNT: u8 = 0x04;
pub const BL_FINISH: u8 = 0x45;

/// How long a reply may take before the request goes again (Radtel's flasher: 5 ticks of 200 ms).
pub const REPLY_MS: u32 = 1000;
/// The flasher's sends per request (the first and 3 resends).
pub const FLASH_SENDS: u8 = 4;
/// A backup read's sends (a read is harmless to repeat).
pub const READ_SENDS: u8 = 3;

pub const BACKUP_END: u32 = 0x1_0000;
pub const READ_LEN: usize = 32;
/// The 'R' addresses stock answers from RAM structures, not the SPI flash (V0.14 0x0801CFB0).
pub const RAM_WINDOWS: [u16; 9] = [0x8000, 0x8020, 0x9000, 0x9020, 0x9040, 0xB000, 0xB020, 0xB040, 0xB060];

/// What to do next.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "step", rename_all = "lowercase")]
pub enum Step {
    /// Write this report (64 bytes, ID first), then wait for one reply.
    Send { report: Vec<u8>, wait_ms: u32 },
    /// The reply wasn't an answer to this request: wait out the same time for another.
    Wait,
    Done,
    Failed { why: String },
}

/// One request, waited for: its report, sends so far and allowed.
#[derive(Debug, Clone)]
struct Ask {
    report: [u8; REPORT_LEN],
    cmd: u8,
    sends: u8,
    max: u8,
    what: String,
}

impl Ask {
    fn new(cmd: u8, arg: u16, data: &[u8], max: u8, what: impl Into<String>) -> Self {
        Ask { report: request(cmd, arg, data), cmd, sends: 0, max, what: what.into() }
    }

    fn send(&mut self) -> Step {
        self.sends += 1;
        Step::Send { report: self.report.to_vec(), wait_ms: REPLY_MS }
    }

    /// Silence: again while sends are left.
    fn again(&mut self, why: &str) -> Step {
        if self.sends < self.max {
            self.send()
        } else {
            fail(format!("{}: {why} after {} sends; stopped", self.what, self.sends))
        }
    }
}

fn fail(why: String) -> Step {
    Step::Failed { why }
}

/// A reply, checked against the request: `Err(step)` when it settles things (a failure, or not ours).
fn reply_to<'a>(ask: &Ask, report: &'a [u8]) -> Result<usbhid::Frame<'a>, Step> {
    let f = decode(report).map_err(|e| fail(format!("{}: a bad reply ({e:?}); stopped", ask.what)))?;
    if f.cmd != ask.cmd && f.cmd != HANDSHAKE {
        // stock replies echo the command; a garbled-frame reply comes as HANDSHAKE (0xE4)
        return Err(Step::Wait);
    }
    Ok(f)
}

fn status_of(f: &usbhid::Frame<'_>) -> String {
    match status(f) {
        Some(s) => format!("{s:#04x} ({})", status_text(s)),
        None => format!("arg {:#06x}", f.arg),
    }
}

// ---- the flasher ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fl {
    Hello,
    Count,
    Data(usize),
    Finish,
    Done,
    Failed,
}

/// A checked `.binX` sent to the bootloader (the radio must be in it already: [`EnterBootloader`]).
pub struct Flasher {
    packets: Vec<[u8; binx::PACKET]>,
    state: Fl,
    ask: Ask,
    /// Resends so far (silence or 0xE2), for the log.
    pub resends: u32,
}

impl Flasher {
    /// Refuses a file that isn't an RM-08 image (the model tag at 0x3E0 and 0x7E0, the vectors, the size).
    pub fn new(binx_file: &[u8]) -> Result<Flasher, Vec<String>> {
        let binx_file = binx::normalize(binx_file).map_err(|e| vec![e])?;
        let bad = binx::problems(&binx_file);
        if !bad.is_empty() {
            return Err(bad);
        }
        Ok(Flasher {
            packets: binx::packets(&binx_file),
            state: Fl::Hello,
            ask: Ask::new(HANDSHAKE, 0, BOOT_HELLO, FLASH_SENDS, "the bootloader's handshake"),
            resends: 0,
        })
    }

    pub fn packets(&self) -> usize {
        self.packets.len()
    }

    /// Data packets acknowledged so far.
    pub fn done(&self) -> usize {
        match self.state {
            Fl::Hello | Fl::Count => 0,
            Fl::Data(i) => i,
            Fl::Finish | Fl::Done => self.packets.len(),
            Fl::Failed => 0,
        }
    }

    pub fn start(&mut self) -> Step {
        self.ask.send()
    }

    fn next(&mut self) -> Step {
        let n = self.packets.len();
        let (state, ask) = match self.state {
            Fl::Hello => (Fl::Count, Ask::new(BL_COUNT, 0, &(n as u16).to_be_bytes(), FLASH_SENDS, "the packet count")),
            Fl::Count => (Fl::Data(0), self.data(0)),
            Fl::Data(i) if i + 1 < n => (Fl::Data(i + 1), self.data(i + 1)),
            Fl::Data(_) => (Fl::Finish, Ask::new(BL_FINISH, 0, &[], FLASH_SENDS, "finish")),
            Fl::Finish | Fl::Done | Fl::Failed => {
                self.state = Fl::Done;
                return Step::Done;
            }
        };
        self.state = state;
        self.ask = ask;
        self.ask.send()
    }

    fn data(&self, i: usize) -> Ask {
        Ask::new(BL_DATA, i as u16, &self.packets[i], FLASH_SENDS, format!("packet {i}"))
    }

    fn failed(&mut self, s: Step) -> Step {
        if matches!(s, Step::Failed { .. }) {
            self.state = Fl::Failed;
        }
        s
    }

    pub fn reply(&mut self, report: &[u8]) -> Step {
        if matches!(self.state, Fl::Done | Fl::Failed) {
            return Step::Wait;
        }
        let f = match reply_to(&self.ask, report) {
            Ok(f) => f,
            Err(s) => return self.failed(s),
        };
        let st = status(&f);
        if self.state == Fl::Hello {
            // any valid reply that isn't an error (the reply layout is a guess: RM08-USB.md)
            if matches!(st, Some(0xE1..=0xE4)) {
                return self.failed(fail(format!("the bootloader refused the handshake: {}", status_of(&f))));
            }
            return self.next();
        }
        match st {
            Some(ACK) => self.next(),
            Some(E_DATA) => {
                self.resends += 1;
                let s = self.ask.again("data errors");
                self.failed(s)
            }
            _ => {
                let s = fail(format!("{}: {}; stopped", self.ask.what, status_of(&f)));
                self.failed(s)
            }
        }
    }

    pub fn timeout(&mut self) -> Step {
        if matches!(self.state, Fl::Done | Fl::Failed) {
            return Step::Done;
        }
        self.resends += 1;
        let s = self.ask.again("no acknowledgement");
        self.failed(s)
    }
}

// ---- 'U': into the bootloader ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Eb {
    Hello,
    Version,
    U,
    Done,
}

/// The update's first half: the handshake, then (stock) the version, then 'U'. The radio restarts into its
/// bootloader on the ACK. Silence to the handshake: [`EnterBootloader::silent`] (the bootloader already, most
/// likely, or a radio that's off).
pub struct EnterBootloader {
    state: Eb,
    ask: Ask,
    pub firmware: Option<Firmware>,
    pub silent: bool,
    /// Stock's version string (stock only).
    pub version: String,
}

impl Default for EnterBootloader {
    fn default() -> Self {
        Self::new()
    }
}

impl EnterBootloader {
    pub fn new() -> Self {
        EnterBootloader {
            state: Eb::Hello,
            ask: Ask::new(HANDSHAKE, 0, APP_HELLO, 2, "the handshake"),
            firmware: None,
            silent: false,
            version: String::new(),
        }
    }

    pub fn start(&mut self) -> Step {
        self.ask.send()
    }

    pub fn reply(&mut self, report: &[u8]) -> Step {
        let f = match reply_to(&self.ask, report) {
            Ok(f) => f,
            Err(s) => return s,
        };
        match self.state {
            Eb::Hello => match usbhid::identify(report) {
                Some(Firmware::Ferrite) => {
                    self.firmware = Some(Firmware::Ferrite);
                    self.ask_u()
                }
                Some(Firmware::Stock) => {
                    self.firmware = Some(Firmware::Stock);
                    self.state = Eb::Version;
                    self.ask = Ask::new(CPS_VERSION, 0, &[], 1, "the version (0x02)");
                    self.ask.send()
                }
                _ => {
                    self.firmware = Some(Firmware::Other);
                    fail(format!("the handshake's answer is neither stock's nor Ferrite's ({}); stopped", status_of(&f)))
                }
            },
            Eb::Version => {
                // The bootloader answers the app's handshake as stock does (an empty ACK), then doesn't take stock's
                // version request (a status that isn't ACK): it waits for an update already, so no 'U' (BACKUP-16;
                // seen on the bench, Dec 11, 2026, the radio started with EXIT + BAND held). Safe either way: the flash
                // then opens with the bootloader's own handshake, which stock's app never acknowledges.
                if f.cmd != CPS_VERSION || status(&f) != Some(ACK) {
                    self.firmware = None;
                    self.silent = true;
                    return fail(format!("the radio answered as its bootloader ({}): it waits for an update already", status_of(&f)));
                }
                self.version = String::from_utf8_lossy(f.data).into_owned();
                self.ask_u()
            }
            Eb::U => {
                if f.cmd != CPS_TO_BOOTLOADER || status(&f) != Some(ACK) {
                    return fail(format!("'U': {}; stopped", status_of(&f)));
                }
                self.state = Eb::Done;
                Step::Done
            }
            Eb::Done => Step::Wait,
        }
    }

    fn ask_u(&mut self) -> Step {
        self.state = Eb::U;
        self.ask = Ask::new(CPS_TO_BOOTLOADER, 0, &[], 1, "'U' (into the bootloader)");
        self.ask.send()
    }

    pub fn timeout(&mut self) -> Step {
        match self.state {
            Eb::Hello if self.ask.sends >= self.ask.max => {
                self.silent = true;
                fail("no answer to the handshake: the radio is in its bootloader already, or isn't on".into())
            }
            Eb::Done => Step::Done,
            _ => self.ask.again("no answer"),
        }
    }
}

// ---- leaving stock's CPS mode ----

/// After the handshake found stock's app (which put it in its CPS mode, a loop that owns the radio): the version,
/// the session and the end, as `tools/rm08.py probe` does, so the radio goes back to normal at once (stock takes no
/// end before the session). All three only read.
pub struct LeaveCps {
    stage: u8,
    ask: Ask,
    pub version: String,
}

impl Default for LeaveCps {
    fn default() -> Self {
        Self::new()
    }
}

impl LeaveCps {
    pub fn new() -> Self {
        LeaveCps { stage: 0, ask: Ask::new(CPS_VERSION, 0, &[], 1, "the version (0x02)"), version: String::new() }
    }

    pub fn start(&mut self) -> Step {
        self.ask.send()
    }

    pub fn reply(&mut self, report: &[u8]) -> Step {
        let f = match reply_to(&self.ask, report) {
            Ok(f) => f,
            Err(s) => return s,
        };
        if f.cmd != self.ask.cmd || status(&f) != Some(ACK) {
            return fail(format!("{}: {}", self.ask.what, status_of(&f)));
        }
        self.stage += 1;
        match self.stage {
            1 => {
                self.version = String::from_utf8_lossy(f.data).into_owned();
                self.ask = Ask::new(CPS_SESSION, 0, &[], 1, "the session ('F')");
                self.ask.send()
            }
            2 => {
                self.ask = Ask::new(CPS_END, 0, &[], 1, "the end ('E')");
                self.ask.send()
            }
            _ => Step::Done,
        }
    }

    pub fn timeout(&mut self) -> Step {
        self.ask.again("no answer")
    }
}

// ---- the stock settings backup ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Bk {
    Hello,
    Version,
    Session,
    Read(u32),
    End,
    Done,
    Failed,
}

/// What the backup's file says beside its bytes (`tools/rm08.py backup`'s `.json`).
#[derive(Debug, Clone, Serialize)]
pub struct BackupInfo {
    pub what: &'static str,
    pub version: String,
    #[serde(rename = "session_F")]
    pub session_f: String,
    pub sha256: String,
    /// The windows that are RAM, not flash: address, length, note.
    pub not_flash: Vec<(String, usize, &'static str)>,
}

/// Stock's SPI flash 0x0000-0xFFFF through 'R', read only.
pub struct Backup {
    state: Bk,
    ask: Ask,
    data: Vec<u8>,
    version: String,
    session: Vec<u8>,
}

impl Default for Backup {
    fn default() -> Self {
        Self::new()
    }
}

impl Backup {
    pub fn new() -> Self {
        Backup {
            state: Bk::Hello,
            ask: Ask::new(HANDSHAKE, 0, APP_HELLO, 1, "the handshake"),
            data: Vec::with_capacity(BACKUP_END as usize),
            version: String::new(),
            session: Vec::new(),
        }
    }

    pub fn start(&mut self) -> Step {
        self.ask.send()
    }

    /// Bytes read so far.
    pub fn done(&self) -> usize {
        self.data.len()
    }

    fn stop(&mut self, why: String) -> Step {
        self.state = Bk::Failed;
        fail(why)
    }

    fn go(&mut self, state: Bk, ask: Ask) -> Step {
        self.state = state;
        self.ask = ask;
        self.ask.send()
    }

    fn read(&mut self, addr: u32) -> Step {
        self.go(Bk::Read(addr), Ask::new(CPS_READ, addr as u16, &[], READ_SENDS, format!("read {addr:#06x}")))
    }

    pub fn reply(&mut self, report: &[u8]) -> Step {
        if matches!(self.state, Bk::Done | Bk::Failed) {
            return Step::Wait;
        }
        let f = match reply_to(&self.ask, report) {
            Ok(f) => f,
            Err(Step::Wait) => return Step::Wait,
            Err(s) => {
                self.state = Bk::Failed;
                return s;
            }
        };
        let ack = status(&f) == Some(ACK) && f.cmd == self.ask.cmd;
        match self.state {
            Bk::Hello => match usbhid::identify(report) {
                Some(Firmware::Stock) => self.go(Bk::Version, Ask::new(CPS_VERSION, 0, &[], 1, "the version (0x02)")),
                Some(Firmware::Ferrite) => {
                    self.stop("this radio runs Ferrite: the stock settings backup is for the stock firmware".into())
                }
                _ => self.stop(format!("stock's app didn't answer the handshake as V0.14 does ({}); stopped", status_of(&f))),
            },
            Bk::Version if ack => {
                self.version = String::from_utf8_lossy(f.data).into_owned();
                self.go(Bk::Session, Ask::new(CPS_SESSION, 0, &[], 1, "the session ('F')"))
            }
            Bk::Session if ack => {
                self.session = f.data.to_vec();
                self.read(0)
            }
            Bk::Read(addr) if ack && f.data.len() == READ_LEN => {
                self.data.extend_from_slice(f.data);
                let next = addr + READ_LEN as u32;
                if next < BACKUP_END {
                    self.read(next)
                } else {
                    self.go(Bk::End, Ask::new(CPS_END, 0, &[], 1, "the end ('E')"))
                }
            }
            Bk::End if ack => {
                self.state = Bk::Done;
                Step::Done
            }
            _ => {
                let why = format!("{}: an unexpected reply ({}, {} bytes); stopped", self.ask.what, status_of(&f), f.data.len());
                self.stop(why)
            }
        }
    }

    pub fn timeout(&mut self) -> Step {
        match self.state {
            Bk::Done => Step::Done,
            Bk::Failed => fail("stopped".into()),
            Bk::Hello if self.ask.sends >= self.ask.max => {
                self.stop("no answer to the handshake: is the radio on, with the stock firmware?".into())
            }
            _ => {
                let s = self.ask.again("no answer");
                if matches!(s, Step::Failed { .. }) {
                    self.state = Bk::Failed;
                }
                s
            }
        }
    }

    /// The 64 KB, once [`Step::Done`].
    pub fn data(&self) -> Option<&[u8]> {
        (self.state == Bk::Done).then_some(&self.data[..])
    }

    pub fn info(&self) -> BackupInfo {
        let not_flash = RAM_WINDOWS
            .iter()
            .map(|&a| {
                let note = if a == 0x9040 {
                    "a RAM structure stock returns instead of flash; only the first 6 bytes are set (the rest echo the request buffer)"
                } else {
                    "a RAM structure stock returns instead of flash"
                };
                (format!("{a:#06x}"), READ_LEN, note)
            })
            .collect();
        BackupInfo {
            what: "RM-08 SPI flash 0x0000-0xFFFF read with stock 'R' (32 bytes per request)",
            version: self.version.clone(),
            session_f: crate::install::hex(&self.session),
            sha256: crate::install::sha256_hex(&self.data),
            not_flash,
        }
    }
}
