//! The RM-08's USB link through the `hidapi` crate: the 2E3C:5745 devices for the picker, and one opened device's
//! 64-byte reports (ID 0xF0 first) both ways. The shell only moves reports: the handshake, the console pipe and the
//! stock-side jobs run in the webview, as in the browser over WebHID (src/lib/transport/hidpipe.ts, the core's
//! usbhid.rs and rm08stock.rs).
//!
//! One I/O thread owns the device (as the cable's, serial.rs): it reads with a short time-out and does the writes
//! in between, so the device is never used from two threads at once.
//!
//! Per system:
//! - Linux: hidraw (libudev at build time). The user needs read and write on `/dev/hidraw*` for 2E3C:5745: the udev
//!   rule in `tools/desktop/linux/70-ferrite-rm08.rules` (installed to `/etc/udev/rules.d/`). Reads and writes
//!   carry the report ID first.
//! - Windows: the HID class driver, nothing to install. A write must be exactly the output report's length,
//!   OutputReportByteLength, with the ID first: stock's descriptor declares 63 bytes + the ID = 64, which is what
//!   the webview sends. Reads give the ID first. A device Radtel's CPS or flasher has open can't be opened again.
//! - macOS: IOHIDManager, no driver and no permission prompt for a vendor-page device. Reads of a numbered report
//!   come with the ID first; [`ferrite_console_core::usbhid::normalise`] puts it back where a backend drops it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread::JoinHandle;

use ferrite_console_core::usbhid::{normalise, PID, REPORT_ID, REPORT_LEN, VID};
use serde::Serialize;

use crate::Event;

/// One RM-08 in the picker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HidRow {
    /// What `open` takes: hidapi's path (`/dev/hidraw3`, a Windows device path, an IOService path).
    pub path: String,
    pub name: String,
    pub serial: String,
    pub interface: i32,
}

pub fn list() -> Result<Vec<HidRow>, String> {
    let api = hidapi::HidApi::new().map_err(|e| format!("Couldn't list the USB devices: {e}"))?;
    let mut rows: Vec<HidRow> = api
        .device_list()
        .filter(|d| d.vendor_id() == VID && d.product_id() == PID)
        .map(|d| HidRow {
            path: d.path().to_string_lossy().into_owned(),
            name: "RM-08".into(),
            serial: d.serial_number().unwrap_or("").trim().to_string(),
            interface: d.interface_number(),
        })
        .collect();
    rows.sort_by(|a, b| a.path.cmp(&b.path));
    rows.dedup_by(|a, b| a.path == b.path);
    Ok(rows)
}

/// What to do on Linux when the RM-08's USB device is closed to the user: the udev rule, one short command a line, so
/// a wrapped line copied from the message still runs (ferrite#957).
#[cfg(any(target_os = "linux", test))]
fn linux_rule_text(path: &str) -> String {
    format!(
        "Linux won't let Ferrite Console open the RM-08 ({path}): its USB device needs a udev rule. Run these in a \
         terminal, one at a time:\n\n    \
         echo 'SUBSYSTEM==\"hidraw\", ATTRS{{idVendor}}==\"2e3c\", ATTRS{{idProduct}}==\"5745\", MODE=\"0660\", \
         TAG+=\"uaccess\"' | sudo tee /etc/udev/rules.d/70-ferrite-rm08.rules\n    \
         sudo udevadm control --reload\n    \
         sudo udevadm trigger --subsystem-match=hidraw\n\nthen unplug the radio and plug it in again."
    )
}

/// Why a device didn't open, in words a user can act on.
pub fn open_error(path: &str, e: &hidapi::HidError) -> String {
    let msg = e.to_string();
    let low = msg.to_lowercase();
    if low.contains("permission") || low.contains("access") || low.contains("denied") {
        #[cfg(target_os = "linux")]
        return format!("{} ({msg})", linux_rule_text(path));
        #[allow(unreachable_code)]
        return format!(
            "This computer won't let Ferrite Console open the RM-08 ({path}): another program (Radtel's CPS or \
             flasher, another Console) may have it. ({msg})"
        );
    }
    format!("Couldn't open the RM-08 ({path}): {msg}")
}

/// How long one read waits: a write waits at most this long for the I/O thread.
const READ_MS: i32 = 10;

/// How long a write waits for the I/O thread's answer at most: hidapi's own write time-out on Windows is 1 s, so
/// this is only reached when the thread itself is stuck (a device gone while open).
const WRITE_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

enum Cmd {
    Write(Vec<u8>, mpsc::Sender<Result<(), String>>),
}

/// An opened RM-08.
pub struct HidLink {
    cmds: mpsc::Sender<Cmd>,
    stop: Arc<AtomicBool>,
    io: Option<JoinHandle<()>>,
    pub label: String,
}

impl HidLink {
    pub fn open(path: &str, sink: impl Fn(Event) + Send + 'static) -> Result<Self, String> {
        let api = hidapi::HidApi::new().map_err(|e| format!("Couldn't list the USB devices: {e}"))?;
        let cpath = std::ffi::CString::new(path).map_err(|_| "Not a device path.".to_string())?;
        let info = api.device_list().find(|d| d.path() == cpath.as_c_str());
        if info.is_some_and(|d| d.vendor_id() != VID || d.product_id() != PID) {
            return Err(format!("{path} isn't an RM-08 (2E3C:5745)."));
        }
        let dev = api.open_path(&cpath).map_err(|e| open_error(path, &e))?;
        dev.set_blocking_mode(true).map_err(|e| format!("Couldn't set up the RM-08's USB device: {e}"))?;
        Self::start(dev, "USB (RM-08)".into(), sink)
    }

    fn start(dev: hidapi::HidDevice, label: String, sink: impl Fn(Event) + Send + 'static) -> Result<Self, String> {
        let (cmds, todo) = mpsc::channel::<Cmd>();
        let stop = Arc::new(AtomicBool::new(false));
        let quit = stop.clone();
        let io = std::thread::Builder::new()
            .name("hid-io".into())
            .spawn(move || {
                let mut buf = [0u8; REPORT_LEN + 1];
                while !quit.load(Ordering::Relaxed) {
                    while let Ok(Cmd::Write(r, done)) = todo.try_recv() {
                        let _ = done.send(write_report(&dev, &r));
                    }
                    match dev.read_timeout(&mut buf, READ_MS) {
                        Ok(0) => {}
                        Ok(n) => sink(Event::Data(normalise(&buf[..n.min(REPORT_LEN)]))),
                        Err(e) => {
                            if !quit.load(Ordering::Relaxed) {
                                sink(Event::Closed(format!(
                                    "The RM-08's USB device went away (unplugged, or the radio restarted): {e}"
                                )));
                            }
                            return;
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { cmds, stop, io: Some(io), label })
    }

    /// A handle that writes to this device without holding the link (lib.rs's `transport_write`).
    pub fn writer(&self) -> Writer {
        Writer(self.cmds.clone())
    }

    pub fn close(mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.io.take() {
            let _ = t.join();
        }
    }
}

impl Drop for HidLink {
    /// A link dropped without `close` still lets its device go: the I/O thread stops within a read's wait.
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// Writes to an opened RM-08 through its I/O thread.
pub struct Writer(mpsc::Sender<Cmd>);

impl Writer {
    /// One whole report (64 bytes, ID 0xF0 first), as the webview built it; an error, never a wait without end,
    /// when the I/O thread doesn't answer within [`WRITE_WAIT`].
    pub fn write(&self, report: &[u8]) -> Result<(), String> {
        self.write_within(report, WRITE_WAIT)
    }

    fn write_within(&self, report: &[u8], wait: std::time::Duration) -> Result<(), String> {
        check_report(report)?;
        let (done, result) = mpsc::channel();
        self.0.send(Cmd::Write(report.to_vec(), done)).map_err(|_| "The USB link stopped.".to_string())?;
        match result.recv_timeout(wait) {
            Ok(r) => r,
            Err(mpsc::RecvTimeoutError::Timeout) => Err("The RM-08 didn't take the report within 3 s (it went away?).".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err("The USB link stopped.".into()),
        }
    }
}

/// Only whole 0xF0 reports go to the radio.
fn check_report(r: &[u8]) -> Result<(), String> {
    if r.len() != REPORT_LEN || r[0] != REPORT_ID {
        return Err(format!("Not a 64-byte 0xF0 report ({} bytes).", r.len()));
    }
    Ok(())
}

fn write_report(dev: &hidapi::HidDevice, r: &[u8]) -> Result<(), String> {
    // hidapi takes the report ID as the first byte on every system (on Windows the buffer is the output report's
    // full length, ID included: 64 here)
    match dev.write(r) {
        Ok(n) if n >= REPORT_LEN - 1 => Ok(()),
        Ok(n) => Err(format!("The RM-08 took {n} of 64 bytes.")),
        Err(e) => Err(format!("Couldn't write to the RM-08: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stuck_io_thread_fails_the_write_instead_of_holding_it() {
        // the I/O thread alive but never answering (stuck in a write to a device that went): the write gives up
        let (tx, _held) = mpsc::channel::<Cmd>();
        let mut r = [0u8; REPORT_LEN];
        r[0] = REPORT_ID;
        let t = std::time::Instant::now();
        let e = Writer(tx).write_within(&r, std::time::Duration::from_millis(50)).unwrap_err();
        assert!(e.contains("didn't take"), "{e}");
        assert!(t.elapsed() < std::time::Duration::from_secs(1));
    }

    #[test]
    fn a_stopped_io_thread_fails_the_write_at_once() {
        let (tx, rx) = mpsc::channel::<Cmd>();
        drop(rx);
        let mut r = [0u8; REPORT_LEN];
        r[0] = REPORT_ID;
        assert_eq!(Writer(tx).write(&r).unwrap_err(), "The USB link stopped.");
    }

    #[test]
    fn only_whole_f0_reports() {
        assert!(check_report(&[0xF0; 64]).is_ok());
        assert!(check_report(&[0xF0; 63]).is_err());
        assert!(check_report(&[0x00; 64]).is_err());
    }

    /// ferrite#957: every command stands on its own line (no `&&` to break when a wrapped line is copied), and the
    /// rule is the one in the repo.
    #[test]
    fn linux_commands_stand_alone() {
        let text = linux_rule_text("/dev/hidraw3");
        assert!(!text.contains("&&"), "{text}");
        let cmds: Vec<&str> = text.lines().filter_map(|l| l.strip_prefix("    ")).collect();
        assert_eq!(cmds.len(), 3, "{text}");
        assert!(cmds[1..].iter().all(|c| c.starts_with("sudo udevadm ") && c.len() < 60), "{cmds:?}");
        let rule = include_str!("../../tools/desktop/linux/70-ferrite-rm08.rules");
        let want = rule.lines().find(|l| l.starts_with("SUBSYSTEM")).unwrap();
        assert!(cmds[0].starts_with(&format!("echo '{want}' | sudo tee ")), "{}", cmds[0]);
    }

    #[test]
    fn the_udev_rule_in_the_repo_matches() {
        let rule = include_str!("../../tools/desktop/linux/70-ferrite-rm08.rules");
        assert!(rule.contains("ATTRS{idVendor}==\"2e3c\""));
        assert!(rule.contains("ATTRS{idProduct}==\"5745\""));
        assert_eq!((VID, PID), (0x2E3C, 0x5745));
    }
}
