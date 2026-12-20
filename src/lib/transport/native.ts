// Native transports for the Tauri apps. The desktop webviews (WKWebView on macOS, WebKitGTK on Linux) have no Web
// Serial or Web Bluetooth, so the shell (src-tauri/src) moves the bytes: the cable through the `serialport` crate,
// Bluetooth through `btleplug` (FFE0/FFE1; FF31 only for the speed unlock, LINK-15.1, which the shell checks). The user picks a port or a radio in the app's own
// picker (picker.svelte.ts); received bytes and the close reason come back on a Tauri channel.
import { picker, type PickItem } from "../picker.svelte";
import type { ReportPort } from "./hidpipe";
import type { Transport, TransportKind } from "./types";

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const api = () => import("@tauri-apps/api/core");

type PortRow = { name: string; detail: string; cable: boolean };
type BleRow = { id: string; name: string; rssi: number | null };
/** `conn`: the shell's number for this open; writes and the close name it, so an older connection of the page's
 *  never reaches a newer one (src-tauri/src/lib.rs). */
type Opened = { label: string; baud: number | null; conn: number };
type HidRow = { path: string; name: string; serial: string; interface: number };

const sources = {
  cable: {
    async list(): Promise<PickItem[]> {
      const { invoke } = await api();
      const rows = await invoke<PortRow[]>("serial_ports");
      return rows.map((r) => ({ id: r.name, name: r.name.replace(/^\/dev\/cu\./, ""), detail: r.detail, likely: r.cable }));
    },
  },
  // The RM-08 (2E3C:5745) through hidapi: src-tauri/src/hid.rs.
  usb: {
    every: 1000,
    async list(): Promise<PickItem[]> {
      const { invoke } = await api();
      const rows = await invoke<HidRow[]>("hid_devices");
      return rows.map((r) => ({ id: r.path, name: r.name, detail: r.serial ? `serial ${r.serial}` : r.path, likely: true }));
    },
  },
  bluetooth: {
    every: 800,
    async start() {
      const { invoke } = await api();
      await invoke("ble_scan_start");
    },
    async stop() {
      const { invoke } = await api();
      await invoke("ble_scan_stop");
    },
    async list(): Promise<PickItem[]> {
      const { invoke } = await api();
      const rows = await invoke<BleRow[]>("ble_devices");
      // By ID, never by name: every radio advertises "walkie-talkie".
      return rows.map((r) => ({ id: r.id, name: r.name, detail: `${r.id}${r.rssi != null ? ` · ${r.rssi} dBm` : ""}`, likely: true }));
    },
  },
};

/** How many RM-08s hidapi sees on USB now. */
export async function nativeRm08s(): Promise<number> {
  const { invoke } = await api();
  return (await invoke<HidRow[]>("hid_devices")).length;
}

export class NativeTransport implements Transport {
  readonly slow: boolean;
  label = "";
  baud?: number;
  setBaud?: (rate: number) => Promise<void>;
  unlock?: () => Promise<boolean>;
  onData: (b: Uint8Array) => void = () => {};
  onClose: (why: string) => void = () => {};
  private closing = false;

  private id = "";
  private conn = 0;

  private constructor(readonly kind: TransportKind) {
    this.slow = kind === "bluetooth";
    if (kind === "cable") {
      // LINK-11: the shell changes the port's rate in place.
      this.setBaud = async (rate: number) => {
        const { invoke } = await api();
        await invoke("transport_set_baud", { rate });
        this.baud = rate;
      };
    } else {
      // LINK-15.1: the module's speed unlock (the shell writes only this shape to FF31)
      this.unlock = async () => {
        const token = new Uint8Array(20);
        token.set([0x3f, 0x3f, 0x3f, 0x3f, 0x02]);
        crypto.getRandomValues(token.subarray(5));
        try {
          const { invoke } = await api();
          await invoke("transport_unlock", { token: Array.from(token) });
          return true;
        } catch {
          return false;
        }
      };
    }
  }

  static async open(kind: TransportKind): Promise<NativeTransport> {
    if (kind !== "cable" && kind !== "bluetooth") throw new Error(`No native transport for ${kind}.`);
    return NativeTransport.openId(kind, await picker.pick(kind, sources[kind]));
  }

  /** A port by name or a radio by device ID, with no picker. */
  private static async openId(kind: "cable" | "bluetooth", id: string): Promise<NativeTransport> {
    const { invoke, Channel } = await api();
    const t = new NativeTransport(kind);
    const events = new Channel<ArrayBuffer | string>();
    events.onmessage = (m) => {
      if (typeof m === "string") {
        if (!t.closing) t.onClose(m);
      } else t.onData(new Uint8Array(m));
    };
    const opened = await invoke<Opened>("transport_open", { kind, id, events });
    t.id = id;
    t.conn = opened.conn;
    t.label = opened.label;
    if (opened.baud != null) t.baud = opened.baud;
    return t;
  }

  /** The same port path, or the same radio by its device ID, again (reconnecting). */
  reopen(): Promise<NativeTransport> {
    return NativeTransport.openId(this.kind as "cable" | "bluetooth", this.id);
  }

  /** Writes one after another: each invoke is its own task in the shell, and two (the windowed WRITE_MANY frames)
   *  could reach the port in either order (the serial-comms review, Nov 17, as Web Serial's queue for issue #33). */
  private queue: Promise<void> = Promise.resolve();

  write(bytes: Uint8Array): Promise<void> {
    const run = async () => {
      const { invoke } = await api();
      await invoke("transport_write", { bytes: Array.from(bytes), conn: this.conn });
    };
    const r = this.queue.then(run, run);
    this.queue = r.catch(() => {});
    return r;
  }

  async close() {
    this.closing = true;
    const { invoke } = await api();
    await invoke("transport_close", { conn: this.conn });
  }
}

/** The RM-08's HID reports through the shell (hidapi): each event is one 64-byte report, ID first; each write one
 *  report. The console pipe and the handshake run here in the webview (hidpipe.ts), as in the browser. */
export class NativeHidPort implements ReportPort {
  label = "USB (RM-08)";
  onReport: (r: Uint8Array) => void = () => {};
  onClose: (why: string) => void = () => {};
  private closing = false;
  private queue: Promise<void> = Promise.resolve();
  private conn = 0;

  private constructor(
    private id: string,
    private kind: "usb" | "touch" = "usb",
    private explain: (why: string) => string = (why) => why,
  ) {}

  /** The app's picker (the 2E3C:5745 devices hidapi sees), then the device opened. */
  static async open(): Promise<NativeHidPort> {
    return NativeHidPort.openId(await picker.pick("usb", sources.usb));
  }

  /** The RM-08 through a Ferrite Touch panel (src-tauri/src/touch.rs: the shell opens the panel's relay, `url` with
   *  its access code); the same reports. `explain` puts the shell's close reasons ("closed: ...") in words; the
   *  shell's open errors ("refused: ...", "unreachable: ...") are the caller's (rm08touch.svelte.ts). */
  static async openTouch(url: string, label: string, explain: (why: string) => string): Promise<NativeHidPort> {
    const p = await NativeHidPort.openId(url, "touch", explain);
    p.label = label;
    return p;
  }

  private static async openId(id: string, kind: "usb" | "touch" = "usb", explain?: (why: string) => string): Promise<NativeHidPort> {
    const { invoke, Channel } = await api();
    const p = new NativeHidPort(id, kind, explain);
    const events = new Channel<ArrayBuffer | string>();
    events.onmessage = (m) => {
      if (typeof m === "string") {
        if (!p.closing) p.onClose(p.explain(m));
      } else p.onReport(new Uint8Array(m));
    };
    const opened = await invoke<Opened>("transport_open", { kind, id, events });
    p.conn = opened.conn;
    p.label = opened.label;
    return p;
  }

  /** The one RM-08 on USB, no picker (the installer in a new session); an error when none or several. */
  static async only(): Promise<NativeHidPort> {
    const { invoke } = await api();
    const rows = await invoke<HidRow[]>("hid_devices");
    if (rows.length !== 1) throw new Error(rows.length ? "More than one RM-08 is connected: pick one." : "The RM-08 isn't on USB yet.");
    return NativeHidPort.openId(rows[0].path);
  }

  /** The same device path; after a restart hidapi may give it another path, so the one RM-08 listed then. The
   *  Touch: the same panel. */
  async reopen(): Promise<NativeHidPort> {
    if (this.kind === "touch") return NativeHidPort.openTouch(this.id, this.label, this.explain);
    const { invoke } = await api();
    const rows = await invoke<HidRow[]>("hid_devices");
    const id = rows.some((r) => r.path === this.id) ? this.id : rows.length === 1 ? rows[0].path : null;
    if (!id) throw new Error(rows.length ? "More than one RM-08 is connected: pick one." : "The RM-08 isn't back yet.");
    return NativeHidPort.openId(id);
  }

  send(report: Uint8Array): Promise<void> {
    const run = async () => {
      const { invoke } = await api();
      await invoke("transport_write", { bytes: Array.from(report), conn: this.conn });
    };
    const r = this.queue.then(run, run);
    this.queue = r.catch(() => {});
    return r;
  }

  async close() {
    this.closing = true;
    const { invoke } = await api();
    await invoke("transport_close", { conn: this.conn });
  }
}
