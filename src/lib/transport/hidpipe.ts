// The RM-08's USB link as a byte pipe (CONSOLE-RM08.md 1): Ferrite's link bytes in Radtel's 64-byte HID reports
// (report ID 0xF0, CRC-16/XMODEM; the framing is the Rust core's, core/src/usbhid.rs, Ferrite's own at32-usbd).
//
// Three things carry the reports: the browser's WebHID (webhid.ts), the desktop shell's hidapi (native.ts,
// src-tauri/src/hid.rs) and the development bridge (bridge.ts, tools/bridge.py --hid / --fake-rm08). Each is a
// `ReportPort`; `HidLink` turns one into the bytes the link code reads and writes, and `HidTransport` is the
// Transport (kind "usb") the rest of Console uses, exactly as it uses the cable.
import { HidPipe, Rm08Task } from "../core.ts";
import { runJob } from "./hidjob.ts";
import type { Transport } from "./types.ts";

export const VID = 0x2e3c;
export const PID = 0x5745;
export const REPORT_ID = 0xf0;
export const REPORT_LEN = 64;

/** How long the handshake's answer may take, and how many times it is sent. */
export const HELLO_MS = 1000;
export const HELLO_SENDS = 2;

/** 64-byte reports, ID first, both ways. */
export interface ReportPort {
  readonly label: string;
  /** A report from the radio (64 bytes with the ID; a port puts the ID back where its backend dropped it). */
  onReport: (r: Uint8Array) => void;
  /** The device went away (unplugged, the radio restarted). */
  onClose: (why: string) => void;
  send(report: Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** The same device again, no chooser; throws while it isn't there. */
  reopen?(): Promise<ReportPort>;
}

/** Who answered the handshake: Ferrite (the link is there), stock's app, something else, or nothing. */
export type UsbFirmware = "ferrite" | "stock" | "other" | "silent";

export class UsbOpenError extends Error {
  readonly firmware: UsbFirmware;
  /** The same device again (no chooser), for the stock-side jobs (rm08usb.ts) once the link wasn't there: set
   *  where the carrier can do it. */
  reopen?: () => Promise<ReportPort>;
  /** What carried it ("USB (RM-08)", the bridge's name). */
  label = "";
  /** "silent" from the bootloader's own answer (the app's handshake ACKed, stock's version refused), not from no
   *  answer at all (off, not up yet, or a device on its way off USB). */
  bootloader = false;
  constructor(firmware: UsbFirmware, message: string) {
    super(message);
    this.firmware = firmware;
  }
}

const SCREEN_CMD = 0x73; // 's': the RM-08's screen mirror (rm08screen.ts)

/** CRC-16/XMODEM, the reports' check (core/src/usbhid.rs). */
function crc16(b: ArrayLike<number>): number {
  let c = 0;
  for (let i = 0; i < b.length; i++) {
    c ^= b[i] << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

/** Puts back a report ID a backend dropped (63 bytes in, 64 out). */
export function withId(r: Uint8Array): Uint8Array {
  if (r.length === REPORT_LEN - 1 && r[0] !== REPORT_ID) {
    const out = new Uint8Array(REPORT_LEN);
    out[0] = REPORT_ID;
    out.set(r, 1);
    return out;
  }
  return r;
}

/** The console pipe over any report carrier: the handshake, then bytes each way. */
export class HidLink {
  private pipe = new HidPipe();
  private waitHello: ((f: UsbFirmware) => void) | null = null;
  /** Writes one after another, each report in order (the radio counts them). */
  private queue: Promise<void> = Promise.resolve();
  onData: (b: Uint8Array) => void = () => {};
  /** Reports lost or garbled either way (their bytes never arrived): the link's own checks and resends cover it. */
  onLoss: (what: string) => void = () => {};

  private send: (report: Uint8Array) => Promise<void>;

  // (no parameter properties: the unit tests run this file with Node's type stripping)
  constructor(send: (report: Uint8Array) => Promise<void>) {
    this.send = send;
  }

  /** The handshake (sent twice at most). Resolves who answered; "silent" when nothing did. */
  async hello(ms = HELLO_MS, sends = HELLO_SENDS): Promise<UsbFirmware> {
    for (let i = 0; i < sends; i++) {
      const got = new Promise<UsbFirmware>((ok) => {
        const timer = setTimeout(() => ok("silent"), ms);
        this.waitHello = (f) => {
          clearTimeout(timer);
          ok(f);
        };
      });
      await this.send(this.pipe.hello());
      const f = await got;
      this.waitHello = null;
      if (f !== "silent") return f;
    }
    return "silent";
  }

  /** While a job runs on this pipe's carrier (leaving stock's CPS mode): the reports go to it. */
  private job: ReportPort | null = null;

  /** Runs one of the core's jobs over this pipe's carrier. */
  async run(task: Rm08Task): Promise<void> {
    const port: ReportPort = { label: "", onReport: () => {}, onClose: () => {}, send: (r) => this.send(r), close: async () => {} };
    this.job = port;
    try {
      await runJob(port, task);
    } finally {
      this.job = null;
    }
  }

  /** Opens for the link: Ferrite only. Stock's app, which the handshake put in its CPS mode, is let go again (its
   *  version, session and end, as Ferrite's tools/rm08.py probe does: all reads). */
  async open(): Promise<void> {
    const f = await this.hello();
    if (f === "ferrite") return;
    if (f === "stock") {
      const leave = Rm08Task.leave_cps();
      let left = true;
      await this.run(leave).catch(() => {
        left = false;
      });
      leave.free();
      // The RM-08's bootloader answers the app's handshake as stock does (an empty ACK), then refuses stock's version
      // request (seen on the bench, Dec 11, 2026, started with EXIT + BAND held): it waits for an update.
      if (!left) {
        const e = new UsbOpenError("silent", "The RM-08 answered as its bootloader does: it waits for an update (Firmware can update it).");
        e.bootloader = true;
        throw e;
      }
    }
    if (f === "stock")
      throw new UsbOpenError(f, "This RM-08 runs its stock firmware: Ferrite's link isn't there. Install Ferrite first (Firmware).");
    if (f === "silent")
      throw new UsbOpenError(f, "The RM-08 didn't answer over USB: is it on? A radio waiting in its bootloader doesn't answer either (Firmware can update it).");
    throw new UsbOpenError(f, "The USB device answered, but not as Ferrite or the stock firmware do.");
  }

  /** The RM-08's screen mirror (LINK-80, rm08screen.ts): its 's' reports, with their count and data. */
  onScreen: ((seq: number, data: Uint8Array) => void) | null = null;

  /** Asks the screen mirror: 1 start, 2 keep on, 0 stop (an 's' report, after the handshake). */
  screen(arg: number): Promise<void> {
    const body = [SCREEN_CMD, (arg >> 8) & 0xff, arg & 0xff];
    const crc = crc16(body);
    const r = new Uint8Array(REPORT_LEN).fill(0xff);
    r.set([REPORT_ID, body.length + 2, ...body, crc >> 8, crc & 0xff]);
    const run = () => this.send(r);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** A report from the radio. */
  report(r: Uint8Array) {
    if (this.job) return this.job.onReport(r);
    const rr = withId(r);
    if (rr[2] === SCREEN_CMD && this.onScreen) {
      const n = rr[1];
      if (n >= 5 && n + 2 <= rr.length && crc16(rr.subarray(2, n)) === ((rr[n] << 8) | rr[n + 1]) && n > 5)
        this.onScreen((rr[3] << 8) | rr[4], rr.slice(5, n));
      return;
    }
    const data = this.pipe.read(rr);
    const kind = this.pipe.kind();
    if (kind === 1) {
      this.waitHello?.(this.pipe.firmware() as UsbFirmware);
      return;
    }
    if (kind === 0) {
      const lost = this.pipe.lost();
      if (lost) this.onLoss(`${lost} report${lost === 1 ? "" : "s"} from the radio lost`);
      // bytes before the handshake's answer belong to an earlier session
      if (data.length && !this.waitHello) this.onData(data);
    } else if (kind === 2) {
      if (this.pipe.status() === 0xe4) this.onLoss("the radio got a garbled report");
    } else this.onLoss("a garbled report from the radio");
  }

  write(bytes: Uint8Array): Promise<void> {
    const flat = this.pipe.write(bytes);
    const run = async () => {
      for (let i = 0; i < flat.length; i += REPORT_LEN) await this.send(flat.subarray(i, i + REPORT_LEN));
    };
    const r = this.queue.then(run, run);
    this.queue = r.catch(() => {});
    return r;
  }

  free() {
    this.pipe.free();
  }
}

/** The RM-08 over USB, as a Transport (kind "usb"): opened only once Ferrite answers the handshake. */
export class HidTransport implements Transport {
  readonly kind = "usb" as const;
  readonly slow = false;
  readonly label: string;
  onData: (b: Uint8Array) => void = () => {};
  onClose: (why: string) => void = () => {};
  private closing = false;
  private link: HidLink;
  private port: ReportPort;

  private constructor(port: ReportPort) {
    this.port = port;
    this.label = port.label;
    this.link = new HidLink((r) => port.send(r));
    this.link.onData = (b) => this.onData(b);
    this.link.onLoss = (what) => void import("../debuglog").then((m) => m.debugLog(`usb: ${what}`)).catch(() => {});
    port.onReport = (r) => this.link.report(r);
    port.onClose = (why) => {
      if (!this.closing) this.onClose(why);
    };
  }

  /** The handshake on an opened port; closes it again when Ferrite doesn't answer (a UsbOpenError says who did). */
  static async open(port: ReportPort): Promise<HidTransport> {
    const t = new HidTransport(port);
    try {
      await t.link.open();
    } catch (e) {
      t.closing = true;
      await port.close().catch(() => {});
      if (e instanceof UsbOpenError) {
        e.label = port.label;
        if (port.reopen) e.reopen = () => port.reopen!();
      }
      throw e;
    }
    return t;
  }

  /** The report port under the link, handed over for one of the stock-side jobs (the update's 'U' and the
   *  flasher, rm08usb.ts): the link reads nothing more, and the port's closing is the job's. */
  reports(): ReportPort {
    this.closing = true;
    this.port.onReport = () => {};
    this.port.onClose = () => {};
    this.link.free();
    return this.port;
  }

  write(bytes: Uint8Array): Promise<void> {
    return this.link.write(bytes);
  }

  /** The RM-08's screen mirror over this link (rm08screen.ts's Mirror). */
  get onScreen() {
    return this.link.onScreen;
  }
  set onScreen(f: ((seq: number, data: Uint8Array) => void) | null) {
    this.link.onScreen = f;
  }
  screen(arg: number): Promise<void> {
    return this.link.screen(arg);
  }

  async close() {
    this.closing = true;
    await this.port.close();
    this.link.free();
  }

  get reopen(): (() => Promise<HidTransport>) | undefined {
    const again = this.port.reopen;
    if (!again) return undefined;
    return async () => HidTransport.open(await again.call(this.port));
  }
}
