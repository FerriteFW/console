// The RM-08's screen mirror (Ferrite's LINK-80) for Live View: on this radio Ferrite sends no UI readback; what it
// draws comes over USB in 's' HID reports instead, coded as the panel's windows and pixel runs
// (drivers/at32-usbd/src/screen.rs). The decoder is tools/rm08_screen.py's, op for op.
//
// The stream (one byte first per op; `last` the last pixel's colour, `cache` 64 colours by hash):
//   00-3F INDEX (cache[b]), 40-7F RUN (b&3F)+1 of last, 80-BF n LONG RUN ((b&3F)<<8|n)+1 of last,
//   C0 lo hi COLOR (into the cache), C1 x0 y0 x1 y1 WINDOW (u16 LE each, inclusive), C2 'S' 'Y' 'N' SYNC.
//
// Asking ('s' with arg): 1 start (the radio draws everything again), 2 keep on (each second; a radio that hears
// nothing for a while stops by itself), 0 stop.

export const SCREEN_CMD = 0x73; // 's'
/** ferrite-core's `link::event::SCREEN`: the stream over Bluetooth (LINK-80.1). */
export const SCREEN_EVENT = 11;
type ScreenView = import("./core").ScreenView;
const SYNC = [0xc2, 0x53, 0x59, 0x4e];

const chash = (c: number) => ((c >> 11) * 3 + ((c >> 5) & 63) * 5 + (c & 31) * 7) & 63;

/** What draws a stream: pixels here ([`MirrorDecoder`], USB), drawing commands in the RM-08's core ([`ViewDecoder`]). */
export type ScreenDecoder = {
  readonly w: number;
  readonly h: number;
  readonly px: Uint16Array;
  readonly syncs: number;
  /** It draws commands, and those that came aren't its own release's (LINK-80.2): it needs pixels. */
  readonly commands?: boolean;
  readonly unfit?: boolean;
  feed(data: Uint8Array): void;
  resync(): void;
  takeDirty(): [number, number, number, number] | null;
};

/** The core's viewer (ferrite_ui::tee): over Bluetooth the radio sends what it draws, about 1 KB a screen, and the
 *  same drawing code draws it here (LINK-80.1). */
export class ViewDecoder implements ScreenDecoder {
  readonly commands = true;
  px: Uint16Array = new Uint16Array(0);
  readonly w: number;
  readonly h: number;
  private view: ScreenView;

  constructor(view: ScreenView, w = 320, h = 240) {
    this.view = view;
    this.w = w;
    this.h = h;
  }
  get syncs() {
    return this.view.syncs();
  }
  get unfit() {
    return this.view.unfit();
  }
  feed(data: Uint8Array) {
    this.view.feed(data);
  }
  resync() {
    this.view.resync();
  }
  takeDirty(): [number, number, number, number] | null {
    const d = this.view.take_dirty();
    if (d.length < 4) return null;
    this.px = this.view.pixels();
    return [d[0], d[1], d[2], d[3]];
  }
}

export class MirrorDecoder implements ScreenDecoder {
  readonly w: number;
  readonly h: number;
  readonly px: Uint16Array;
  private cache = new Uint16Array(64);
  private last = 0;
  private win = [0, 0, 0, 0];
  private x = 0;
  private y = 0;
  private op: number[] = [];
  private synced = false;
  private hunt = 0;
  syncs = 0;
  /** Changed since the last take: x0, y0, x1, y1, or null. */
  dirty: [number, number, number, number] | null = null;

  constructor(w = 320, h = 240) {
    this.w = w;
    this.h = h;
    this.px = new Uint16Array(w * h);
    this.win = [0, 0, w - 1, h - 1];
  }

  private put(c: number, n: number) {
    const [x0, y0, x1, y1] = this.win;
    let { x, y } = this;
    let d = this.dirty;
    for (let i = 0; i < n; i++) {
      if (x < this.w && y < this.h) {
        this.px[y * this.w + x] = c;
        if (!d) d = this.dirty = [x, y, x, y];
        else {
          if (x < d[0]) d[0] = x;
          if (y < d[1]) d[1] = y;
          if (x > d[2]) d[2] = x;
          if (y > d[3]) d[3] = y;
        }
      }
      if (x >= x1) {
        x = x0;
        y = y >= y1 ? y0 : y + 1;
      } else x++;
    }
    this.x = x;
    this.y = y;
    this.last = c;
  }

  /** A report lost: nothing more makes sense until the next SYNC. */
  resync() {
    this.synced = false;
    this.hunt = 0;
    this.op = [];
  }

  feed(data: Uint8Array) {
    for (const b of data) {
      if (!this.synced) {
        this.hunt = b === SYNC[this.hunt] ? this.hunt + 1 : b === SYNC[0] ? 1 : 0;
        if (this.hunt === SYNC.length) {
          this.synced = true;
          this.cache.fill(0);
          this.last = 0;
          this.op = [];
          this.syncs++;
        }
        continue;
      }
      const o = this.op;
      o.push(b);
      const k = o[0];
      const need = k >= 0x80 && k <= 0xbf ? 2 : k === 0xc0 ? 3 : k === 0xc1 ? 9 : k === 0xc2 ? 4 : 1;
      if (o.length < need) continue;
      this.op = [];
      if (k <= 0x3f) this.put(this.cache[k], 1);
      else if (k <= 0x7f) this.put(this.last, (k & 0x3f) + 1);
      else if (k <= 0xbf) this.put(this.last, (((k & 0x3f) << 8) | o[1]) + 1);
      else if (k === 0xc0) {
        const c = o[1] | (o[2] << 8);
        this.cache[chash(c)] = c;
        this.put(c, 1);
      } else if (k === 0xc1) {
        const v = (i: number) => o[i] | (o[i + 1] << 8);
        this.win = [v(1), v(3), v(5), v(7)];
        this.x = this.win[0];
        this.y = this.win[1];
      } else if (k === 0xc2 && o[1] === SYNC[1] && o[2] === SYNC[2] && o[3] === SYNC[3]) {
        this.cache.fill(0);
        this.last = 0;
        this.syncs++;
      } else this.resync();
    }
  }

  takeDirty() {
    const d = this.dirty;
    this.dirty = null;
    return d;
  }
}

/** What the mirror needs from the USB link (HidTransport): its 's' reports, and asking. */
export type MirrorLink = {
  /** The stream has drawing commands: the core's viewer reads it. */
  readonly commands?: boolean;
  /** Set before a start: the radio sends pixels instead (LINK-80.2). */
  pixels?: boolean;
  onScreen: ((seq: number, data: Uint8Array) => void) | null;
  screen(arg: number): Promise<void>;
};

/** The mirror over Bluetooth (LINK-80.1): the same stream in the link's `SCREEN` events, each with flags (1: the
 *  stream starts over here) and the next bytes. The session's subscription starts, keeps and stops it, so asking only
 *  passes a start on (`restart`). */
export class EventMirror implements MirrorLink {
  readonly commands = true;
  pixels = false;
  onScreen: MirrorLink["onScreen"] = null;
  private n = 0;
  private restart: () => void;
  private has: (seq: number) => Promise<unknown>;
  private unsaid = 0;
  private seq = 0;
  private saying = false;

  /** `has`: tells the radio the last event that came. It sends four at most unheard (more overfill the module). */
  constructor(restart: () => void, has: (seq: number) => Promise<unknown>) {
    this.restart = restart;
    this.has = has;
  }

  async screen(arg: number) {
    if (arg === 1) this.restart();
  }

  private async say() {
    if (this.saying) return;
    this.saying = true;
    while (this.unsaid >= 2) {
      this.unsaid = 0;
      await this.has(this.seq).catch(() => {}); // unheard, the radio goes on after a second
    }
    this.saying = false;
  }

  /** An event after its kind byte, and its counter; `gap`: some event before it was lost. */
  event(p: Uint8Array, gap: boolean, seq = 0) {
    this.seq = seq;
    this.unsaid++;
    void this.say();
    if (p[0] & 1) this.n = 0;
    else this.n += gap ? 2 : 1;
    this.onScreen?.(this.n & 0xffff || (p[0] & 1 ? 0 : 1), p.slice(1));
  }
}

/** One viewer: starts the radio's mirror, keeps it on, starts over after a lost report, stops it. */
export class Mirror {
  readonly dec: ScreenDecoder;
  private link: MirrorLink;
  private seq: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Reports taken (for "Reading the screen…" until the first). */
  reports = 0;

  constructor(link: MirrorLink, w = 320, h = 240, dec: ScreenDecoder = new MirrorDecoder(w, h)) {
    this.link = link;
    this.dec = dec;
  }

  start() {
    this.link.onScreen = (seq, data) => this.report(seq, data);
    this.seq = null;
    if (this.link.commands) this.link.pixels = !this.dec.commands;
    this.ask(1);
    this.timer = setInterval(() => this.ask(2), 1000);
  }

  private ask(arg: number) {
    this.link.screen(arg).catch(() => {});
  }

  private report(seq: number, data: Uint8Array) {
    if (this.seq !== null && seq !== ((this.seq + 1) & 0xffff) && seq !== 0) {
      this.dec.resync();
      this.ask(1); // a report lost: the radio draws everything again
    }
    if (seq === 0) this.dec.resync(); // a restart: its first report begins with what was left of an op, then SYNC
    this.seq = seq;
    this.reports++;
    this.dec.feed(data);
    if (this.dec.unfit && this.link.commands && !this.link.pixels) {
      this.link.pixels = true; // another release's fonts or commands: its pixels are always right
      this.ask(1);
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.link.onScreen) this.ask(0);
    this.link.onScreen = null;
  }
}
