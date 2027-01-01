//! The radio's Bluetooth (the BT513 module) through `btleplug`: service FFE0, characteristic FFE1 (notify, write
//! without response), 20-byte writes 25 ms apart (LINK-25). The radio is picked by the platform's device ID, never
//! by name (every radio advertises "walkie-talkie"). FFE1 carries the link; FF31, the module's own control
//! characteristic, takes one write only: the per-connection speed unlock (LINK-15.1, `3F 3F 3F 3F 02` and 15 random
//! bytes, approved Oct 14, 2026), refused here in any other shape. No AT command is ever sent.
//!
//! Every wait on the system's Bluetooth has a limit ([`within`]). On macOS a request about a radio the system has
//! already let go of is never answered (btleplug drops it unanswered), and one such wait in `close` held every later
//! open: "Connecting…" until Console was restarted (console#297).

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use btleplug::api::bleuuid::uuid_from_u16;
use btleplug::api::{
    Central as _, CentralEvent, CharPropFlags, Characteristic, Manager as _, Peripheral as _, ScanFilter,
    ValueNotification, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral};
use ferrite_console_core::timing::{BLE_CHUNK, BLE_PACE_MS};
use futures::stream::BoxStream;
use futures::StreamExt;
use serde::Serialize;
use tokio::sync::{Mutex, OnceCell};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::Event;

/// The radio found (a scan of 5 s at most) and connected.
const CONNECT_LIMIT: Duration = Duration::from_secs(15);
/// One request to a connected radio: its services, its notifications on, a write's piece.
const STEP_LIMIT: Duration = Duration::from_secs(8);
/// One request while letting go of a radio, or stopping a scan.
const CLEANUP_LIMIT: Duration = Duration::from_secs(3);
/// The same when the link is known to be gone: most likely no answer comes.
const GONE_LIMIT: Duration = Duration::from_millis(500);

/// `f`'s result, or an error once `limit` has passed: `failed` says what didn't work ("Couldn't ...").
async fn within<T, E: std::fmt::Display>(
    limit: Duration,
    failed: &str,
    f: impl Future<Output = Result<T, E>>,
) -> Result<T, String> {
    match tokio::time::timeout(limit, f).await {
        Ok(r) => r.map_err(|e| format!("{failed}: {e}")),
        Err(_) => Err(format!("{failed}: no answer.")),
    }
}

/// Connects, finds FFE1 and turns its notifications on; a radio that fails part way is let go of.
async fn bring_up<P: btleplug::api::Peripheral>(
    p: &P,
) -> Result<(Characteristic, BoxStream<'static, ValueNotification>), String> {
    let steps = async {
        within(CONNECT_LIMIT, "Couldn't connect over Bluetooth", p.connect()).await?;
        within(STEP_LIMIT, "Couldn't read the radio's Bluetooth services", p.discover_services()).await?;
        let ch = p
            .characteristics()
            .into_iter()
            .find(|c| c.service_uuid == SERVICE && c.uuid == DATA)
            .ok_or_else(|| "This device has no FFE0/FFE1 (not an RT-950 Pro's Bluetooth?).".to_string())?;
        let notes = within(STEP_LIMIT, "Couldn't listen to the radio", p.notifications()).await?;
        within(STEP_LIMIT, "Couldn't start the radio's notifications", p.subscribe(&ch)).await?;
        Ok((ch, notes))
    };
    let r = steps.await;
    if r.is_err() {
        // Also after a connect that timed out: the system would go on trying, and a later open would meet it.
        release(p, None, false).await;
    }
    r
}

/// Lets go of a radio: its notifications off (`ch`), then disconnected. `gone`: the link had dropped already.
async fn release<P: btleplug::api::Peripheral>(p: &P, ch: Option<&Characteristic>, gone: bool) {
    if let (Some(ch), false) = (ch, gone) {
        if let Err(e) = within(CLEANUP_LIMIT, "bluetooth: notifications not stopped", p.unsubscribe(ch)).await {
            crate::debug::line(&e);
        }
    }
    let limit = if gone { GONE_LIMIT } else { CLEANUP_LIMIT };
    if let Err(e) = within(limit, "bluetooth: not disconnected", p.disconnect()).await {
        crate::debug::line(&e);
    }
}

/// Writes to `ch` in 20-byte pieces, 25 ms apart.
async fn write_pieces<P: btleplug::api::Peripheral>(
    p: &P,
    ch: &Characteristic,
    bytes: &[u8],
    kind: WriteType,
) -> Result<(), String> {
    for part in chunks(bytes) {
        within(STEP_LIMIT, WRITE_FAILED, p.write(ch, part, kind)).await?;
        tokio::time::sleep(Duration::from_millis(BLE_PACE_MS.into())).await;
    }
    Ok(())
}

const WRITE_FAILED: &str = "Bluetooth write failed";

pub const SERVICE: Uuid = uuid_from_u16(0xffe0);
pub const DATA: Uuid = uuid_from_u16(0xffe1);
pub const CONTROL: Uuid = uuid_from_u16(0xff31);

/// LINK-15.1: the only FF31 write: `3F 3F 3F 3F`, selector `02` (115200), 15 bytes the caller drew at random.
pub fn is_unlock(token: &[u8]) -> bool {
    token.len() == 20 && token[..5] == [0x3F, 0x3F, 0x3F, 0x3F, 0x02]
}
/// The name the BT513 advertises (every radio the same).
pub const RADIO_NAME: &str = "walkie-talkie";

/// One device in the picker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BleRow {
    /// The platform's ID (a UUID on macOS, the address elsewhere): what `open` takes.
    pub id: String,
    pub name: String,
    pub rssi: Option<i16>,
}

/// A radio: it advertises FFE0, or the BT513's name.
pub fn is_radio(name: Option<&str>, services: &[Uuid]) -> bool {
    services.contains(&SERVICE) || name == Some(RADIO_NAME)
}

/// Splits a write into the pieces the radio takes (LINK-25).
pub fn chunks(bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
    bytes.chunks(BLE_CHUNK)
}

/// The Bluetooth adapter, found once and kept: a peripheral found in a scan belongs to its adapter.
#[derive(Default)]
pub struct Radios {
    adapter: OnceCell<Adapter>,
}

/// Bluetooth that can't start, with the usual fix on Linux (BlueZ's service, reached over D-Bus).
fn unavailable(e: &dyn std::fmt::Display) -> String {
    if cfg!(target_os = "linux") {
        format!(
            "Bluetooth isn't available. On Linux, Ferrite Console uses the bluetooth service (BlueZ): check it's \
             running (systemctl status bluetooth) and that Bluetooth is turned on. ({e})"
        )
    } else {
        format!("Bluetooth isn't available: {e}")
    }
}

impl Radios {
    async fn adapter(&self) -> Result<&Adapter, String> {
        self.adapter
            .get_or_try_init(|| async {
                let manager = Manager::new().await.map_err(|e| unavailable(&e))?;
                let adapters = manager.adapters().await.map_err(|e| unavailable(&e))?;
                adapters.into_iter().next().ok_or_else(|| "This computer has no Bluetooth adapter.".to_string())
            })
            .await
    }

    /// Starts scanning (no filter: some adverts carry the name without FFE0); `devices` reads what it found.
    pub async fn scan_start(&self) -> Result<(), String> {
        let a = self.adapter().await?;
        a.start_scan(ScanFilter::default()).await.map_err(|e| {
            format!("Couldn't scan for Bluetooth devices (is Bluetooth on, and allowed for Ferrite Console?): {e}")
        })
    }

    pub async fn scan_stop(&self) -> Result<(), String> {
        let a = self.adapter().await?;
        a.stop_scan().await.map_err(|e| e.to_string())
    }

    /// The radios seen so far, strongest first.
    pub async fn devices(&self) -> Result<Vec<BleRow>, String> {
        let a = self.adapter().await?;
        let mut out = Vec::new();
        for p in a.peripherals().await.map_err(|e| e.to_string())? {
            let Ok(Some(props)) = p.properties().await else { continue };
            if !is_radio(props.local_name.as_deref(), &props.services) {
                continue;
            }
            out.push(BleRow {
                id: p.id().to_string(),
                name: props.local_name.unwrap_or_else(|| "radio".into()),
                rssi: props.rssi,
            });
        }
        out.sort_by_key(|r| std::cmp::Reverse(r.rssi.unwrap_or(i16::MIN)));
        Ok(out)
    }

    async fn find(&self, id: &str) -> Result<Peripheral, String> {
        let a = self.adapter().await?;
        for round in 0..20 {
            for p in a.peripherals().await.map_err(|e| e.to_string())? {
                if p.id().to_string().eq_ignore_ascii_case(id) {
                    if round > 0 {
                        let _ = a.stop_scan().await;
                    }
                    return Ok(p);
                }
            }
            if round == 0 {
                a.start_scan(ScanFilter::default()).await.map_err(|e| e.to_string())?;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let _ = a.stop_scan().await;
        Err(format!("No Bluetooth radio with the ID {id} is in range (is the radio's Bluetooth on?)."))
    }

    /// Connects to the radio with this ID and starts its notifications.
    pub async fn open(&self, id: &str, sink: impl Fn(Event) + Send + Sync + 'static) -> Result<BleLink, String> {
        let a = within(CONNECT_LIMIT, "Couldn't start Bluetooth", self.adapter()).await?.clone();
        let p = within(CONNECT_LIMIT, "Couldn't find the radio", async { Ok::<_, String>(self.find(id).await) }).await;
        let _ = within(CLEANUP_LIMIT, "", a.stop_scan()).await;
        let p = p??;
        let (ch, mut notes) = bring_up(&p).await?;
        let mut events = match within(STEP_LIMIT, "Couldn't watch the Bluetooth connection", a.events()).await {
            Ok(e) => e,
            Err(e) => {
                release(&p, Some(&ch), false).await;
                return Err(e);
            }
        };
        let name = within(STEP_LIMIT, "", p.properties())
            .await
            .ok()
            .flatten()
            .and_then(|pr| pr.local_name)
            .unwrap_or_else(|| "radio".into());

        let closing = Arc::new(AtomicBool::new(false));
        let gone = Arc::new(AtomicBool::new(false));
        let sink = Arc::new(sink);
        let s = sink.clone();
        let reader = tokio::spawn(async move {
            while let Some(n) = notes.next().await {
                if n.uuid == DATA {
                    s(Event::Data(n.value));
                }
            }
        });
        let (s, quit, lost, me) = (sink.clone(), closing.clone(), gone.clone(), p.id());
        let watcher = tokio::spawn(async move {
            while let Some(e) = events.next().await {
                if matches!(e, CentralEvent::DeviceDisconnected(ref id) if *id == me) {
                    lost.store(true, Ordering::Relaxed);
                    if !quit.load(Ordering::Relaxed) {
                        s(Event::Closed(
                            "Bluetooth disconnected (out of range, or the radio's Bluetooth went off).".into(),
                        ));
                    }
                    return;
                }
            }
        });
        let kind = if ch.properties.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE) {
            WriteType::WithoutResponse
        } else {
            WriteType::WithResponse
        };
        Ok(BleLink {
            p,
            ch,
            kind,
            closing,
            gone,
            tasks: vec![reader, watcher],
            write_lock: Mutex::new(()),
            label: format!("Bluetooth: {name}"),
        })
    }
}

/// A connected radio.
pub struct BleLink {
    p: Peripheral,
    ch: Characteristic,
    kind: WriteType,
    closing: Arc<AtomicBool>,
    /// The system said the link dropped.
    gone: Arc<AtomicBool>,
    tasks: Vec<JoinHandle<()>>,
    /// Whole writes never interleave.
    write_lock: Mutex<()>,
    pub label: String,
}

impl BleLink {
    /// Writes to FFE1 in 20-byte pieces, 25 ms apart.
    pub async fn write(&self, bytes: &[u8]) -> Result<(), String> {
        let _held = self.write_lock.lock().await;
        if self.gone.load(Ordering::Relaxed) {
            return Err(format!("{WRITE_FAILED}: disconnected."));
        }
        write_pieces(&self.p, &self.ch, bytes, self.kind).await
    }

    /// LINK-15.1: the module's speed unlock on FF31, written with response (FF31 ignores a write without). Its
    /// `!!!!` answer comes on FFE1 like any data; the page drops it.
    pub async fn unlock(&self, token: &[u8]) -> Result<(), String> {
        if !is_unlock(token) {
            return Err("Only the speed unlock is ever written to FF31.".into());
        }
        let c = self
            .p
            .characteristics()
            .into_iter()
            .find(|c| c.service_uuid == SERVICE && c.uuid == CONTROL)
            .ok_or_else(|| "This radio's Bluetooth has no FF31.".to_string())?;
        let _held = self.write_lock.lock().await;
        within(STEP_LIMIT, WRITE_FAILED, self.p.write(&c, token, WriteType::WithResponse)).await
    }

    pub async fn close(self) {
        self.closing.store(true, Ordering::Relaxed);
        for t in &self.tasks {
            t.abort();
        }
        release(&self.p, Some(&self.ch), self.gone.load(Ordering::Relaxed)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use btleplug::api::{BDAddr, Descriptor, PeripheralProperties, Service};
    use btleplug::platform::PeripheralId;
    use std::collections::BTreeSet;
    use std::sync::Mutex as StdMutex;

    /// A radio whose `stuck` requests are never answered, as macOS leaves those about a radio it has let go of.
    #[derive(Debug, Clone, Default)]
    struct Fake {
        stuck: &'static [&'static str],
        asked: Arc<StdMutex<Vec<&'static str>>>,
    }

    impl Fake {
        fn stuck(stuck: &'static [&'static str]) -> Self {
            Fake { stuck, asked: Arc::default() }
        }
        async fn ask(&self, what: &'static str) -> btleplug::Result<()> {
            self.asked.lock().unwrap().push(what);
            if self.stuck.contains(&what) {
                std::future::pending::<()>().await;
            }
            Ok(())
        }
        fn asked(&self) -> Vec<&'static str> {
            std::mem::take(&mut self.asked.lock().unwrap())
        }
    }

    fn ffe1() -> Characteristic {
        Characteristic {
            uuid: DATA,
            service_uuid: SERVICE,
            properties: CharPropFlags::NOTIFY | CharPropFlags::WRITE_WITHOUT_RESPONSE,
            descriptors: BTreeSet::new(),
        }
    }

    #[async_trait::async_trait]
    impl btleplug::api::Peripheral for Fake {
        fn id(&self) -> PeripheralId {
            unimplemented!()
        }
        fn address(&self) -> BDAddr {
            BDAddr::default()
        }
        async fn properties(&self) -> btleplug::Result<Option<PeripheralProperties>> {
            Ok(None)
        }
        fn services(&self) -> BTreeSet<Service> {
            BTreeSet::from([Service { uuid: SERVICE, primary: true, characteristics: BTreeSet::from([ffe1()]) }])
        }
        async fn is_connected(&self) -> btleplug::Result<bool> {
            Ok(true)
        }
        async fn connect(&self) -> btleplug::Result<()> {
            self.ask("connect").await
        }
        async fn disconnect(&self) -> btleplug::Result<()> {
            self.ask("disconnect").await
        }
        async fn discover_services(&self) -> btleplug::Result<()> {
            self.ask("services").await
        }
        async fn write(&self, _: &Characteristic, _: &[u8], _: WriteType) -> btleplug::Result<()> {
            self.ask("write").await
        }
        async fn read(&self, _: &Characteristic) -> btleplug::Result<Vec<u8>> {
            unimplemented!()
        }
        async fn subscribe(&self, _: &Characteristic) -> btleplug::Result<()> {
            self.ask("subscribe").await
        }
        async fn unsubscribe(&self, _: &Characteristic) -> btleplug::Result<()> {
            self.ask("unsubscribe").await
        }
        async fn notifications(&self) -> btleplug::Result<BoxStream<'static, ValueNotification>> {
            self.ask("notifications").await?;
            Ok(futures::stream::empty().boxed())
        }
        async fn write_descriptor(&self, _: &Descriptor, _: &[u8]) -> btleplug::Result<()> {
            unimplemented!()
        }
        async fn read_descriptor(&self, _: &Descriptor) -> btleplug::Result<Vec<u8>> {
            unimplemented!()
        }
    }

    /// Runs `f` with the clock jumping to the next timer, and stops the test if it would wait over 2 minutes: an
    /// unbounded wait fails here instead of hanging.
    fn run<T>(f: impl Future<Output = T>) -> T {
        let rt = tokio::runtime::Builder::new_current_thread().enable_time().start_paused(true).build().unwrap();
        rt.block_on(async { tokio::time::timeout(Duration::from_secs(120), f).await.expect("waits for ever") })
    }

    /// console#297: whichever request is never answered, connecting ends with an error, the radio is let go of, and
    /// the next try connects.
    #[test]
    fn a_connect_never_answered_ends_and_the_next_one_works() {
        for (stuck, says) in [
            (&["connect", "disconnect"][..], "Couldn't connect over Bluetooth: no answer."),
            (&["services"], "Couldn't read the radio's Bluetooth services: no answer."),
            (&["notifications"], "Couldn't listen to the radio: no answer."),
            (&["subscribe", "disconnect"], "Couldn't start the radio's notifications: no answer."),
        ] {
            run(async {
                let p = Fake::stuck(stuck);
                assert_eq!(bring_up(&p).await.err().as_deref(), Some(says));
                assert_eq!(p.asked().last(), Some(&"disconnect"), "{stuck:?}: let go of");
                let (ch, _) = bring_up(&Fake::default()).await.expect("the next try");
                assert_eq!(ch.uuid, DATA);
            });
        }
    }

    /// console#297: letting go of a radio macOS has dropped ends too (this held the lock every later open waits on),
    /// at once when the drop was seen; and a write then fails instead of holding the link.
    #[test]
    fn letting_go_of_a_dropped_radio_ends() {
        run(async {
            let p = Fake::stuck(&["unsubscribe", "disconnect", "write"]);
            release(&p, Some(&ffe1()), false).await;
            assert_eq!(p.asked(), ["unsubscribe", "disconnect"]);
            let t = tokio::time::Instant::now();
            release(&p, Some(&ffe1()), true).await;
            assert_eq!(p.asked(), ["disconnect"]);
            assert!(t.elapsed() < Duration::from_secs(1));
            let w = write_pieces(&p, &ffe1(), &[0; 45], WriteType::WithoutResponse).await;
            assert_eq!(w, Err("Bluetooth write failed: no answer.".into()));
            assert_eq!(p.asked(), ["write"], "the rest of the write isn't tried");
        });
    }

    #[test]
    fn uuids_are_the_bt513s() {
        assert_eq!(SERVICE.to_string(), "0000ffe0-0000-1000-8000-00805f9b34fb");
        assert_eq!(DATA.to_string(), "0000ffe1-0000-1000-8000-00805f9b34fb");
    }

    #[test]
    fn radios_by_service_or_name() {
        assert!(is_radio(None, &[SERVICE]));
        assert!(is_radio(Some("walkie-talkie"), &[]));
        assert!(!is_radio(Some("AirPods"), &[uuid_from_u16(0x180f)]));
        assert!(!is_radio(None, &[uuid_from_u16(0xff31)]));
        // LINK-15.1: FF31 takes only the speed unlock
        let mut t = [0x3Fu8; 20];
        t[4] = 2;
        assert!(is_unlock(&t));
        t[4] = 3;
        assert!(!is_unlock(&t), "another selector");
        assert!(!is_unlock(b"AT+BAUD?\r\n"));
    }

    #[test]
    fn writes_split_at_twenty_bytes() {
        let bytes: Vec<u8> = (0..45).collect();
        let parts: Vec<usize> = chunks(&bytes).map(<[u8]>::len).collect();
        assert_eq!(parts, [20, 20, 5]);
    }
}
