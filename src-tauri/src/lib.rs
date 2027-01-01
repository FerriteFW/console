//! Ferrite Console's desktop shell (Tauri 2; iOS and Android later on the same base). The UI is the web build's,
//! and the protocol runs in it (the core as wasm), so the shell only moves bytes for the webviews that have no Web
//! Serial or Web Bluetooth (WKWebView on macOS, WebKitGTK on Linux).
//!
//! The commands src/lib/transport/native.ts calls:
//! - `serial_ports()`: the ports for the picker. `hid_devices()`: the RM-08s (2E3C:5745) for the picker. `ble_scan_start()`, `ble_devices()`, `ble_scan_stop()`: the radios.
//! - `transport_open(kind, id, events)`: opens a port by name or a radio by device ID; bytes and the close reason
//!   come back on the `events` channel (an ArrayBuffer per read, a string when the link drops). Kind "usb" (the
//!   RM-08, id = hidapi's path) moves whole 64-byte HID reports instead: one per event and per `transport_write`.
//!   Kind "touch" (the RM-08 through a Ferrite Touch panel, id = its relay's ws:// URL with the access code) moves
//!   the same reports over the panel's WebSocket (touch.rs). `touch_find(ms)`: the panels mDNS finds.
//! - `transport_write(bytes)`, `transport_set_baud(rate)` (the cable), `transport_close()`.
//! - `save_file` (raw body, the `x-name` header): the native save dialog, the file written and read back; the path,
//!   or null when cancelled (the Install page's backup, BACKUP-2; the .ferrite codeplug's Save as… and Back up radio).

mod ble;
mod debug;
mod hid;
mod locate;
mod serial;
mod touch;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;
use tokio::sync::Mutex;

/// What a transport sends the webview.
#[derive(Debug, PartialEq, Eq)]
pub enum Event {
    Data(Vec<u8>),
    Closed(String),
}

fn sink(ch: Channel<InvokeResponseBody>) -> impl Fn(Event) + Send + Sync + 'static {
    move |e| {
        let _ = match e {
            Event::Data(b) => {
                if debug::on() {
                    debug::line(&format!("received {} B", b.len()));
                }
                ch.send(InvokeResponseBody::Raw(b))
            }
            Event::Closed(why) => {
                debug::line(&format!("closed: {why}"));
                ch.send(InvokeResponseBody::Json(serde_json::to_string(&why).unwrap_or_default()))
            }
        };
    }
}

enum Open {
    Serial(serial::SerialLink),
    Ble(ble::BleLink),
    Hid(hid::HidLink),
    Touch(touch::TouchLink),
}

#[derive(Default)]
struct App {
    open: Mutex<Option<Open>>,
    /// The number of the open in `open` (each `transport_open` takes the next): a write or close from a page's older
    /// connection names its own and never reaches a newer one (the RM-08 installer on Windows, Dec 20, 2026: an
    /// open that finished after the page had given up on it could take the device from the page's next one).
    conn: std::sync::atomic::AtomicU64,
    /// Held through each open and close, so a late open never replaces a newer one.
    opening: Mutex<()>,
    central: ble::Radios,
}

impl App {
    async fn shut(&self) {
        // Taken out first: a write meanwhile then hears "Not connected" instead of waiting for the close.
        let was = self.open.lock().await.take();
        match was {
            Some(Open::Serial(s)) => {
                let _ = tauri::async_runtime::spawn_blocking(move || s.close()).await;
            }
            Some(Open::Ble(b)) => b.close().await,
            Some(Open::Hid(h)) => {
                let _ = tauri::async_runtime::spawn_blocking(move || h.close()).await;
            }
            Some(Open::Touch(t)) => {
                let _ = tauri::async_runtime::spawn_blocking(move || t.close()).await;
            }
            None => {}
        }
    }
}

#[derive(serde::Serialize)]
struct Opened {
    label: String,
    baud: Option<u32>,
    /// This open's number: `transport_write` and `transport_close` take it back.
    conn: u64,
}

/// Whether this desktop can play Console's videos (H.264 MP4 from ferritefw.dev). Linux's WebKitGTK plays media
/// through the system's GStreamer: without its audio sink, MP4 demuxer or an H.264 decoder the web view can hang
/// setting a `<video>` up, and no error reaches the page (Linux reports, Nov 23, 2026: the update wizard's video
/// froze Console mid-update, and the radio went back to normal mode). So the page creates no `<video>` without
/// them. Other systems play it natively. The AppImage has its own GStreamer plugins and uses no others (console#293).
#[tauri::command]
fn media_ok() -> bool {
    #[cfg(target_os = "linux")]
    {
        let ok = gstreamer_has_video();
        debug::line(&format!("media_ok {ok}"));
        ok
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

#[cfg(target_os = "linux")]
fn gstreamer_has_video() -> bool {
    let dirs = gstreamer_dirs(|v| std::env::var_os(v));
    let has = |name: &str| dirs.iter().any(|d| d.join(name).is_file());
    // autoaudiosink (gst-plugins-good), the MP4 demuxer (good), and any H.264 decoder
    has("libgstautodetect.so")
        && has("libgstisomp4.so")
        && ["libgstlibav.so", "libgstopenh264.so", "libgstva.so", "libgstvaapi.so", "libgstnvcodec.so", "libgstfluh264dec.so"].iter().any(|n| has(n))
}

/// Where GStreamer looks for its plugins: GST_PLUGIN_PATH, then GST_PLUGIN_SYSTEM_PATH in place of the system's
/// folders when it's set (the AppImage's start script sets it to its own). Each name with `_1_0` wins over the one without.
#[cfg(any(target_os = "linux", test))]
fn gstreamer_dirs(var: impl Fn(&str) -> Option<std::ffi::OsString>) -> Vec<std::path::PathBuf> {
    let paths = |name: &str| var(&format!("{name}_1_0")).or_else(|| var(name)).map(|v| std::env::split_paths(&v).collect::<Vec<_>>());
    let mut dirs = paths("GST_PLUGIN_PATH").unwrap_or_default();
    dirs.extend(paths("GST_PLUGIN_SYSTEM_PATH").unwrap_or_else(|| {
        [
            "/usr/lib/x86_64-linux-gnu/gstreamer-1.0",
            "/usr/lib/aarch64-linux-gnu/gstreamer-1.0",
            "/usr/lib64/gstreamer-1.0",
            "/usr/lib/gstreamer-1.0",
            "/usr/local/lib/gstreamer-1.0",
            "/usr/local/lib64/gstreamer-1.0",
        ]
        .map(Into::into)
        .to_vec()
    }));
    dirs
}

#[tauri::command]
async fn serial_ports() -> Result<Vec<serial::PortRow>, String> {
    let r = tauri::async_runtime::spawn_blocking(serial::list).await.map_err(|e| e.to_string()).and_then(|r| r);
    debug::result("serial_ports", &r);
    r
}

#[tauri::command]
async fn ble_scan_start(app: State<'_, App>) -> Result<(), String> {
    let r = app.central.scan_start().await;
    debug::result("ble_scan_start", &r);
    r
}

#[tauri::command]
async fn ble_devices(app: State<'_, App>) -> Result<Vec<ble::BleRow>, String> {
    let r = app.central.devices().await;
    debug::result("ble_devices", &r);
    r
}

/// The RM-08s (2E3C:5745) hidapi sees, for the picker.
#[tauri::command]
async fn hid_devices() -> Result<Vec<hid::HidRow>, String> {
    let r = tauri::async_runtime::spawn_blocking(hid::list).await.map_err(|e| e.to_string())?;
    debug::result("hid_devices", &r.as_ref().map(|v| v.len()).map_err(|e| e.clone()));
    r
}

#[tauri::command]
async fn ble_scan_stop(app: State<'_, App>) -> Result<(), String> {
    let r = app.central.scan_stop().await;
    debug::result("ble_scan_stop", &r);
    r
}

#[tauri::command]
async fn transport_open(
    app: State<'_, App>,
    kind: String,
    id: String,
    events: Channel<InvokeResponseBody>,
) -> Result<Opened, String> {
    // never the access code in the log: the Touch's URL without its query
    debug::line(&format!("transport_open {kind} {}", if kind == "touch" { touch::shown(&id) } else { &id }));
    let r = open_transport(&app, kind, id, events).await;
    debug::result("transport_open", &r.as_ref().map(|o| (&o.label, o.baud)).map_err(|e| e.clone()));
    r
}

async fn open_transport(
    app: &State<'_, App>,
    kind: String,
    id: String,
    events: Channel<InvokeResponseBody>,
) -> Result<Opened, String> {
    let _one = app.opening.lock().await;
    app.shut().await;
    let (open, mut opened) = match kind.as_str() {
        "cable" => {
            let base = ferrite_console_core::timing::CABLE_BAUD;
            let s = tauri::async_runtime::spawn_blocking(move || serial::SerialLink::open(&id, base, sink(events)))
                .await
                .map_err(|e| e.to_string())??;
            let opened = Opened { label: s.label.clone(), baud: Some(s.baud()), conn: 0 };
            (Open::Serial(s), opened)
        }
        "usb" => {
            let h = tauri::async_runtime::spawn_blocking(move || hid::HidLink::open(&id, sink(events)))
                .await
                .map_err(|e| e.to_string())??;
            let opened = Opened { label: h.label.clone(), baud: None, conn: 0 };
            (Open::Hid(h), opened)
        }
        "touch" => {
            let t = tauri::async_runtime::spawn_blocking(move || touch::TouchLink::open(&id, sink(events)))
                .await
                .map_err(|e| e.to_string())??;
            let opened = Opened { label: t.label.clone(), baud: None, conn: 0 };
            (Open::Touch(t), opened)
        }
        "bluetooth" => {
            let b = app.central.open(&id, sink(events)).await?;
            let opened = Opened { label: b.label.clone(), baud: None, conn: 0 };
            (Open::Ble(b), opened)
        }
        other => return Err(format!("No native transport for {other}.")),
    };
    let mut slot = app.open.lock().await;
    opened.conn = app.conn.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    *slot = Some(open);
    Ok(opened)
}

/// `conn`: the open the page writes to; another (a newer one) refuses the write.
fn stale(app: &App, conn: Option<u64>) -> bool {
    conn.is_some_and(|c| c != app.conn.load(std::sync::atomic::Ordering::SeqCst))
}

const REPLACED: &str = "This connection was replaced by a newer one.";

#[tauri::command]
async fn transport_write(app: State<'_, App>, bytes: Vec<u8>, conn: Option<u64>) -> Result<(), String> {
    let n = bytes.len();
    let open = app.open.lock().await;
    let r = if stale(&app, conn) {
        debug::line(&format!("transport_write {n} B: refused, connection {conn:?} replaced"));
        Err(REPLACED.into())
    } else {
        match open.as_ref() {
            Some(Open::Serial(s)) => s.write(&bytes),
            Some(Open::Ble(b)) => b.write(&bytes).await,
            // the RM-08: the I/O thread's answer waited for off the lock and off the async runtime, with a time-out
            // (a device gone while open must not hold every later write, close and open)
            Some(Open::Hid(h)) => {
                let w = h.writer();
                drop(open);
                tauri::async_runtime::spawn_blocking(move || w.write(&bytes)).await.map_err(|e| e.to_string())?
            }
            Some(Open::Touch(t)) => t.write(&bytes),
            None => Err("Not connected.".into()),
        }
    };
    if debug::on() {
        debug::result(&format!("transport_write {n} B"), &r);
    }
    r
}

#[tauri::command]
async fn transport_set_baud(app: State<'_, App>, rate: u32) -> Result<(), String> {
    let r = match app.open.lock().await.as_ref() {
        Some(Open::Serial(s)) => s.set_baud(rate),
        _ => Err("Only the cable has a rate.".into()),
    };
    debug::result(&format!("transport_set_baud {rate}"), &r);
    r
}

/// LINK-15.1: Bluetooth's speed unlock (FF31; only that shape is ever written: `ble::is_unlock`).
#[tauri::command]
async fn transport_unlock(app: State<'_, App>, token: Vec<u8>) -> Result<(), String> {
    match app.open.lock().await.as_ref() {
        Some(Open::Ble(b)) => b.unlock(&token).await,
        _ => Err("Only Bluetooth has a speed unlock.".into()),
    }
}

/// Ferrite Touch panels on the network (mDNS, for `ms` milliseconds): touch.rs.
#[tauri::command]
async fn touch_find(ms: u64) -> Result<Vec<touch::Found>, String> {
    let r = tauri::async_runtime::spawn_blocking(move || touch::find(ms)).await.map_err(|e| e.to_string())?;
    debug::result("touch_find", &r.as_ref().map(|f| f.len()).map_err(|e| e.clone()));
    r
}

#[tauri::command]
async fn transport_close(app: State<'_, App>, conn: Option<u64>) -> Result<(), String> {
    let _one = app.opening.lock().await;
    if stale(&app, conn) {
        debug::line(&format!("transport_close: connection {conn:?} replaced already, nothing closed"));
        return Ok(());
    }
    debug::line("transport_close");
    app.shut().await;
    Ok(())
}

/// A "download" in the desktop app (the webview drops `<a download>` links: CHIRP export did nothing, Nov 16, 2026):
/// the bytes to the user's Downloads folder under `x-name`, as a browser saves one (" (1)", " (2)" ... when the name
/// is taken), with no dialog, read back. The path.
#[tauri::command]
async fn save_download(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or("ferrite.bin");
    let name = std::path::Path::new(name).file_name().and_then(|n| n.to_str()).unwrap_or("ferrite.bin").to_string();
    let r = save_download_to(&app, request.body(), &name);
    debug::result(&format!("save_download {name}"), &r);
    r
}

/// The file's bytes: raw (the IPC's custom protocol), or the JSON array the postMessage fallback sends (Linux, when
/// WebKitGTK refuses the custom protocol: a backup before a write failed "(undefined)" on Linux Mint, Nov 24, 2026).
fn body_bytes(body: &tauri::ipc::InvokeBody) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    use std::borrow::Cow;
    match body {
        tauri::ipc::InvokeBody::Raw(b) => Ok(Cow::Borrowed(b.as_slice())),
        tauri::ipc::InvokeBody::Json(v) => json_bytes(v).map(Cow::Owned).ok_or_else(|| "No file bytes (the message held no byte array).".to_string()),
    }
}

/// A byte array as JSON: `[1, 2, 3]`, or a typed array's `{"0": 1, "1": 2}`.
fn json_bytes(v: &serde_json::Value) -> Option<Vec<u8>> {
    let byte = |x: &serde_json::Value| x.as_u64().filter(|&n| n <= 255).map(|n| n as u8);
    match v {
        serde_json::Value::Array(a) => a.iter().map(byte).collect(),
        serde_json::Value::Object(m) => (0..m.len()).map(|i| m.get(&i.to_string()).and_then(byte)).collect(),
        _ => None,
    }
}

/// The Downloads folder: the system's (XDG on Linux), else `~/Downloads`.
fn downloads(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path().download_dir().or_else(|e| app.path().home_dir().map(|h| h.join("Downloads")).map_err(|_| format!("No Downloads folder: {e}.{}", root_note(as_root()))))
}

/// A file that didn't make it, in words the owner can act on: the path, the system's reason, and what to do when it's
/// a permission or Console runs as root (a Linux user ran it with sudo for the cable, and a write stopped at "the
/// backup read failed" with no reason, Nov 24, 2026).
fn file_error(what: &str, path: &std::path::Path, e: &std::io::Error) -> String {
    file_error_as(what, path, e, as_root())
}

fn file_error_as(what: &str, path: &std::path::Path, e: &std::io::Error, root: bool) -> String {
    let (verb, back) = what.split_once(' ').map_or((what, ""), |(v, b)| (v, b));
    let back = if back.is_empty() { String::new() } else { format!(" {back}") };
    let mut out = format!("Couldn't {verb} {}{back}: {e}.", path.display());
    if e.kind() == std::io::ErrorKind::PermissionDenied && !root {
        out.push_str(" Your user may not write in that folder: check its permissions.");
    }
    out.push_str(&root_note(root));
    out
}

/// What to say when Console runs as root (Linux, with sudo): its Downloads is root's, and the cable needs no root.
fn root_note(root: bool) -> String {
    if root {
        " Ferrite Console is running as root: run it as your own user instead. For the cable, add yourself to the \
         dialout group (sudo usermod -aG dialout $USER), then log out and back in."
            .into()
    } else {
        String::new()
    }
}

/// Whether Console runs as root (Linux: the effective user ID in /proc/self/status is 0).
fn as_root() -> bool {
    #[cfg(target_os = "linux")]
    {
        let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        let uids = status.lines().find_map(|l| l.strip_prefix("Uid:")).unwrap_or("");
        return uids.split_whitespace().nth(1) == Some("0");
    }
    #[allow(unreachable_code)]
    false
}

fn save_download_to(app: &tauri::AppHandle, body: &tauri::ipc::InvokeBody, name: &str) -> Result<String, String> {
    let bytes = body_bytes(body)?;
    let dir = downloads(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| file_error("make", &dir, &e))?;
    let path = free_name(&dir, name);
    std::fs::write(&path, &bytes).map_err(|e| file_error("save", &path, &e))?;
    let back = std::fs::read(&path).map_err(|e| file_error("read back", &path, &e))?;
    if back != *bytes {
        return Err(format!("{} doesn't read back as written.", path.display()));
    }
    Ok(path.display().to_string())
}

/// `name` in `dir`, or "stem (1).ext", "stem (2).ext" ... when it's taken.
fn free_name(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = name.rsplit_once('.').map_or((name, String::new()), |(s, e)| (s, format!(".{e}")));
    (1..).map(|k| dir.join(format!("{stem} ({k}){ext}"))).find(|p| !p.exists()).unwrap()
}

/// An https link opened in the system's browser (the webview opens no links of its own: the update notice's
/// "Console 0.9.4 available" and the user guide did nothing, Nov 17, 2026). https only: no other scheme, no files.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.chars().any(|c| c.is_control() || c == ' ' || c == '"') {
        return Err("only https links".into());
    }
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).spawn();
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let r = std::process::Command::new("xdg-open").arg(&url).spawn();
    r.map(|_| ()).map_err(|e| format!("couldn't open the browser: {e}"))
}

#[tauri::command]
async fn save_file(request: tauri::ipc::Request<'_>) -> Result<Option<String>, String> {
    let r = save_file_to(&request).await;
    debug::result("save_file", &r);
    r
}

async fn save_file_to(request: &tauri::ipc::Request<'_>) -> Result<Option<String>, String> {
    let bytes = body_bytes(request.body())?;
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or("backup.bin").to_string();
    let Some(f) = rfd::AsyncFileDialog::new().set_file_name(&name).save_file().await else {
        return Ok(None);
    };
    let path = f.path().to_path_buf();
    std::fs::write(&path, &bytes).map_err(|e| file_error("save", &path, &e))?;
    // Read back: the page only goes on when the file on disk is the backup.
    let back = std::fs::read(&path).map_err(|e| file_error("read back", &path, &e))?;
    if back != *bytes {
        return Err(format!("{} doesn't read back as written.", path.display()));
    }
    Ok(Some(path.display().to_string()))
}

/// The debug switch (debug.rs): whether it's on, and the log file, for the webview.
#[tauri::command]
fn debug_state() -> Option<String> {
    debug::path()
}

/// A line from the webview into the debug log (its errors, the connect steps); nothing when debug is off.
#[tauri::command]
fn debug_log(line: String) {
    debug::line(&format!("ui: {line}"));
}

/// The core's protocol version, so the shell is known to link the same core the web build runs.
#[tauri::command]
fn core_protocol() -> u8 {
    ferrite_console_core::link::PROTOCOL
}

/// console#234: Microsoft's WebView2 runtime download page, which the dialog offers.
pub const WEBVIEW2_URL: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";

/// console#234: the dialog's title and text when the webview runtime is missing (on Windows, WebView2: removed with
/// Edge by debloat scripts, absent on LTSC and some managed PCs). A function apart so a test can read it on any
/// platform.
pub fn webview_missing_text() -> (&'static str, &'static str) {
    (
        "Ferrite Console needs WebView2",
        "Ferrite Console draws its window with Microsoft's WebView2 runtime, which isn't installed on this PC (it is \
         often removed along with Edge).\n\nOpen Microsoft's download page now? Install the \"Evergreen\" runtime, then \
         start Console again.\n\nOr use the web Console in Chrome or Edge: console.ferritefw.dev",
    )
}

/// console#231: whether the webview runtime is there, from what the system reports (`tauri::webview_version`; on
/// Windows WebView2's `GetAvailableCoreWebView2BrowserVersionString`). An error is missing, and so is an empty
/// version: older WebView2 loaders answer "found" with no version string when there is none, and the window then fails
/// to open without a word. A function apart so a test can check it on any platform.
pub fn webview_found<E>(version: Result<&str, E>) -> bool {
    version.is_ok_and(|v| !v.trim().is_empty())
}

/// console#234: the webview runtime is there; if it isn't, says so in a plain system dialog (no webview needed),
/// offers Microsoft's download page, and returns false so Console exits instead of failing without a word. Built on
/// every platform (so every build checks it) and called on Windows only, where the runtime can be missing.
fn webview_ok() -> bool {
    if webview_found(tauri::webview_version().as_deref()) {
        return true;
    }
    let (title, text) = webview_missing_text();
    let open = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Warning)
        .set_title(title)
        .set_description(text)
        .set_buttons(rfd::MessageButtons::YesNo)
        .show();
    if open == rfd::MessageDialogResult::Yes {
        // `start` with an empty title: the URL opens in the default browser
        let _ = std::process::Command::new("cmd").args(["/C", "start", "", WEBVIEW2_URL]).spawn();
    }
    false
}

/// The page is writing a radio's flash (console#256): closing the window or quitting asks it first.
static FLASHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn close_guard(on: bool) {
    FLASHING.store(on, std::sync::atomic::Ordering::SeqCst);
}

/// "Close anyway".
#[tauri::command]
fn close_now(app: tauri::AppHandle) {
    app.exit(0);
}

/// True when closing must wait for the page's answer (it shows the question).
fn hold_close(app: &tauri::AppHandle) -> bool {
    use tauri::Emitter;
    FLASHING.load(std::sync::atomic::Ordering::SeqCst) && app.emit("close-asked", ()).is_ok()
}

/// macOS: Tauri's own Quit item ends the app with no event to stop it, so Cmd+Q gets an item that asks.
#[cfg(target_os = "macos")]
fn quit_item(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    if let Some(first) = menu.items()?.first().and_then(|i| i.as_submenu().cloned()) {
        let n = first.items()?.len();
        first.remove_at(n - 1)?;
        first.append(&MenuItem::with_id(app, "quit", "Quit Ferrite Console", true, Some("Cmd+Q"))?)?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, e| {
        if e.id() == "quit" && !hold_close(app) {
            app.exit(0);
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if cfg!(windows) && !webview_ok() {
        return;
    }
    tauri::Builder::default()
        .manage(App::default())
        // UPD-26: Console's own updates (the page checks only once the releases are public: updates.ts)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // The window fits the screen it opens on (a 14" MacBook is ~1512 x 945 points): 90 % of its height, up to
        // 1440 wide, centred. The config's size is only the fallback.
        .setup(|app| {
            use tauri::Manager;
            debug::header();
            #[cfg(target_os = "macos")]
            quit_item(app.handle())?;
            if let Some(w) = app.get_webview_window("main") {
                if debug::on() {
                    w.open_devtools();
                }
                if let Ok(Some(m)) = w.current_monitor() {
                    let s = m.size().to_logical::<f64>(m.scale_factor());
                    let size = tauri::LogicalSize::new((s.width * 0.9).min(1440.0), (s.height * 0.9).min(1100.0));
                    let _ = w.set_size(size);
                    let _ = w.center();
                }
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                use tauri::Manager;
                if hold_close(w.app_handle()) {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            close_guard,
            close_now,
            locate::here,
            serial_ports,
            hid_devices,
            touch_find,
            ble_scan_start,
            transport_unlock,
            ble_devices,
            ble_scan_stop,
            transport_open,
            transport_write,
            transport_set_baud,
            transport_close,
            core_protocol,
            debug_state,
            debug_log,
            save_file,
            save_download,
            open_url,
            media_ok
        ])
        .run(tauri::generate_context!())
        .expect("error while running Ferrite Console");
}

#[cfg(test)]
mod tests {
    use super::{file_error_as, gstreamer_dirs, json_bytes, stale, App};

    /// console#293: the AppImage's start script points GStreamer at its own plugins, so the system's don't count there
    /// (`media_ok` said yes for a decoder the AppImage doesn't use); without that, the system's folders.
    #[test]
    fn gstreamer_looks_only_where_the_appimage_says() {
        let own = gstreamer_dirs(|v| v.ends_with("_1_0").then(|| "/app/usr/lib/gstreamer-1.0".into()));
        assert!(!own.is_empty() && own.iter().all(|d| d.starts_with("/app")), "{own:?}");
        assert!(gstreamer_dirs(|_| None).contains(&"/usr/lib64/gstreamer-1.0".into()));
        let more = gstreamer_dirs(|v| (v == "GST_PLUGIN_PATH").then(|| "/mine".into()));
        assert!(more.len() > 1 && more[0].starts_with("/mine"), "{more:?}");
    }

    /// A page's older connection (an open it gave up on, finishing late) never writes to or closes the newer one.
    #[test]
    fn an_older_connection_is_stale() {
        let app = App::default();
        app.conn.store(2, std::sync::atomic::Ordering::SeqCst);
        assert!(stale(&app, Some(1)));
        assert!(!stale(&app, Some(2)));
        assert!(!stale(&app, None)); // callers that name no connection: as before
    }

    use std::io::{Error, ErrorKind};
    use std::path::Path;

    /// console#234: without WebView2 the dialog names it, the download page and the web Console, so a user isn't
    /// left with an exe that does nothing.
    #[test]
    fn webview_missing_says_what_to_do() {
        let (title, text) = super::webview_missing_text();
        assert!(title.contains("WebView2"));
        assert!(text.contains("download page") && text.contains("console.ferritefw.dev") && text.contains("Evergreen"));
        assert!(super::WEBVIEW2_URL.starts_with("https://developer.microsoft.com/"));
    }

    /// console#231: a WebView2 version means found; an error or an empty version (older loaders' "found" with none)
    /// means missing, so the dialog shows instead of a window that never opens.
    #[test]
    fn webview_found_only_with_a_version() {
        assert!(super::webview_found::<()>(Ok("131.0.2903.112")));
        assert!(!super::webview_found(Err("HRESULT 0x80070002: not found")));
        assert!(!super::webview_found::<()>(Ok("")));
        assert!(!super::webview_found::<()>(Ok("  ")));
    }

    /// A save that fails names the path and the system's reason; a permission says what to check; as root, says to
    /// run as one's own user with the dialout group for the cable.
    #[test]
    fn file_errors_say_why_and_what_next() {
        let p = Path::new("/home/a/Downloads/radio-backup.json");
        let e = Error::new(ErrorKind::PermissionDenied, "Permission denied (os error 13)");
        let m = file_error_as("save", p, &e, false);
        assert!(
            m.starts_with("Couldn't save /home/a/Downloads/radio-backup.json: Permission denied (os error 13)."),
            "{m}"
        );
        assert!(m.contains("check its permissions"), "{m}");
        assert!(!m.contains("root"), "{m}");

        let m = file_error_as("read back", p, &Error::new(ErrorKind::NotFound, "gone"), false);
        assert_eq!(m, "Couldn't read /home/a/Downloads/radio-backup.json back: gone.");

        let m = file_error_as("save", Path::new("/root/Downloads/x.json"), &Error::other("disk full"), true);
        assert!(m.starts_with("Couldn't save /root/Downloads/x.json: disk full."), "{m}");
        assert!(m.contains("running as root") && m.contains("usermod -aG dialout $USER"), "{m}");
    }

    /// The postMessage fallback's byte arrays: a plain array or a typed array's object; anything else, or a number past
    /// a byte, is no file.
    #[test]
    fn json_bytes_both_shapes() {
        assert_eq!(json_bytes(&serde_json::json!([1, 2, 255])), Some(vec![1, 2, 255]));
        assert_eq!(json_bytes(&serde_json::json!({"0": 7, "1": 8})), Some(vec![7, 8]));
        assert_eq!(json_bytes(&serde_json::json!([])), Some(vec![]));
        assert_eq!(json_bytes(&serde_json::json!([256])), None);
        assert_eq!(json_bytes(&serde_json::json!({"1": 7})), None, "a gap");
        assert_eq!(json_bytes(&serde_json::json!("abc")), None);
    }
}
