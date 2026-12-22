// A simulated RM-08 on the far side of a ReportPort, for the unit tests: stock's app (V0.14's CPS mode), Radtel's
// bootloader (as its flasher knows it) and Ferrite's console. Its own CRC and framing (not the core's), so the tests
// check the core against an independent copy of Ferrite's tools/rm08.py FakeRM08. No USB.
import type { ReportPort } from "../../src/lib/transport/hidpipe.ts";

export function crc16(d: Uint8Array): number {
  let c = 0;
  for (const b of d) {
    c ^= b << 8;
    for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

export function encode(cmd: number, arg: number, data: Uint8Array | number[] = [], pad = 0): Uint8Array {
  const d = Uint8Array.from(data);
  const r = new Uint8Array(64).fill(pad);
  r[0] = 0xf0;
  r[1] = d.length + 5;
  r[2] = cmd;
  r[3] = arg >> 8;
  r[4] = arg & 0xff;
  r.set(d, 5);
  const c = crc16(r.subarray(2, 5 + d.length));
  r[5 + d.length] = c >> 8;
  r[6 + d.length] = c & 0xff;
  return r;
}

export function decode(r: Uint8Array): { cmd: number; arg: number; data: Uint8Array } | null {
  if (r.length < 7 || r[0] !== 0xf0) return null;
  const n = r[1];
  if (n < 5 || n + 2 > r.length) return null;
  if (crc16(r.subarray(2, n)) !== ((r[n] << 8) | r[n + 1])) return null;
  return { cmd: r[2], arg: (r[3] << 8) | r[4], data: r.slice(5, n) };
}

const text = (s: string) => new TextEncoder().encode(s);
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
export const RAM_WINDOWS = [0x8000, 0x8020, 0x9000, 0x9020, 0x9040, 0xb000, 0xb020, 0xb040, 0xb060];

export type Mode = "stock" | "bootloader" | "ferrite";

export class FakeRm08 {
  mode: Mode;
  state = 0;
  spi = Uint8Array.from({ length: 0x10000 }, (_, i) => (i * 7 + (i >> 8)) & 0xff);
  sent: Uint8Array[] = [];
  cmds: number[] = [];
  count: number | null = null;
  flashed = new Map<number, Uint8Array>();
  finished = false;
  /** Requests whose reply goes missing: key "hello" | "count" | "finish" | packet index, value times. */
  drop = new Map<string | number, number>();
  error = new Map<string | number, number>();
  /** Answer the CPS handshake at all (the contract's bootloader doesn't): as the RM-08's on the bench (Dec 11,
   *  2026), an empty ACK, then stock's version request refused. */
  bootAnswersCps = false;
  seqOut = 0;
  /** Delay before each reply (ms). */
  delay = 0;
  ports: FakePort[] = [];
  /** Switched off by the owner (switchOff): not on USB. With `offHangs`, an open meanwhile never settles, as stock's
   *  device's did on Windows once the owner switched it off for EXIT + BAND (Dec 21, 2026, console#247). */
  off = false;
  offHangs = false;

  constructor(mode: Mode) {
    this.mode = mode;
  }

  /** A port to it; `reopen` gives a fresh one (the device back after a restart). */
  port(): FakePort {
    const p = new FakePort(this);
    this.ports.push(p);
    return p;
  }

  private out(r: Uint8Array) {
    const p = this.ports[this.ports.length - 1];
    setTimeout(() => p.onReport(r), this.delay);
  }

  private reply(cmd: number, status: number, data: Uint8Array | number[] = []) {
    this.out(encode(cmd, status, data, 0));
  }

  write(r: Uint8Array) {
    this.sent.push(r);
    const f = decode(r);
    if (!f) return this.reply(1, 0xe4);
    this.cmds.push(f.cmd);
    if (this.mode === "stock") this.stock(f);
    else if (this.mode === "bootloader") this.boot(f);
    else this.ferrite(f);
  }

  private stock(f: { cmd: number; arg: number; data: Uint8Array }) {
    if (this.state === 0) {
      if (same(f.data, text("PROGRAMC8000U"))) {
        this.state = 1;
        this.reply(1, 6);
      } else this.reply(1, 0xe4);
    } else if (this.state === 1) {
      if (f.cmd === 0x02) {
        this.state = 2;
        this.reply(f.cmd, 6, text("Ver0.14SVer1.00"));
      } else this.reply(f.cmd, 0xe3);
    } else if (this.state === 2) {
      if (f.cmd === 0x46) {
        this.state = 3;
        this.reply(f.cmd, 6, Array.from({ length: 32 }, (_, i) => i));
      } else if (f.cmd === 0x55) {
        this.reply(f.cmd, 6);
        this.restartAs("bootloader");
      } else this.reply(f.cmd, 0xe3);
    } else if (f.cmd === 0x52) {
      const w = RAM_WINDOWS.indexOf(f.arg);
      if (w >= 0) this.reply(f.cmd, 6, new Array(32).fill(0xa0 | w));
      else this.reply(f.cmd, 6, this.spi.slice(f.arg, f.arg + 32));
    } else if (f.cmd === 0x45) {
      this.reply(f.cmd, 6);
      this.state = 0;
    }
  }

  private fault(key: string | number): "drop" | number | null {
    const d = this.drop.get(key) ?? 0;
    if (d > 0) {
      this.drop.set(key, d - 1);
      return "drop";
    }
    const e = this.error.get(key);
    if (e !== undefined) {
      this.error.delete(key);
      return e;
    }
    return null;
  }

  private boot(f: { cmd: number; arg: number; data: Uint8Array }) {
    if (f.cmd === 1 && same(f.data, text("PROGRAMC8000U"))) return this.bootAnswersCps ? this.reply(1, 6) : undefined; // silent, as the contract says
    if (f.cmd === 2 && this.bootAnswersCps) return this.reply(2, 0xe3);
    const key = f.cmd === 1 ? "hello" : f.cmd === 4 ? "count" : f.cmd === 0x45 ? "finish" : f.arg;
    const fault = this.fault(key);
    if (fault === "drop") return;
    if (fault !== null) return this.reply(f.cmd, fault);
    if (f.cmd === 1) this.reply(1, same(f.data, text("BOOTLOADER")) ? 6 : 0xe1);
    else if (f.cmd === 4) {
      this.count = (f.data[0] << 8) | f.data[1];
      this.reply(4, 6);
    } else if (f.cmd === 3) {
      if (this.count === null || f.arg >= this.count || f.data.length !== 56) return this.reply(3, 0xe3);
      this.flashed.set(f.arg, f.data);
      this.reply(3, 6);
    } else if (f.cmd === 0x45) {
      this.finished = true;
      this.reply(0x45, 6);
    } else this.reply(f.cmd, 0xe1);
  }

  private ferrite(f: { cmd: number; arg: number; data: Uint8Array }) {
    if (f.cmd === 1 && same(f.data, text("PROGRAMC8000U"))) {
      this.seqOut = 0;
      this.reply(1, 6, text("FERRITE"));
    } else if (f.cmd === 0x63) {
      // an echo, each byte + 1: enough to see the bytes go both ways
      const back = f.data.map((b) => (b + 1) & 0xff);
      for (let i = 0; i < back.length; i += 57) this.out(encode(0x63, this.seqOut++, back.subarray(i, i + 57), 0));
    } else if (f.cmd === 0x55) {
      this.reply(f.cmd, 6);
      this.restartAs("bootloader");
    } else this.reply(f.cmd, 0xe3);
  }

  /** The owner switches the radio off: its device goes. */
  switchOff() {
    this.off = true;
    const p = this.ports[this.ports.length - 1];
    if (p && !p.gone) {
      p.gone = true;
      p.onClose("switched off");
    }
  }

  /** The owner switches it on again as `mode` (EXIT + BAND held: "bootloader"). */
  switchOn(mode: Mode) {
    this.mode = mode;
    this.state = 0;
    this.off = false;
  }

  /** The radio restarts: the open port goes away, the device comes back as `mode`. */
  private restartAs(mode: Mode) {
    const p = this.ports[this.ports.length - 1];
    setTimeout(() => {
      this.mode = mode;
      this.state = 0;
      p.gone = true;
      p.onClose("restarted");
    }, 5);
  }

  get image(): Uint8Array {
    const keys = [...this.flashed.keys()].sort((a, b) => a - b);
    const out = new Uint8Array(keys.length * 56);
    keys.forEach((k, i) => out.set(this.flashed.get(k)!, i * 56));
    return out;
  }
}

export class FakePort implements ReportPort {
  label = "fake RM-08";
  onReport: (r: Uint8Array) => void = () => {};
  onClose: (why: string) => void = () => {};
  gone = false;
  closed = false;
  private dev: FakeRm08;
  constructor(dev: FakeRm08) {
    this.dev = dev;
  }
  async send(r: Uint8Array) {
    if (this.gone || this.closed) throw new Error("the device is gone");
    this.dev.write(r);
  }
  async close() {
    this.closed = true;
  }
  reopen(): Promise<FakePort> {
    if (this.dev.off) return this.dev.offHangs ? new Promise<FakePort>(() => {}) : Promise.reject(new Error("not on USB"));
    return Promise.resolve(this.dev.port());
  }
}
