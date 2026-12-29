// The connection and what the Live View shows, as Svelte state: connect (cable, Bluetooth, demo), HELLO, the PIN
// when the radio asks for it, INFO, the cable's faster rate, then the screen: the UI readback polled on the cable,
// and on Bluetooth the radio's own compact updates (LINK-47, LINK-48) through a subscription (LINK-46), which also
// carries the APRS events the APRS pages ask for.
import { bluetoothNote, rt950Session } from "./sessionkind";
import { liveAtConnect, liveStreams } from "./livegate";
import { debugLog } from "./debuglog";
import { loadCore, modelById, newLiveClient, P, parseEvent, RM08, RT950, useCoreFor, type LiveClient, type RadioModel, parseUi, stateMerge, stateParse, tunePayload, type AprsEvent, type Hello, type Info, type RadioNow, type TuneOp, type Ui } from "./core";
import { Link, RadioError, TimeoutError } from "./link";
import { cablePrefs } from "./cablePrefs.svelte";
import { LossWatch } from "./bleStep";
import { mismatch, type Mismatch } from "./mismatch.ts";
import { provider, type Transport, type TransportKind } from "./transport";
import { BridgeTransport } from "./transport/bridge";
import { HidTransport, UsbOpenError, type ReportPort } from "./transport/hidpipe";
import { sleep } from "./transport/types";
import { RM08_BUILD } from "./rm08build";
import { EventMirror, SCREEN_EVENT, type MirrorLink } from "./rm08screen";
import { RM08_SOON, unknownModel } from "./comingsoon";
import { rm08touch } from "./rm08touch.svelte";

/** "updating": Firmware Update holds the cable (no link: the bootloader's protocol, or waiting for the restart).
 *  "outdated": the radio answered HELLO with another protocol (decision 385): the link stays open for Firmware Update
 *  alone (`mismatch` says why); nothing else uses it. */
export type Phase = "idle" | "connecting" | "pin" | "connected" | "outdated" | "updating";

declare const __CONSOLE_VERSION__: string;
const CONSOLE_VERSION = typeof __CONSOLE_VERSION__ === "string" ? __CONSOLE_VERSION__ : "dev";

/** Cable: a readback every so often (each takes ~50-100 ms at 115200). Bluetooth: back to back (~1 s each). */
const POLL_GAP_MS = { cable: 150, bluetooth: 0, usb: 150, demo: 150 } as const;
/** Readbacks failing in a row before the bar says the radio isn't answering. */
const FAILS_SHOWN = 2;
/** A subscription is renewed this often (the radio drops it after 10 s without a frame: LINK-46). */
const RENEW_MS = 5000;
/** Live View by events: no update this long (the radio sends one at least every 5 s) asks for the whole state. */
const UI_SILENT_MS = 12_000;
/** Live View: the radio's INFO asked again this often, for a callsign changed on the radio itself (console#281). */
const INFO_MS = 10_000;
/** The cable's readbacks failing in a row before the radio counts as gone (restarted: it speaks 115200 again). */
const LOST_AFTER = 5;
/** Reconnecting: a try this often (the first few quicker), for this long at most. */
const RETRY_MS = [1000, 2000, 2000, 3000, 5000];
const RETRY_FOR_MS = 30 * 60_000;
/** `?liveview=events` uses the updates on the cable too; `?liveview=poll` polls on Bluetooth too. */
const LIVE_MODE = new URLSearchParams(typeof location === "undefined" ? "" : location.search).get("liveview");

/** An APRS event (or `gap`: events were lost: read the lists again). */
export type EventListener = (ev: AprsEvent | null, gap: boolean) => void;

class Radio {
  phase = $state<Phase>("idle");
  kind = $state<TransportKind | null>(null);
  label = $state("");
  /** The port or radio is open and the session is starting (HELLO, INFO): set as soon as `open` returns, cleared
   *  at each connect. The welcome closes on it rather than waiting the seconds Bluetooth takes to answer. */
  opened = $state(false);
  baud = $state<number | null>(null);
  hello = $state<Hello | null>(null);
  /** The radio connected (core/src/model.rs): from HELLO's model byte (none: the RT-950 Pro), or a USB connection
   *  (an RM-08) before it; null while not connected. Its screen, keys, supply and what Console may do follow it. */
  model = $state<RadioModel | null>(null);
  /** An RM-08 found over USB without Ferrite's link (CONSOLE-RM08.md 1): on its stock firmware (it answered the
   *  handshake without FERRITE, and was let go from its CPS mode again), or silent (waiting in its bootloader, or
   *  off). The Firmware page offers what can be done with it; `open` gives the same device again, no chooser. Null
   *  otherwise; cleared by the next connect. */
  /** An RM-08 restarting after its update, Console connecting to it again: its pages stay meanwhile. */
  private usbRestarting = $state(false);
  usbFound = $state<{ firmware: "stock" | "silent"; label: string; open: () => Promise<ReportPort> } | null>(null);
  info = $state<Info | null>(null);
  ui = $state<Ui | null>(null);
  /** LINK-67: the radio state (the radio, each slot) while something wants it (`want(who, SUB_STATE)`); null
   *  otherwise. */
  now = $state<RadioNow | null>(null);
  private stateRec = new Uint8Array();
  /** LINK-67: a whole-state read in flight, and the STATE events taken meanwhile (with the link's frame count). */
  private stateReading = false;
  private stateQueued: [number, Uint8Array][] = [];
  /** How long the last readback took, ms. */
  uiMs = $state(0);
  /** Readbacks failed in a row. */
  fails = $state(0);
  error = $state("");
  /** A note for the bar ("230400 baud"). */
  note = $state("");
  /** A key's refusal, shown a few seconds. */
  keyNote = $state("");
  #live = $state(true);
  /** console#224: the Live View page is open (LiveView.svelte sets it); over Bluetooth it streams only then. */
  liveViewOpen = $state(false);
  /** console#224: Live View streams now (`live`, and over Bluetooth only on its page: livegate.ts). */
  private get liveNow() {
    return liveStreams(this.kind, this.#live, this.liveViewOpen);
  }
  /** Live View polling on; turning it on reads the screen at once. */
  get live() {
    return this.#live;
  }
  set live(v: boolean) {
    this.#live = v;
    this.refresh();
    this.subWake?.();
  }
  pinError = $state("");
  /** The link dropped and Console is picking the same radio up again by itself: why it dropped, and the tries so
   *  far; null when not reconnecting. */
  retrying = $state<{ why: string; tries: number } | null>(null);
  /** A transfer (channels read or written) holds the link: the Live View stops polling meanwhile. */
  busy = $state("");

  /** What is subscribed now (LINK-46: 1 heard, 2 messages, 4 Live View, 8 the event log: LINK-57); 0 none. */
  subMask = $state(0);
  /** The radio answered SUBSCRIBE `unknown type`: firmware before LINK-46 (polling only, no APRS events). */
  noEvents = $state(false);
  /** Live View comes from the radio's updates now (not the polled readback). */
  get liveByEvents() {
    return (this.subMask & 4) !== 0;
  }
  /** Live View by events, or about to be: the subscription loop (re)subscribes for it, so no readback is asked meanwhile
   *  (one came each time a write's `busy` ended, before the SUBSCRIBE: a second of Bluetooth for nothing). */
  private get byEventsSoon() {
    return this.liveByEvents || (this.wanted() & 4) !== 0;
  }
  /** Live View's event bytes a second (the last 10 s), and the updates and whole-state asks so far. */
  liveRate = $state(0);
  liveUpdates = $state(0);
  liveResyncs = $state(0);

  private link: Link | null = null;
  private t: Transport | null = null;
  private wake: (() => void) | null = null;
  private generation = 0;
  /** What each part of Console wants events for (its mask). */
  private wants = new Map<string, number>();
  private listeners = new Set<EventListener>();
  private listsListeners = new Set<() => void>();
  private acarsListeners = new Set<(head: Uint8Array | null) => void>();
  private subWake: (() => void) | null = null;
  private resync = false;
  private lastEvSeq: number | null = null;
  private lastUiAt = 0;
  private live_: LiveClient | null = null;
  private evLog: [number, number][] = [];
  /** Disconnecting: no more subscriptions. */
  private leaving = false;
  /** How to open this session's port or radio again with no chooser (the transport's `reopen`). */
  private reopen: (() => Promise<Transport>) | null = null;
  private retryGen = 0;
  /** Bluetooth's rate this connection (115200 unlocked, 9600; 0 not Bluetooth). */
  private bleRate = 0;
  /** Bluetooth stepped down after losses (bleStep.ts): reconnects stay at 9600; a new Connect tries 115200 again. */
  private bleSlowNext = false;
  private losses = new LossWatch();
  private stepping = false;

  /** The link while connected (channel programming uses it directly); never for a radio on another protocol. */
  get connectedLink(): Link | null {
    return this.phase === "connected" ? this.link : null;
  }

  /** Why Console doesn't write this radio's memory (channels, zones, settings, lists), or null when it does: the
   *  radio's build stores nothing (none today: GOAL-14 was lifted for storing). The pages grey their Write buttons with it; the link refuses such
   *  writes before the first frame (link.ts `WritesRefused`). */
  get writeRefusal(): string | null {
    const m = this.model;
    if (!m || m.spi_writes) return null;
    return `Writing to the ${m.name} isn't supported yet: Ferrite on it doesn't write the radio's memory. Reading, editing and saving to a file work.`;
  }

  /** Decision 385: the radio speaks another link protocol: why, and which side needs the update; null otherwise. */
  get mismatch(): Mismatch | null {
    if (this.phase !== "outdated" || !this.hello) return null;
    return mismatch(this.hello.protocol, P.protocol, this.hello.firmware, CONSOLE_VERSION);
  }

  available() {
    return provider.available();
  }

  /** The radio whose pages Console shows: the one connected, else an RM-08 found over USB without the link. */
  /** A session only the RT-950 Pro can have (the programming cable; Bluetooth but for an RM-08's), being opened or
   *  open: the pages show the RT-950 Pro's steps whatever was picked. */
  get cableSession(): boolean {
    return this.phase !== "idle" && rt950Session(this.kind, this.model?.id ?? null, RM08_BUILD);
  }

  /** Connected by a wire the radio takes raw writes from (LINK-60): the cable, or the RM-08's USB. */
  get wired(): boolean {
    return this.kind === "cable" || this.kind === "usb";
  }

  get shownModel(): RadioModel | null {
    return this.model ?? (this.usbFound || (this.usbRestarting && this.retrying) ? modelById(RM08) : null);
  }

  /**
   * The RM-08's update takes the USB link's report port from a connected session (Ferrite, or a radio on another
   * protocol): polling stops; the bar shows "Firmware Update holds" it until `usbUpdateDone`. Null when the
   * connection isn't an RM-08's USB.
   */
  takeUsbForUpdate(): ReportPort | null {
    const t = this.t;
    if ((this.phase !== "connected" && this.phase !== "outdated") || !t || t.kind !== "usb" || !t.reports) return null;
    for (const f of this.beforeTake) f();
    ++this.generation; // the poll loop stops; the link's close is the update's now
    this.wake?.();
    this.phase = "updating";
    this.busy = "";
    this.note = "";
    this.ui = null;
    this.link?.close();
    this.link = null;
    this.t = null; // the update closes the port (and opens the bootloader's)
    return t.reports();
  }

  /**
   * The RM-08's update is over (from a session or from a radio found over USB): `port` is the device it ran on (now
   * closed). Done: Console connects to it again by itself as it restarts (a stock image answers as stock: the
   * Firmware page's options then). Failed: the radio may wait in its bootloader, which the Firmware page can update
   * again.
   */
  async usbUpdateDone(port: ReportPort, ok: boolean, why = "") {
    const again = port.reopen ? () => port.reopen!() : null;
    if (this.phase === "updating") await this.teardown();
    this.usbFound = null;
    if (!again) return;
    if (!ok) {
      this.usbFound = { firmware: "silent", label: port.label, open: again };
      this.error = why;
      return;
    }
    this.reopen = async () => HidTransport.open(await again());
    this.usbRestarting = true;
    this.lost("The radio restarts with its new firmware.");
  }

  async connect(kind: TransportKind) {
    this.stopRetry();
    this.bleSlowNext = false;
    if (RM08_BUILD && kind === "usb") rm08touch.forget();
    return this.connectWith(() => provider.open(kind));
  }

  /** The development bridge (tools/bridge.py): the cable or the simulator over a local WebSocket. */
  async connectBridge(url?: string) {
    this.stopRetry();
    return this.connectWith(() => BridgeTransport.open(url));
  }

  /** The RM-08 through a Ferrite Touch panel (rm08touch.svelte.ts): its relay carries the radio's USB reports, so it
   *  is a USB connection as any (stock and the bootloader are told apart, and the Firmware page's ways take it). */
  async connectTouch(address?: string, code?: string) {
    if (!RM08_BUILD) return;
    this.stopRetry();
    return this.connectWith(async () => HidTransport.open(await rm08touch.port(address, code)));
  }

  /** Stop reconnecting (the bar's Stop, or another connection started). */
  /** The RM-08's USB link while connected over it (Live View's screen mirror), else null. */
  usbLink(): HidTransport | null {
    return this.phase === "connected" && this.t instanceof HidTransport ? this.t : null;
  }

  /** The RM-08's screen mirror for Live View: its USB link, or over Bluetooth the link's events (LINK-80.1) while
   *  Live View streams; null when neither. */
  mirrorLink(): MirrorLink | null {
    return this.usbLink() ?? (this.mirrorsByEvents && this.liveNow ? this.eventMirror : null);
  }
  private get mirrorsByEvents() {
    return RM08_BUILD && this.phase === "connected" && this.kind === "bluetooth" && this.model?.slug === "rm08";
  }
  private eventMirror = new EventMirror(() => {
    this.resync = true;
    this.subWake?.();
  }, async (seq) => {
    if (this.subMask & 4) await this.link?.screenHas(this.subMask, seq, this.eventMirror.pixels);
  });

  stopRetry() {
    if (!this.retrying) return;
    this.retryGen++;
    this.retrying = null;
  }

  /**
   * The link dropped (cable pulled, the radio restarted, Bluetooth gone): open the same port or radio again in the
   * background, quietly, until it answers (no chooser, no welcome). Listen stays off (LINK-13.5); Live View and the
   * pages' event subscriptions come back by themselves (they live here, not in the link).
   */
  private lost(why: string) {
    const reopen = this.reopen;
    if (!reopen || this.leaving) {
      this.error = why;
      return;
    }
    const g = ++this.retryGen;
    this.retrying = { why, tries: 0 };
    this.error = "";
    const start = performance.now();
    void (async () => {
      for (let i = 0; ; i++) {
        await sleep(RETRY_MS[Math.min(i, RETRY_MS.length - 1)]);
        if (g !== this.retryGen) return;
        if (performance.now() - start > RETRY_FOR_MS) {
          this.retrying = null;
          this.error = `${why} Console stopped trying to reconnect after 30 minutes.`;
          return;
        }
        if (this.phase !== "idle") continue;
        this.retrying = { why, tries: i + 1 };
        let t: Transport;
        try {
          t = await reopen();
        } catch (e) {
          // An RM-08 that came back on its stock firmware (back to stock): not Ferrite's link, so no more tries.
          if (RM08_BUILD && e instanceof UsbOpenError && e.firmware === "stock" && e.reopen) {
            this.retryGen++;
            this.retrying = null;
            this.usbFound = { firmware: "stock", label: e.label || this.label, open: e.reopen };
            this.error = e.message;
            return;
          }
          continue; // not back yet
        }
        if (g !== this.retryGen || this.phase !== "idle") {
          await t.close().catch(() => {});
          return;
        }
        await this.connectWith(async () => t, true);
        if (g !== this.retryGen) return;
        if (this.phase === "connected" || this.phase === "outdated" || this.phase === "pin") {
          this.retryGen++;
          this.retrying = null;
          return;
        }
      }
    })();
  }

  /**
   * Firmware Update takes the cable from a connected session (or a radio on another protocol: decision 385): polling
   * stops; the link stays usable for REBOOT. The bar shows "Updating firmware" until `handBack` or `disconnect`.
   */
  /**
   * SAFE-8.2: the radio's last start followed a crash (a fault, with its address) or a hang, from the readback's
   * `restart` line; null when it didn't. Shown on About and in the debug info, so a crash on the radio comes back
   * with its address (Nov 17, 2026: crashes on opening Nearby from V/M's hold menu). Kept for the session.
   */
  crash = $state<{ after: "fault" | "hang"; pc: string; inARow: number; firmware: string; seen: string } | null>(null);

  private setUi(u: Ui | null) {
    this.ui = u;
    const line = u?.lines.find((l) => l.startsWith("restart "));
    const m = line?.match(/after=(fault|hang)(?: pc=(0x[0-9a-fA-F]+))?(?: in_a_row=(\d+))?/);
    if (!m) return;
    const pc = m[2] ?? "";
    if (this.crash && this.crash.after === m[1] && this.crash.pc === pc) return;
    const firmware = `${this.info?.firmware ?? this.hello?.firmware ?? "?"} ${this.info?.build?.name ?? ""}`.trim();
    this.crash = { after: m[1] as "fault" | "hang", pc, inARow: Number(m[3] ?? 1), firmware, seen: new Date().toISOString() };
    debugLog(`radio: restarted after a ${m[1]}${pc ? ` at pc=${pc}` : ""} (${m[3] ?? 1} in a row), firmware ${firmware}`);
  }

  /** Called before an update or a data move takes the cable (Listen stops: listen.svelte.ts). */
  beforeTake: (() => void)[] = [];

  takeForUpdate(): { t: Transport; link: Link } | null {
    if ((this.phase !== "connected" && this.phase !== "outdated") || !this.link || !this.t || this.kind !== "cable") return null;
    for (const f of this.beforeTake) f();
    const gen = ++this.generation; // the poll loop stops
    this.wake?.();
    this.phase = "updating";
    this.busy = "";
    this.note = "";
    this.ui = null;
    const t = this.t;
    t.onClose = (why) => {
      if (gen === this.generation) this.drop(why);
    };
    return { t, link: this.link };
  }

  /**
   * Firmware Update with no session: the cable (or the bridge) opened as it is, for a radio waiting in the
   * bootloader after a failed update. No HELLO: the bootloader doesn't speak the link.
   */
  async openForUpdate(how: "cable" | "bridge"): Promise<Transport> {
    this.stopRetry();
    if (this.phase !== "idle") throw new Error("Disconnect first.");
    this.error = "";
    this.note = "";
    await loadCore();
    debugLog(`openForUpdate ${how}: core loaded, opening`);
    const t = how === "bridge" ? await BridgeTransport.open() : await provider.open("cable");
    const gen = ++this.generation;
    this.t = t;
    this.kind = t.kind;
    this.label = t.label;
    this.phase = "updating";
    t.onClose = (why) => {
      if (gen === this.generation) this.drop(why);
    };
    this.reopen = t.reopen ? () => t.reopen!() : null;
    return t;
  }

  /** Firmware Update or Finish the update still holds this transport (the cable wasn't pulled or let go). */
  holds(t: Transport): boolean {
    return this.phase === "updating" && this.t === t;
  }

  /** The update is done: the same cable, connected again as usual (HELLO, INFO, the faster rate). */
  async handBack(t: Transport) {
    if (this.phase !== "updating" || this.t !== t) return;
    this.link?.close();
    this.link = null;
    this.phase = "idle";
    await this.connectWith(async () => t);
    // The radio not answering yet after its update (still starting): keep trying by itself.
    if (this.phase === "idle" && this.reopen) this.lost(this.error || "The radio didn't answer after the update.");
  }

  /** `quiet`: a reconnect's try: a failure leaves no error behind (the next try comes). */
  private async connectWith(open: () => Promise<Transport>, quiet = false) {
    debugLog(`connect: phase ${this.phase}${quiet ? " (quiet)" : ""}`);
    if (this.phase !== "idle") return;
    this.leaving = false;
    this.error = "";
    this.note = "";
    this.usbFound = null;
    if (!quiet) this.usbRestarting = false;
    this.phase = "connecting";
    this.opened = false;
    const gen = ++this.generation;
    try {
      await loadCore();
      debugLog("connect: core loaded, opening");
      const t = await open();
      debugLog(`connect: opened ${t.label}`);
      this.opened = true;
      this.t = t;
      this.kind = t.kind;
      this.label = t.label;
      // console#224: a new Bluetooth connection opens Live View paused (a reconnect keeps what was chosen)
      if (!quiet) this.#live = liveAtConnect(t.kind);
      this.reopen = t.reopen ? () => t.reopen!() : null;
      // A USB connection (stock's HID identity, 2E3C:5745) is an RM-08 before any HELLO: its core from the start.
      // ("usb" is the HID transport's kind: the transport itself comes separately.)
      if (RM08_BUILD && (t.kind as string) === "usb") {
        await useCoreFor(RM08);
        this.model = modelById(RM08);
      }
      const link = new Link(t); // decision 408: no compression on the cable (Link's own default)
      link.onLoss = () => this.loss(gen);
      link.onRate = (rate) => {
        this.baud = rate;
        this.note = `${rate} baud (the radio went back to it)`;
      };
      this.link = link;
      t.onClose = (why) => {
        if (gen === this.generation) this.drop(why);
      };
      await link.open();
      let hello;
      try {
        hello = await link.hello();
      } catch (e) {
        // ferrite#421: a cable radio that never answers HELLO may still take the bootloader: Install's backup
        // reaches it, finds Ferrite, and offers Update from there.
        if (e instanceof TimeoutError && t.kind === "cable")
          throw new TimeoutError(
            `${e.message} Check it's on and the cable is in. If it runs Ferrite and still won't answer, use Install: its backup step reaches the radio through the bootloader, and then offers Update.`,
          );
        throw e;
      }
      // The radio (HELLO's model byte): Console's facts for it, and the core built for it (help texts, settings).
      // An RM-08 over USB whose Ferrite sends no model byte yet (before the link's change, CONSOLE-RM08.md 2) is
      // still an RM-08: the USB identity says so.
      const id = hello.model === RT950 && t.kind === "usb" ? RM08 : hello.model;
      const model = modelById(id);
      // An RM-08 in a release build: only that its support is coming (comingsoon.ts), nothing read or written.
      // (The text passed in, not looked up there, so the tester build's bundle drops it: check-release.mjs --rm08.)
      if (!model) throw new Error(unknownModel(id, RM08_BUILD ? "" : RM08_SOON));
      await useCoreFor(model.id);
      this.model = model;
      link.writesRefused = this.writeRefusal;
      this.hello = hello;
      if (!link.current) {
        // Decision 385: another protocol: kept open for Firmware Update only (no INFO, no faster rate, no events)
        debugLog(`connect: the radio speaks protocol ${hello.protocol}, this Console ${P.protocol}: update only`);
        this.phase = "outdated";
        return;
      }
      if (!hello.may_go_on) {
        this.phase = "pin";
        return;
      }
      await this.afterAuth(gen);
    } catch (e) {
      debugLog(`connect: failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
      if (gen === this.generation) await this.fail(e, quiet);
    }
  }

  /** LINK-13.3: the cable raised to 230400 (High speed); the rate in use and the bar's note. */
  private async raise(link: Link) {
    try {
      const rate = await link.raiseBaud();
      this.baud = rate;
      this.note = rate > 115200 ? `${rate} baud` : "115200 baud (the radio kept its rate)";
    } catch (e) {
      this.baud = this.t?.baud ?? null;
      this.note = `115200 baud (${(e as Error).message})`;
    }
    debugLog(`cable: high speed on, ${this.note}`);
  }

  /** Live View's High speed (decision 408): kept for the next connect, and the connected cable switched now. */
  async setHighSpeed(on: boolean) {
    cablePrefs.highSpeed = on;
    const link = this.link;
    if (!link || this.phase !== "connected" || !this.t?.setBaud) return;
    if (on) await this.raise(link);
    else {
      await link.lowerBaud().catch(() => {});
      this.baud = this.t.baud ?? 115200;
      this.note = "115200 baud";
      debugLog("cable: high speed off, 115200 baud");
    }
  }

  /** LINK-30: the PIN the radio asked for. Wrong: say so and ask again; locked out: say so. */
  async submitPin(pin: string) {
    const link = this.link;
    if (!link || this.phase !== "pin") return;
    this.pinError = "";
    try {
      await link.auth(pin);
      this.phase = "connecting";
      await this.afterAuth(this.generation);
    } catch (e) {
      if (e instanceof RadioError && e.status === 4) this.pinError = "Wrong PIN (wrong tries count toward the radio's lockout).";
      else if (e instanceof RadioError && e.status === 7) this.pinError = "The radio is locked out after wrong PINs: wait, then try again.";
      else await this.fail(e);
    }
  }

  private async afterAuth(gen: number) {
    const link = this.link!;
    this.info = await link.info();
    this.bleRate = 0;
    this.losses.reset();
    if (this.t?.unlock && this.bleSlowNext) {
      // Stepped down after losses (bleStep.ts): no unlock, so the module stays at 9600, and the radio with it.
      this.bleRate = 9600;
      this.note = "Bluetooth at 9600 (115200 was losing data)";
    } else if (this.t?.unlock) {
      // LINK-15.1: Bluetooth at 115200 when the radio and its module take it (ferrite decision 285)
      const rate = await link.bleFast().catch(() => 0);
      if (rate) this.note = bluetoothNote(rate, this.model?.id ?? null);
      this.bleRate = rate;
    }
    if (this.t?.setBaud) {
      // LINK-13.3, decision 408: 115200 unless High speed is on (Live View), then 230400.
      this.baud = this.t.baud ?? 115200;
      this.note = "115200 baud";
      if (cablePrefs.highSpeed) await this.raise(link);
      // High speed changed while this connect ran (setHighSpeed waits for "connected"): as it says now
      if (cablePrefs.highSpeed !== (this.baud ?? 115200) > 115200) {
        if (cablePrefs.highSpeed) await this.raise(link);
        else await link.lowerBaud().catch(() => {});
        this.baud = this.t?.baud ?? this.baud;
      }
    }
    if (gen !== this.generation) return;
    this.phase = "connected";
    this.lastEvSeq = null;
    this.live_?.free();
    this.live_ = newLiveClient();
    link.onEvent = (seq, p) => {
      if (gen === this.generation) this.event(seq, p);
    };
    void this.poll(gen);
    void this.subscriptions(gen);
  }

  /** Live View by the radio's updates: Bluetooth (unless `?liveview=poll`), or anywhere with `?liveview=events`. */
  private get eventsForLive() {
    if (this.noEvents || this.kind === "demo") return false;
    return LIVE_MODE === "events" || (this.kind === "bluetooth" && LIVE_MODE !== "poll");
  }

  /** The mask wanted now. */
  private wanted() {
    let m = 0;
    for (const w of this.wants.values()) m |= w;
    if (this.liveNow && !this.busy && this.eventsForLive) m |= 4;
    return this.noEvents || this.leaving ? 0 : m;
  }

  /**
   * Events for `who` (`mask`: 1 heard, 2 messages, 8 the event log, 16 the radio state, 32 the lists, 64 ACARS): subscribed while any part wants them. The returned function
   * stops wanting them.
   */
  want(who: string, mask: number): () => void {
    this.wants.set(who, mask);
    this.subWake?.();
    return () => {
      this.wants.delete(who);
      this.subWake?.();
    };
  }

  /** APRS events as they come (and `gap` when some were lost). The returned function stops listening. */
  onEvents(f: EventListener): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  /** LINK-77: ACARS's header changed (event kind 8, wanted with mask 64): its bytes, or null when events were lost.
   *  The returned function stops listening. */
  onAcars(f: (head: Uint8Array | null) => void): () => void {
    this.acarsListeners.add(f);
    return () => this.acarsListeners.delete(f);
  }

  /** LINK-71: the radio's channels, zones or range presets changed (wanted with mask 32). */
  onLists(f: () => void): () => void {
    this.listsListeners.add(f);
    return () => this.listsListeners.delete(f);
  }

  private event(seq: number, p: Uint8Array) {
    const gap = this.lastEvSeq !== null && seq !== ((this.lastEvSeq + 1) & 0xff);
    this.lastEvSeq = seq;
    if (p[0] === SCREEN_EVENT) {
      this.eventMirror.event(p.subarray(1), gap, seq);
      return;
    }
    if (p[0] === P.event.UI) {
      if (!(this.subMask & 4) || !this.live_) return;
      const now = performance.now();
      this.evLog.push([now, p.length + 6]);
      while (this.evLog.length && now - this.evLog[0][0] > 10_000) this.evLog.shift();
      const r = this.live_.apply(p.subarray(1));
      this.liveUpdates = this.live_.updates();
      this.liveResyncs = this.live_.resyncs();
      if (r === 0) {
        this.setUi(parseUi(this.live_.text()));
        this.lastUiAt = now;
        this.fails = 0;
        const span = Math.max(1000, now - this.evLog[0][0]);
        this.liveRate = Math.round((this.evLog.reduce((n, e) => n + e[1], 0) * 1000) / span);
      } else if (r === 2) {
        this.resync = true;
        this.subWake?.();
      }
      return;
    }
    if (p[0] === P.event.ACARS || gap) for (const f of this.acarsListeners) f(p[0] === P.event.ACARS && !gap ? p.slice(1) : null);
    if (p[0] === P.event.LISTS || gap) for (const f of this.listsListeners) f();
    if (p[0] === P.event.LISTS || p[0] === P.event.ACARS) return;
    if (p[0] === P.event.STATE) {
      // LINK-67.1: the parts that changed, over the record kept; a gap or a part that can't be placed reads it whole
      if (this.stateReading) {
        // a read is out: these parts go over its answer when they came after it (LINK-67)
        if (!gap) this.stateQueued.push([this.link?.frames ?? 0, p.slice(1)]);
        return;
      }
      const rec = gap ? undefined : stateMerge(this.stateRec, p.subarray(1));
      if (rec) this.takeState(rec);
      else void this.readState();
      return;
    }
    const ev = parseEvent(p);
    for (const f of this.listeners) f(ev, gap);
  }

  private takeState(rec: Uint8Array) {
    this.stateRec = rec;
    this.now = stateParse(rec);
  }

  /** UPD-29: the radio's power by one `STATE` read (the live state's when something already wants it): the
   *  battery's percent, and its (or a fixed supply's) mV; null when it can't be read. */
  async power(): Promise<{ pct: number; mv: number } | null> {
    const link = this.link;
    if (!link || this.phase !== "connected") return null;
    if (this.now) return { pct: this.now.battery_pct, mv: this.now.battery_mv };
    try {
      const s = stateParse(await link.ok(P.msg.STATE, new Uint8Array(), 3000));
      return s ? { pct: s.battery_pct, mv: s.battery_mv } : null;
    } catch {
      return null;
    }
  }

  /** LINK-67: the whole state by `STATE`. */
  private async readState() {
    const link = this.link;
    if (!link || this.stateReading) return;
    this.stateReading = true;
    this.stateQueued = [];
    try {
      let rec: Uint8Array | undefined = await link.ok(P.msg.STATE);
      // the answer is handled after the whole read it came in: the events after it in that read are newer
      const at = link.answeredAt.get(P.msg.STATE) ?? 0;
      for (const [n, parts] of this.stateQueued) if (n > at && rec) rec = stateMerge(rec, parts);
      if (rec) this.takeState(rec);
    } catch {
      /* the next event tries again */
    } finally {
      this.stateReading = false;
      this.stateQueued = [];
    }
  }

  /**
   * LINK-68: tunes slot `slot` (0-2) as home's keys would: a channel by number, ▲▼ steps, ◀▶ zones or bands, a zone,
   * the scan. True when the radio took it; a refusal shows its reason in the bar.
   */
  async tune(slot: number, op: TuneOp, value: number): Promise<boolean> {
    const link = this.link;
    if (!link || this.phase !== "connected") return false;
    try {
      await link.ok(P.msg.TUNE, tunePayload(slot, op, value));
      this.refresh();
      return true;
    } catch (e) {
      this.flash(e, "Tune");
      return false;
    }
  }

  /** LINK-69: a beacon now, as the radio's own Beacon now; a refusal (APRS off, KISS, no callsign) shows its reason. */
  async beaconNow(): Promise<boolean> {
    const link = this.link;
    if (!link || this.phase !== "connected") return false;
    try {
      await link.ok(P.msg.BEACON);
      this.keyNote = "Beacon sent";
      clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => (this.keyNote = ""), 4000);
      return true;
    } catch (e) {
      this.flash(e, "Beacon");
      return false;
    }
  }

  /** LINK-33: makes slot `slot` the active one, as the SLOT key. */
  async makeActive(slot: number): Promise<boolean> {
    const link = this.link;
    if (!link || this.phase !== "connected") return false;
    try {
      await link.ok(P.msg.SLOT, new Uint8Array([slot, 64]));
      this.refresh();
      return true;
    } catch (e) {
      this.flash(e, "Slot");
      return false;
    }
  }

  /**
   * The subscription (LINK-46): SUBSCRIBE when the mask wanted changes or the Live View must start over, renewed
   * every 5 s; mask 0 ends it.
   */
  private async subscriptions(gen: number) {
    let renewAt = 0;
    while (gen === this.generation && this.phase === "connected") {
      const link = this.link;
      const want = this.wanted();
      const now = performance.now();
      if (want & 4 && this.subMask & 4 && !this.mirrorsByEvents && now - this.lastUiAt > UI_SILENT_MS) this.resync = true;
      try {
        if (link && (want !== this.subMask || this.resync)) {
          this.resync = false;
          if (want & 4) {
            this.live_?.reset();
            this.lastUiAt = now;
          }
          const dict = await link.subscribe(want, false, this.mirrorsByEvents && this.eventMirror.pixels);
          if (gen !== this.generation) return;
          if (want & 4 && dict !== P.event.DICT) {
            this.noEvents = true; // a dictionary this Console doesn't know: poll instead
            await link.subscribe(0);
            this.subMask = 0;
          } else this.subMask = want;
          renewAt = performance.now() + RENEW_MS;
          this.wake?.(); // the poll loop starts or stops reading the screen
        } else if (link && want && now >= renewAt) {
          await link.subscribe(want, true, this.mirrorsByEvents && this.eventMirror.pixels);
          renewAt = performance.now() + RENEW_MS;
        }
      } catch (e) {
        if (gen !== this.generation) return;
        if (e instanceof RadioError && e.status === 2) {
          this.noEvents = true; // firmware before LINK-46
          this.subMask = 0;
          this.wake?.();
        }
      }
      await new Promise<void>((r) => {
        this.subWake = r;
        setTimeout(r, 1000);
      });
      this.subWake = null;
    }
  }

  /** INFO again while connected (console#281): the callsign, set by a settings write or on the radio itself, shows
   * without a reconnect. Kept as it is when nothing changed, so what follows `info` doesn't run again. */
  async refreshInfo(): Promise<void> {
    const link = this.link;
    if (!link || this.phase !== "connected") return;
    this.infoAt = performance.now();
    try {
      const i = await link.info();
      if (link === this.link && JSON.stringify(i) !== JSON.stringify(this.info)) this.info = i;
    } catch {
      /* the next turn asks again */
    }
  }
  private infoAt = 0;

  private async poll(gen: number) {
    this.infoAt = performance.now();
    while (gen === this.generation && this.phase === "connected") {
      if (this.liveNow && this.link && !this.busy && !this.byEventsSoon) {
        const t0 = performance.now();
        try {
          const text = await this.link.uiText();
          if (gen !== this.generation) return;
          this.setUi(parseUi(text));
          this.uiMs = Math.round(performance.now() - t0);
          this.fails = 0;
        } catch (e) {
          if (gen !== this.generation) return;
          this.fails++;
          if (!(e instanceof TimeoutError) && !(e instanceof RadioError)) {
            this.drop((e as Error)?.message ?? String(e));
            return;
          }
          // The cable's radio silent this long: restarted (back at 115200) or switched off: start over.
          if (this.kind === "cable" && this.fails >= LOST_AFTER && this.reopen) {
            this.drop("The radio stopped answering.");
            return;
          }
        }
      }
      // Live View shows the callsign: asked again now and then, for one changed on the radio
      if (this.liveNow && !this.busy && !this.fails && performance.now() - this.infoAt >= INFO_MS) await this.refreshInfo();
      if (gen !== this.generation) return;
      const gap = this.liveNow && !this.byEventsSoon ? POLL_GAP_MS[this.kind ?? "cable"] : this.liveNow ? INFO_MS : 60_000;
      await new Promise<void>((r) => {
        this.wake = r;
        setTimeout(r, Math.max(gap, 20));
      });
      this.wake = null;
    }
  }

  /** Test hook (e2e): the bridge's link drops as a pulled cable would. */
  bridgeDrop(): boolean {
    if (!(this.t instanceof BridgeTransport)) return false;
    this.t.dropForTest();
    return true;
  }

  /** The development bridge's simulator test hooks (tools/bridge.py): false when not on a bridge. */
  bridgeControl(msg: object): boolean {
    if (!(this.t instanceof BridgeTransport)) return false;
    this.t.sendControl(msg);
    return true;
  }

  /** The page is closing: the cable's rate back to 115200, best effort (no waiting). */
  releaseNow() {
    if (this.phase === "connected") this.link?.releaseNow();
  }

  /** Read the screen again now (after a key). */
  refresh() {
    this.wake?.();
  }

  get notAnswering() {
    return this.fails >= FAILS_SHOWN;
  }

  /** A key: "short" or "long" (never PTT). True once the radio answered it. */
  async press(name: string, long = false): Promise<boolean> {
    if (!this.link || this.phase !== "connected") return false;
    try {
      await this.link.key(name, long ? "long" : "short");
      this.refresh();
      return true;
    } catch (e) {
      this.flash(e);
      return false;
    }
  }

  async knob(steps: number) {
    if (!this.link || this.phase !== "connected" || !steps) return;
    try {
      await this.link.knob(steps);
      this.refresh();
    } catch (e) {
      this.flash(e);
    }
  }

  private flashTimer: ReturnType<typeof setTimeout> | undefined;
  /** A key's refusal, shown a few seconds in the bar. */
  private flash(e: unknown, what = "Key") {
    this.keyNote = `${what}: ${(e as Error).message}`;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => (this.keyNote = ""), 4000);
  }

  /** A loss on the link (bleStep.ts): on Bluetooth at 115200, the second within a minute steps down to 9600. */
  private loss(gen: number) {
    if (gen !== this.generation || this.phase !== "connected" || this.kind !== "bluetooth" || this.bleRate !== 115200 || this.stepping) return;
    if (this.losses.note(performance.now())) void this.stepDown(gen);
  }

  /**
   * Bluetooth at 115200 kept losing data (the edge of range: the air resends, the module's small buffer overruns):
   * the radio asked to 9600 once any transfer has finished, then the radio reconnected without the module's unlock,
   * so both ends are at 9600. Later reconnects stay there; a new Connect tries 115200 again.
   */
  private async stepDown(gen: number) {
    const link = this.link;
    if (!link) return;
    this.stepping = true;
    try {
      debugLog("bluetooth: losing data at 115200: stepping down to 9600");
      this.bleSlowNext = true;
      this.note = "Bluetooth losing data: going to 9600…";
      // A page's whole job (a write and its read back) finishes first, at the old rate: up to 2 minutes.
      for (let waited = 0; this.busy && waited < 120_000 && gen === this.generation; waited += 250) await sleep(250);
      if (gen !== this.generation) return;
      await link.bleSlow();
      if (gen !== this.generation) return;
      await this.teardown();
      this.lost("Bluetooth was losing data at 115200: reconnecting at 9600.");
    } finally {
      this.stepping = false;
    }
  }

  private async fail(e: unknown, quiet = false) {
    const msg = (e as Error)?.message ?? String(e);
    // The chooser closed without a pick: not an error worth a banner.
    const cancelled = (e as Error)?.name === "NotFoundError" && /cancel|no port selected|chooser/i.test(msg);
    await this.teardown();
    // An RM-08 on USB in a release build (only the developer tools' bridge reaches one there): its coming-soon line.
    this.error = cancelled || quiet ? "" : !RM08_BUILD && e instanceof UsbOpenError ? RM08_SOON : msg;
    // An RM-08 without Ferrite's link (stock, or its bootloader): the Firmware page's options for it.
    if (RM08_BUILD && e instanceof UsbOpenError && (e.firmware === "stock" || e.firmware === "silent") && e.reopen && !quiet)
      this.usbFound = { firmware: e.firmware, label: e.label || "USB (RM-08)", open: e.reopen };
  }

  /** The link went away: a connected session reconnects by itself; anything else (an update) just says why. */
  private drop(why: string) {
    const was = this.phase === "connected";
    void this.teardown().then(() => (was ? this.lost(why) : (this.error = why)));
  }

  private async teardown() {
    this.generation++;
    this.wake?.();
    const t = this.t;
    this.link?.close();
    this.link = null;
    this.t = null;
    this.phase = "idle";
    this.ui = null;
    this.now = null;
    this.stateRec = new Uint8Array();
    this.hello = null;
    this.model = null;
    this.info = null;
    this.baud = null;
    this.kind = null;
    this.fails = 0;
    this.pinError = "";
    this.busy = "";
    this.subMask = 0;
    this.noEvents = false;
    this.resync = false;
    this.live_?.free();
    this.live_ = null;
    this.liveRate = 0;
    this.subWake?.();
    if (t) {
      try {
        await t.close();
      } catch {
        /* gone */
      }
    }
  }

  async disconnect() {
    // LINK-11: the cable back at 115200 first, so tools/flash.py and the terminal find the radio there.
    this.stopRetry();
    this.reopen = null;
    const link = this.link;
    this.leaving = true;
    if (link && this.phase === "connected" && this.subMask) {
      // LINK-46: events stop now, not 10 s later on a cable the next program may already hold.
      this.subMask = 0;
      try {
        await Promise.race([link.subscribe(0), sleep(1500)]);
      } catch {
        /* the session ends anyway */
      }
    }
    if (link && this.phase === "connected") {
      this.busy = "Restoring the cable's rate";
      try {
        await Promise.race([link.lowerBaud(), sleep(2500)]);
      } catch {
        /* best effort */
      }
    }
    await this.teardown();
    this.error = "";
    this.note = "";
  }
}

export const radio = new Radio();
export { sleep };

/** The codeplug parts' own `radio` block: what the radio said about itself (INFO), without its unique ID (codeplugs
 *  get shared; a .ferrite's manifest has the fingerprint for it). */
export function partRadio(): Record<string, string> {
  const i = radio.info;
  const m: Record<string, string> = { connection: radio.label };
  if (i) {
    m.firmware = i.firmware;
    m.callsign = i.callsign;
  }
  return m;
}
