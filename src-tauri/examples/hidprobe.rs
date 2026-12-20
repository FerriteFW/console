//! A headless look at the RM-08's USB device across a restart, with the same hidapi calls the desktop app makes
//! (src/hid.rs), for debugging the installer's wait on a machine reached over SSH (Windows, Dec 2026).
//!
//!     cargo run --example hidprobe -- watch 120      # every appearance and disappearance of 2E3C:5745, timed
//!     cargo run --example hidprobe -- hello 300      # open whatever appears, send the handshake every 500 ms,
//!                                                    # print each reply, and time every open, write, read and close
//!
//! Read only towards the radio: the only report it sends is the handshake Console's connect sends (usbhid::Pipe::hello);
//! it never writes flash, settings or anything else. Times are milliseconds since the probe started.
use std::time::{Duration, Instant};

use ferrite_console_core::usbhid::{identify, normalise, Pipe, PID, REPORT_LEN, VID};

fn paths(api: &mut hidapi::HidApi) -> Vec<String> {
    let _ = api.refresh_devices();
    let mut v: Vec<String> =
        api.device_list().filter(|d| d.vendor_id() == VID && d.product_id() == PID).map(|d| d.path().to_string_lossy().into_owned()).collect();
    v.sort();
    v.dedup();
    v
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("watch");
    let secs: u64 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(120);
    let t0 = Instant::now();
    let ms = || t0.elapsed().as_millis();
    let end = t0 + Duration::from_secs(secs);
    let mut api = hidapi::HidApi::new().expect("hidapi");
    println!("{:>7} hidprobe {mode} for {secs} s", ms());
    let mut seen: Vec<String> = Vec::new();
    while Instant::now() < end {
        let now = paths(&mut api);
        for p in now.iter().filter(|p| !seen.contains(p)) {
            println!("{:>7} + {p}", ms());
        }
        for p in seen.iter().filter(|p| !now.contains(p)) {
            println!("{:>7} - {p}", ms());
        }
        seen = now;
        if mode == "hello" {
            if let Some(p) = seen.first().cloned() {
                session(&api, &p, &ms, end);
                continue; // list again at once: what the app's next pass would see
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// One opened device until it errors (or the time is up): the handshake every 500 ms, replies printed.
fn session(api: &hidapi::HidApi, path: &str, ms: &dyn Fn() -> u128, end: Instant) {
    let c = std::ffi::CString::new(path).unwrap();
    let t = Instant::now();
    let dev = match api.open_path(&c) {
        Ok(d) => d,
        Err(e) => {
            println!("{:>7}   open failed after {} ms: {e}", ms(), t.elapsed().as_millis());
            std::thread::sleep(Duration::from_millis(200));
            return;
        }
    };
    println!("{:>7}   opened in {} ms", ms(), t.elapsed().as_millis());
    let _ = dev.set_blocking_mode(true);
    let mut pipe = Pipe::new();
    let mut buf = [0u8; REPORT_LEN + 1];
    let mut next = Instant::now();
    while Instant::now() < end {
        if Instant::now() >= next {
            let r = pipe.hello();
            let t = Instant::now();
            let w = dev.write(&r);
            let took = t.elapsed().as_millis();
            match w {
                Ok(n) => println!("{:>7}   hello written ({n} B) in {took} ms", ms()),
                Err(e) => println!("{:>7}   hello write FAILED after {took} ms: {e}", ms()),
            }
            next = Instant::now() + Duration::from_millis(500);
        }
        let t = Instant::now();
        match dev.read_timeout(&mut buf, 10) {
            Ok(0) => {}
            Ok(n) => {
                let r = normalise(&buf[..n.min(REPORT_LEN)]);
                println!("{:>7}   reply {n} B: {:?}", ms(), identify(&r));
            }
            Err(e) => {
                println!("{:>7}   read error after {} ms: {e}", ms(), t.elapsed().as_millis());
                break;
            }
        }
    }
    let t = Instant::now();
    drop(dev);
    println!("{:>7}   closed in {} ms", ms(), t.elapsed().as_millis());
}
