// The RM-08 from stock to Ferrite and back over its USB (BACKUP-16, UPD-31, UPD-34; ferrite's tools/rm08.py
// install / restore / erase-ferrite and tools/restorer.py), as the RT-950 Pro's Install page does it over the cable
// (install.svelte.ts), with the RM-08's own ways:
//   - The whole-chip backup: the reader image (.binX, read only by construction) through Radtel's USB bootloader,
//     then over its console pipe the MCU's whole flash (`mdump` in 64 KB chunks, each read twice and compared: stock's
//     menu icons, which no .binX carries) and the whole SPI flash (`fdumpz`, every frame CRC-checked, the whole
//     against the radio's own `flashcrc`). Saved as one .fbin (spi.bin and mcu.bin) before anything is written.
//   - Install: the update file's RM-08 entry (ferrite-update-2, UPD-34: refused when it has none, or the chip is too
//     small; the language pack chosen, UPD-35): its .binX through the bootloader ('U' from the reader), then once
//     Ferrite answers its SPI parts over the link, then the layout stamp. A chip holding an earlier install's data
//     is erased first with the restorer (BACKUP-2.2, BACKUP-16.5).
//   - Update (the Firmware page, Ferrite running): the same with the language pack the radio holds kept.
//   - Back to stock: the restorer .binX, STOCK_RESTORE writing the backup's SPI data back into Ferrite's ranges
//     (never calibration, the bootloader's fonts or the update area), FINISH into the bootloader, then stock's app
//     with its icons (Radtel's .binX and the backup's MCU dump, `rm08.py stock-image`; never below 0x08004000).
//     Ferrite itself refuses STOCK_RESTORE on the RM-08 (LINK-76.6): the restorer always does it.
// Every bootloader FINISH (and the stamp's restart) switches the RM-08 off: a reset drops its power hold. Console
// asks the owner to press the power key and finds the radio again on USB.
import { debugLog } from "./debuglog";
import { saveAs } from "./download";
import { createZip, readZip } from "./zip";
import { CONSOLE_VERSION } from "./codeplug.svelte";
import {
  backupCheck,
  FfwFile,
  Fdump,
  loadCore,
  readerLine,
  RestorePlan,
  restoreStart,
  RM08,
  rm08ImageKind,
  rm08MdumpCommand,
  rm08ParseMcuChunk,
  rm08StockBinx,
  rm08StockNotes,
  rm08SysFlash,
  sha256Hex,
  statusText,
  type BackupCheck,
  type FdStep,
  type FfwSummary,
  type RestoreSummary,
} from "./core";
import { writeParts } from "./parts";
import { devOpts } from "./devopts.svelte";
import { Link, TimeoutError } from "./link";
import { radio } from "./radio.svelte";
import { rm08Firmware } from "./rm08panel.svelte";
import { updateRm08 } from "./rm08usb";
import { appFetch } from "./appfetch";
import { HidTransport, UsbOpenError, type ReportPort } from "./transport/hidpipe";
import { FILTERS, WebHidPort, webHid } from "./transport/webhid";
import { NativeHidPort, isTauri, nativeRm08s } from "./transport/native";
import { sleep, type Transport } from "./transport/types";
import { FDUMP_RESULT_RE, PROMPT_RE } from "./readerLines";
import { rm08touch } from "./rm08touch.svelte";
import type { Release } from "./install.svelte";

export type Picked = { name: string; bytes: Uint8Array };
type Manifest = { ferrite?: Release; rm08_reader?: Release; rm08_restorer?: Release };

/** How long Console waits for the owner to switch the radio on after a FINISH or the stamp. */
/** How long Console waits for the owner (the power key, EXIT + BAND): a step the owner takes, not a fault, so long. */
export const POWER_MS = 60 * 60_000;

/** `p`, or `why` as the error after `ms` (a native call on a device that went away may never settle). */
export function within<T>(p: Promise<T>, ms: number, why: string): Promise<T> {
  return new Promise<T>((ok, no) => {
    const timer = setTimeout(() => no(new Error(why)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        ok(v);
      },
      (e) => {
        clearTimeout(timer);
        no(e);
      },
    );
  });
}

/** How long a FINISH's restart may take to drop the device off USB before Console looks for it again. */
export const GONE_MS = 5000;
/** Ferrite's restart after the stamp: its device goes within this. */
export const RESTART_MS = 8000;

const STOPPED = "Stopped: the wait for the radio was cancelled. Start the step again when the radio is on.";
const STOPPED_WRITE = "Stopped: cancelled while your backup was being written back. Nothing is lost: start Back to stock again and Console writes it again from the start.";
/** How long the radio takes to come back as its bootloader after the restorer's FINISH (no reset): after this the
 *  owner is asked to switch it off and on (the restorer starts again and is handed over again). */
const BOOT_BACK_MS = 20_000;

/** A wait's pass that ends the wait with this error (the radio answered as something it shouldn't be now). */
class WaitEnds extends Error {
  readonly inner: Error;
  constructor(inner: Error) {
    super(inner.message);
    this.inner = inner;
  }
}
const MCU_BASE = 0x0800_0000;
const MCU_CHUNK = 0x1_0000;
/** The language region (layout 3's LANGUAGES): its first 32 bytes say which pack the radio holds. */
const LANGUAGES_AT = 0x21_0000;
const STOCK_RESTORE = 0x60;
const OP_START = 0;
const OP_FINISH = 4;
const NAK = 0x15;
const CAN = 0x18;

const enc = (s: string) => new TextEncoder().encode(s);
const latin1 = (b: Uint8Array) => {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return s;
};
const stamp = () => {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
};

async function inflateRaw(b: Uint8Array): Promise<Uint8Array> {
  try {
    const s = new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(s).arrayBuffer());
  } catch {
    return new Uint8Array(0);
  }
}

/** The reader's console over the USB pipe: text, or a sink while a dump has the bytes. */
/** The radio isn't on this page's WebHID: the development bridge (`?bridge`), or a Ferrite Touch panel this tab
 *  reached it through. The finds then never open the browser's chooser. */
/** The RM-08s this page sees on USB over WebHID; null when it can't tell (no WebHID). */
async function webHidCount(): Promise<number | null> {
  const hid = webHid();
  if (!hid) return null;
  return (await hid.getDevices()).filter((d) => FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId)).length;
}

function notOnWebHid(): boolean {
  return new URLSearchParams(location.search).has("bridge") || rm08touch.used;
}

class Console {
  text = "";
  sink: ((b: Uint8Array) => void) | null = null;
  private wake: (() => void) | null = null;
  readonly t: Transport;

  constructor(t: Transport) {
    this.t = t;
    t.onData = (b) => {
      if (this.sink) this.sink(b);
      else this.text = (this.text + latin1(b)).slice(-16384);
      this.wake?.();
    };
  }

  /** Until nothing has come for `gap` ms (at most 2 s), what came dropped. */
  async quiet(gap: number) {
    const end = performance.now() + 2000;
    let last = this.text.length;
    let since = performance.now();
    while (performance.now() < end && performance.now() - since < gap) {
      await sleep(50);
      if (this.text.length !== last) {
        last = this.text.length;
        since = performance.now();
      }
    }
    this.text = "";
  }

  idle(ms: number) {
    return new Promise<void>((ok) => {
      this.wake = ok;
      setTimeout(ok, ms);
    }).then(() => {
      this.wake = null;
    });
  }

  async waitFor(re: RegExp, ms: number): Promise<RegExpMatchArray | null> {
    const end = performance.now() + ms;
    for (;;) {
      const m = this.text.match(re);
      if (m) return m;
      if (performance.now() > end) return null;
      await this.idle(Math.min(200, end - performance.now()));
    }
  }

  write(s: string | Uint8Array) {
    return this.t.write(typeof s === "string" ? enc(s) : s);
  }

  /** A line and its answer up to the next prompt. */
  async command(line: string, ms = 5000): Promise<string> {
    // What an earlier line left (a prompt still on its way) let go by first, as tools/rm08.py's quiet(); then the
    // answer counts from this line's echo.
    await this.quiet(200);
    this.text = "";
    await this.write(`${line}\r`);
    const esc = line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = await this.waitFor(new RegExp(`${esc}[\\s\\S]*\\r?\\n> $`), ms);
    if (!m) throw new Error(`The reader didn't answer \`${line}\`.`);
    return this.text;
  }
}

/** The .fbin manifest of an RM-08 backup: the whole SPI flash (spi.bin) and the MCU's whole flash (mcu.bin). */
type Rm08Fbin = {
  format: "ferrite-backup";
  version: 1;
  radio: "rm08";
  radio_id: string;
  saved: string;
  console: string;
  chip: string;
  spi: { file: "spi.bin"; bytes: number; sha256: string; crc32: string };
  mcu: { file: "mcu.bin"; bytes: number; sha256: string };
  marker: null;
  icons: null;
};

export type Backup = { spi: Uint8Array; mcu: Uint8Array; uid: string; chip: string; name: string };

/** An RM-08 backup (.fbin) opened: both dumps, each against its manifest. */
export async function openRm08Backup(b: Uint8Array, name: string): Promise<Backup> {
  const z = await readZip(b).catch(() => {
    throw new Error("not a Ferrite backup (.fbin): the zip doesn't read");
  });
  const mf = z.get("manifest.json");
  const spi = z.get("spi.bin");
  const mcu = z.get("mcu.bin");
  if (!mf || !spi) throw new Error("not a Ferrite backup (.fbin): no manifest.json or spi.bin");
  const m = JSON.parse(new TextDecoder().decode(mf)) as Rm08Fbin;
  if (m.format !== "ferrite-backup") throw new Error("not a Ferrite backup (.fbin)");
  if (!mcu || m.radio !== "rm08") throw new Error("not an RM-08 whole-chip backup: it has no MCU dump (mcu.bin), which the way back needs for stock's icons");
  if (sha256Hex(spi) !== m.spi.sha256 || sha256Hex(mcu) !== m.mcu.sha256) throw new Error("its spi.bin or mcu.bin doesn't match its manifest (a damaged file)");
  return { spi, mcu, uid: m.radio_id, chip: m.chip, name };
}

async function rm08Fbin(b: Backup, crc32: string): Promise<Uint8Array> {
  const m: Rm08Fbin = {
    format: "ferrite-backup",
    version: 1,
    radio: "rm08",
    radio_id: b.uid,
    saved: new Date().toISOString(),
    console: CONSOLE_VERSION,
    chip: b.chip,
    spi: { file: "spi.bin", bytes: b.spi.length, sha256: sha256Hex(b.spi), crc32 },
    mcu: { file: "mcu.bin", bytes: b.mcu.length, sha256: sha256Hex(b.mcu) },
    marker: null,
    icons: null,
  };
  const entries = [
    { name: "manifest.json", data: enc(JSON.stringify(m, null, 1) + "\n") },
    { name: "spi.bin", data: b.spi },
    { name: "mcu.bin", data: b.mcu },
  ];
  return new Uint8Array(await (await createZip(entries)).arrayBuffer());
}

export type Job = "" | "backup" | "install" | "update" | "restore";

/** The running Ferrite isn't the update file's version: its parts would be another build's (UPD-22). */
class OtherBuild extends Error {
  readonly have: string;
  readonly want: string;
  constructor(have: string, want: string) {
    super(`The radio runs Ferrite ${have}, the update file is ${want}: the parts would be another build's, which Ferrite doesn't read. Update its firmware first.`);
    this.have = have;
    this.want = want;
  }
}

// Kept across a restart of Console (localStorage): "Ferrite is in, its parts are next" must survive closing Console,
// the only way out of a wait that never ended (an RM-08 tester on Windows, Dec 20, 2026).
function readFlag(k: string): boolean {
  try {
    return localStorage.getItem(k) === "1";
  } catch {
    return false;
  }
}

function writeFlag(k: string, on: boolean) {
  try {
    if (on) localStorage.setItem(k, "1");
    else localStorage.removeItem(k);
  } catch {
    /* private mode */
  }
}

/** Back to stock's progress, kept across a restart of Console (localStorage) as install's "Ferrite is in":
 *  "written" (the backup written back and read back: Radtel's firmware is next, through the bootloader) or "stock-in"
 *  (Radtel's firmware went in: the radio is switched on to finish). `sha` is the backup's SPI SHA-256: the backup
 *  whose data went back (stock's menu icons come from the same file). */
export type RestoreAt = { at: "written" | "stock-in"; sha: string; name: string; uid: string };
const RESTORE_KEY = "rm08-restore-at";

function readRestoreAt(): RestoreAt | null {
  try {
    const v = JSON.parse(localStorage.getItem(RESTORE_KEY) ?? "null");
    return v && (v.at === "written" || v.at === "stock-in") && typeof v.sha === "string" ? v : null;
  } catch {
    return null;
  }
}

function writeRestoreAt(v: RestoreAt | null) {
  try {
    if (v) localStorage.setItem(RESTORE_KEY, JSON.stringify(v));
    else localStorage.removeItem(RESTORE_KEY);
  } catch {
    /* private mode */
  }
}

function readJob(): Job {
  try {
    const j = sessionStorage.getItem("rm08-job") ?? "";
    return j === "backup" || j === "install" || j === "update" || j === "restore" ? j : "";
  } catch {
    return "";
  }
}

function writeJob(j: Job) {
  try {
    if (j) sessionStorage.setItem("rm08-job", j);
    else sessionStorage.removeItem("rm08-job");
  } catch {
    /* private mode */
  }
}

function readChosen(): boolean {
  try {
    return sessionStorage.getItem("rm08-chosen") === "1";
  } catch {
    return false;
  }
}

/** The radio the Install, Update and Back to stock pages are for while none is connected. */
export function chooseRm08(on: boolean) {
  rm08install.chosen = on;
  try {
    if (on) sessionStorage.setItem("rm08-chosen", "1");
    else sessionStorage.removeItem("rm08-chosen");
  } catch {
    /* private mode: for this page load */
  }
}

class Rm08Install {
  private loaded = false;
  /** The owner said the radio is an RM-08 (nothing connected tells Console: off, or waiting in its bootloader). */
  chosen = $state(readChosen());
  // ---- the files ----
  reader = $state<Picked | null>(null);
  restorer = $state<Picked | null>(null);
  fileNotes = $state<string[]>([]);
  /** The update file (the bundled release, or one picked) and the RM-08's plan from it. */
  ffwPicked = $state<Picked | null>(null);
  ffwSource = $state<"bundled" | "file" | "">("");
  ffwSummary = $state<FfwSummary | null>(null);
  ffwError = $state("");
  private ffw: FfwFile | null = null;
  /** UPD-35: the language pack to write ("": English alone, built in), and why it is the default. */
  language = $state("");
  languageWhy = $state("");
  /** Radtel's stock .binX (the owner's: Console ships none) and the stock image with icons made from it. */
  stock = $state<Picked | null>(null);
  stockBinx = $state<Uint8Array | null>(null);
  stockNotes = $state<string[]>([]);
  stockError = $state("");
  // ---- the backup ----
  backup = $state<Backup | null>(null);
  check = $state<BackupCheck | null>(null);
  /** Taken now (and to be saved), or opened from a file (Back to stock). */
  backupFrom = $state<"" | "taken" | "file">("");
  backupFile: Uint8Array | null = null;
  saved = $state(false);
  savedAs = $state("");
  downloaded = $state(false);
  // ---- a job ----
  running = $state<Job>("");
  step = $state<Record<Exclude<Job, "">, "idle" | "done" | "failed">>({ backup: "idle", install: "idle", update: "idle", restore: "idle" });
  message = $state("");
  done = $state(0);
  total = $state(0);
  /** What the owner must do now (switch the radio on): shown until the radio answers. */
  prompt = $state("");
  /** Waiting for the radio to come back (the wizard offers Cancel meanwhile). */
  waiting = $state(false);
  /** Back to stock writing the backup back (the wizard offers Cancel meanwhile: it stops between ranges). */
  writing = $state(false);
  /** Cancel pressed: the wait ends at its next pass, the writing at its next range. */
  private stopAsked = false;
  /** Back to stock's progress across a restart of Console (RestoreAt). */
  restoreAt = $state<RestoreAt | null>(readRestoreAt());
  /** public/firmware/manifest.json has been read (its reader and restorer, when bundled, are in). */
  filesLoaded = $state(false);
  /** This copy of Console bundles the RM-08's restorer (no picker for it then). */
  restorerBundled = $state(false);
  error = $state("");
  errorAt = $state<Job>("");
  lines = $state<string[]>([]);
  /** The owner ticks: Ferrite's old data on the chip (an earlier install) erased first. */
  eraseOk = $state(false);
  /** Back to stock: Console doesn't know which radio the backup is from: the owner types this radio's ID. */
  confirmUid = $state("");
  /** Install: Ferrite's image went in, its parts not yet (Install again goes on from there). */
  ferriteIn = $state(readFlag("rm08-ferrite-in"));
  typedUid = $state("");
  /** The reader or the restorer, running on the radio after a step (the next one takes the radio from it). */
  private t = $state.raw<HidTransport | null>(null);
  private tIs = $state<"" | "reader" | "restorer">("");
  /** Opens the radio's USB device again (no chooser). */
  private again: (() => Promise<ReportPort>) | null = null;
  /** The job a reload cut (kept in sessionStorage while one runs): the wizard says to start that step again. */
  cut = $state<Job>(readJob());
  /** Called when a job ends (the wizard moves on to the next step). */
  onJobEnd: ((job: Exclude<Job, "">, ok: boolean) => void) | null = null;

  /** A finished job's result let go (the wizard closed at Done): its step starts afresh next time. */
  forget(job: Exclude<Job, "">) {
    if (this.running) return;
    this.step[job] = "idle";
    if (this.errorAt === job) this.error = this.errorAt = "";
    if (job === "update" || job === "restore") this.lines = [];
  }

  /** The image of ours Console keeps running on the radio for the next step ("" none). */
  get holding(): "" | "reader" | "restorer" | "ferrite" {
    return this.t ? this.tIs || "ferrite" : "";
  }

  /** A job or its results are here: the RM-08's pages stay shown while the radio is off or between images (no
   *  radio is connected then). */
  get holds(): boolean {
    return this.running !== "" || this.backupFrom !== "" || Object.values(this.step).some((s) => s !== "idle");
  }

  get pct() {
    return this.total ? Math.floor((this.done * 100) / this.total) : 0;
  }

  /** The bundled release and the RM-08's reader and restorer (public/firmware/manifest.json). */
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    await loadCore();
    let m: Manifest;
    try {
      const r = await appFetch("firmware/manifest.json", { cache: "no-cache" });
      if (!r.ok) throw new Error(String(r.status));
      m = await r.json();
    } catch {
      this.filesLoaded = true;
      return;
    }
    const get = async (r: Release | undefined) => {
      if (!r) return null;
      try {
        const res = await appFetch(`firmware/${r.file}`, { cache: "no-cache" });
        const b = new Uint8Array(await res.arrayBuffer());
        return sha256Hex(b) === r.sha256 ? { name: r.file, bytes: b } : null; // UPD-15
      } catch {
        return null;
      }
    };
    const [f, rd, rs] = await Promise.all([m.ferrite?.file.endsWith(".ffw") ? get(m.ferrite) : null, get(m.rm08_reader), get(m.rm08_restorer)]);
    if (f && !this.ffwPicked) this.setFfw(f, "bundled");
    if (rd && !this.reader) this.reader = rd;
    if (rs && !this.restorer) this.restorer = rs;
    this.restorerBundled = !!rs;
    this.filesLoaded = true;
  }

  /** A file the owner picked: the update file, the reader or restorer (.binX, told apart by what they hold), Radtel's
   *  stock .binX (or the zip it came in), or a backup (.fbin). */
  async pick(kind: "ffw" | "image" | "stock" | "backup", files: File[]) {
    await loadCore();
    for (const f of files) {
      const p = { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
      if (kind === "ffw") this.setFfw(p, "file");
      else if (kind === "stock") await this.setStock(p);
      else if (kind === "backup") await this.setBackupFile(p);
      else {
        const k = rm08ImageKind(p.bytes);
        if (k === "reader") this.reader = p;
        else if (k === "restorer") this.restorer = p;
        this.fileNotes = [k === "reader" || k === "restorer" ? `${p.name}: the RM-08's ${k}.` : `${p.name}: not the RM-08's reader or restorer.`];
      }
    }
  }

  /** UPD-34: the update file checked whole, and the RM-08's entry from it (the chip's size once the backup knows it). */
  setFfw(p: Picked, source: "bundled" | "file") {
    this.ffwPicked = p;
    this.ffwSource = source;
    this.replan();
  }

  private replan() {
    const p = this.ffwPicked;
    this.ffw?.free();
    this.ffw = null;
    this.ffwSummary = null;
    this.ffwError = "";
    if (!p) return;
    try {
      this.ffw = new FfwFile(p.bytes, devOpts.allowUnsigned, RM08, this.language || undefined, this.backup ? this.backup.spi.length : undefined);
      this.ffwSummary = JSON.parse(this.ffw.summary()) as FfwSummary;
    } catch (e) {
      this.ffwError = `Console won't install ${p.name}: ${(e as Error).message}`;
      // the chosen language isn't in this file: English, and say so
      if (this.language && /no language pack/.test(this.ffwError)) {
        this.language = "";
        this.languageWhy = "English (built in)";
        this.replan();
      }
    }
  }

  /** UPD-35: the language pack to write ("" English alone). */
  chooseLanguage(code: string) {
    this.language = code;
    this.languageWhy = code ? "" : "English (built in)";
    this.replan();
  }

  /** UPD-35: the default: the pack the radio holds when it is one of this file's (Ferrite running), else English. */
  async languageFromRadio() {
    const link = radio.connectedLink;
    if (!link || !this.ffw) return;
    try {
      const h = await link.dataRead(LANGUAGES_AT, 32);
      const code = this.ffw.language_of(h);
      if (code) {
        this.language = code;
        this.languageWhy = "the language pack the radio has now";
        this.replan();
      } else this.languageWhy = "English (built in): the radio has no other language pack from this file";
    } catch {
      /* an older Ferrite, or no answer: English */
    }
  }

  async setStock(p: Picked) {
    this.stock = p;
    this.stockError = "";
    this.stockBinx = null;
    this.stockNotes = [];
    let bytes = p.bytes;
    if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const z = await readZip(bytes).catch(() => null);
      const name = z ? [...z.keys()].find((n) => /\.binx$/i.test(n)) : undefined;
      if (!z || !name) {
        this.stockError = `${p.name}: no .binX in it.`;
        return;
      }
      bytes = z.get(name)!;
    }
    this.stock = { name: p.name, bytes };
    this.makeStock();
  }

  /** BACKUP-16.2: stock's app with its icons from the backup's MCU dump (`rm08.py stock-image`). */
  private makeStock() {
    this.stockBinx = null;
    this.stockNotes = [];
    if (!this.stock || !this.backup) return;
    try {
      this.stockBinx = rm08StockBinx(this.stock.bytes, this.backup.mcu);
      this.stockNotes = rm08StockNotes(this.stock.bytes, this.backup.mcu);
      this.stockError = "";
    } catch (e) {
      this.stockError = `${this.stock.name}: ${(e as Error).message}`;
    }
  }

  async setBackupFile(p: Picked) {
    try {
      this.backup = await openRm08Backup(p.bytes, p.name);
      this.check = backupCheck(this.backup.spi);
      this.backupFrom = "file";
      this.error = "";
      this.makeStock();
    } catch (e) {
      this.backup = null;
      this.check = null;
      this.error = `${p.name}: ${(e as Error).message}`;
      this.errorAt = "restore";
    }
  }

  /** BACKUP-1.4: the chip holds Ferrite's storage (an earlier install): not a backup of stock, and Ferrite's old data
   *  is erased before this install (BACKUP-2.2). */
  get leftover(): boolean {
    return !!this.check?.problems.some((p) => p.includes("radio running Ferrite"));
  }

  /** Back to stock's files are in hand (the wizard's first page done). */
  get restoreReady(): boolean {
    if (this.restoreAt?.at === "stock-in") return true;
    return !!this.backup && !this.leftover && !this.backupProblems.length && !!this.stockBinx && (!!this.restorer || this.restoreAt?.at === "written");
  }

  /** Back to stock from the top: its kept progress let go (the next start writes the backup back again). */
  restoreOver() {
    if (this.running) return;
    this.setRestoreAt(null);
    this.step.restore = "idle";
    if (this.errorAt === "restore") this.error = this.errorAt = "";
  }

  private setRestoreAt(v: RestoreAt | null) {
    this.restoreAt = v;
    writeRestoreAt(v);
  }

  /** The backup's SPI SHA-256 (4 MB: worked out once per backup, not on every look). */
  private shas = new WeakMap<Uint8Array, string>();
  private spiSha(b: Backup): string {
    let h = this.shas.get(b.spi);
    if (!h) this.shas.set(b.spi, (h = sha256Hex(b.spi)));
    return h;
  }

  /** The backup's problems that stop an install (the chip's own Ferrite data doesn't: it is erased first). */
  get backupProblems(): string[] {
    return (this.check?.problems ?? []).filter((p) => !p.includes("radio running Ferrite"));
  }

  get installBlock(): string {
    if (this.ferriteIn) return "";
    if (!this.backup || this.backupFrom === "") return "Take the whole-chip backup first, or choose one you already have (.fbin).";
    if (this.backupProblems.length) return this.backupProblems.join(" ");
    if (this.backupFrom === "taken" && !this.saved) return "Save the backup first.";
    if (!this.ffwSummary || !this.ffw) return this.ffwError || "No update file: choose Ferrite's .ffw.";
    if (this.leftover && !this.restorer) return "This radio's chip holds an earlier Ferrite install's data, which must be erased first, and there is no RM-08 restorer image.";
    if (this.leftover && !this.eraseOk) return "Tick the box to erase the earlier install's data first.";
    return "";
  }

  get restoreBlock(): string {
    const at = this.restoreAt;
    // Radtel's firmware is in already: only the power key is left
    if (at?.at === "stock-in") return "";
    if (!this.backup) return "Choose the radio's whole-chip backup (.fbin).";
    if (at?.at === "written" && this.spiSha(this.backup) !== at.sha)
      return `Console wrote back ${at.name}: choose that backup again (stock's menu icons come from it), or Start over.`;
    if (this.leftover) return "This backup holds Ferrite's data, not stock's: it can't bring stock back. Use the backup taken before Ferrite was first installed.";
    if (this.backupProblems.length) return this.backupProblems.join(" ");
    if (!this.stock) return "Choose Radtel's stock firmware for the RM-08 (its .binX, or the zip it came in).";
    if (!this.stockBinx) return this.stockError || "The stock image isn't made yet.";
    if (at?.at === "written") return ""; // written back already: no restorer, no ID to type
    if (!this.restorer) return "This copy of Console has no RM-08 restorer image: choose one under Advanced (ferrite-rm08-restorer.binX).";
    if (this.confirmUid && this.typedUid.replace(/\s/g, "").toUpperCase() !== this.confirmUid.replace(/\s/g, "").toUpperCase()) return "Type this radio's ID to go on.";
    return "";
  }

  // ---- the radio ----

  /** The radio's report port for a bootloader job: from the image Console left running (the reader, the
   *  restorer), the connected Ferrite, or the RM-08 found without Ferrite's link (stock, its bootloader). */
  private async take(): Promise<ReportPort> {
    if (!this.t && !rm08Firmware()) await this.findOnUsb();
    if (this.t) {
      const p = this.t.reports();
      this.t = null;
      this.tIs = "";
      this.again = p.reopen ? () => p.reopen!() : this.again;
      return p;
    }
    const fw = rm08Firmware();
    // Stock's 'U' switches the RM-08 off (its next start is stock again): the bootloader is the owner's, EXIT + BAND
    // held at power-on.
    if (fw === "stock" && radio.usbFound) return this.bootloaderByKeys(radio.usbFound.open);
    const p = fw === "ferrite" ? radio.takeUsbForUpdate() : fw && radio.usbFound ? await radio.usbFound.open() : null;
    if (!p) throw new Error("Connect the RM-08 with USB first (Connect with USB, on this step).");
    radio.error = ""; // "runs its stock firmware": known, and this job is what to do about it
    if (fw !== "ferrite") radio.usbFound = null;
    this.again = p.reopen ? () => p.reopen!() : null;
    return p;
  }

  /** The RM-08 on stock: the owner switches it off, then on with EXIT and BAND held; Console waits for a device that
   *  doesn't answer the handshake (the bootloader) and hands its port over. */
  private async bootloaderByKeys(open: () => Promise<ReportPort>): Promise<ReportPort> {
    radio.usbFound = null;
    radio.error = "";
    this.prompt =
      "The radio runs its stock firmware, which can't hand over to the bootloader by itself. Switch the radio off. Then hold EXIT and BAND on the front panel, switch it on, and keep holding both until Console says it found the bootloader.";
    this.message = "Waiting for the bootloader (EXIT + BAND at power-on)…";
    const end = performance.now() + POWER_MS;
    let next = open; // the device as its last opening found it (it comes back as a new device after each start)
    try {
      while (performance.now() < end) {
        let p: ReportPort;
        try {
          p = await next();
        } catch {
          await sleep(500); // off, or not back on USB yet
          continue;
        }
        let t: HidTransport | null = null;
        try {
          t = await HidTransport.open(p);
        } catch (e) {
          if (!(e instanceof UsbOpenError)) {
            await sleep(500); // the device went while Console asked (the owner switched it off)
            continue;
          }
          if (e.reopen) next = e.reopen;
          if (e.firmware === "silent") {
            this.prompt = "";
            this.lines.push("The bootloader is waiting (EXIT + BAND at power-on): you can let go of the keys.");
            const port = await next();
            this.again = port.reopen ? () => port.reopen!() : next;
            return port;
          }
          await sleep(1500); // still on stock: the owner hasn't switched it off yet
          continue;
        }
        await t.close().catch(() => {});
        throw new Error("Ferrite answered on USB, not the bootloader: start again from the Firmware page.");
      }
      throw new Error(`The bootloader didn't come in ${POWER_MS / 60_000} minutes. Switch the radio off, hold EXIT and BAND, switch it on, then start again.`);
    } finally {
      this.prompt = "";
    }
  }

  /** Nothing connected yet: the RM-08 found on the USB device the page was granted (or through the chooser) and
   *  told apart as the Firmware page's ways know it: stock or the bootloader (radio.usbFound), or an image of ours
   *  (Ferrite, the reader: kept for the job, which sends it 'U'). */
  private async findOnUsb() {
    const hid = webHid();
    if (!hid || notOnWebHid()) return;
    radio.stopRetry();
    let port: ReportPort;
    try {
      const mine = (await hid.getDevices()).filter((d) => FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId));
      port = mine.length === 1 ? await WebHidPort.from(hid, mine[0]) : await WebHidPort.request(hid);
    } catch {
      return;
    }
    try {
      this.t = await this.hello(port); // ours answered: take() hands its port over for 'U'
      this.tIs = "";
      this.again = port.reopen ? () => port.reopen!() : this.again;
    } catch (e) {
      if (e instanceof UsbOpenError && (e.firmware === "stock" || e.firmware === "silent") && e.reopen)
        radio.usbFound = { firmware: e.firmware, label: e.label || "USB (RM-08)", open: e.reopen };
    }
  }

  /** BACKUP-16.1: an image of ours already running (the reader or the restorer, left by an earlier try or a page
   *  reload), found on the USB device the page was granted (or through the chooser) and kept for this job. False
   *  when the radio is something else (Ferrite, stock, its bootloader): the job puts the image in as usual. */
  private async findRunning(want: "reader" | "restorer"): Promise<boolean> {
    // known already (Ferrite, stock, the bootloader), or the development bridge (no WebHID device of its own)
    if (this.t || rm08Firmware() || notOnWebHid()) return false;
    const hid = webHid();
    if (!hid) return false;
    radio.stopRetry();
    let port: ReportPort;
    try {
      const mine = (await hid.getDevices()).filter((d) => FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId));
      port = mine.length === 1 ? await WebHidPort.from(hid, mine[0]) : await WebHidPort.request(hid);
    } catch {
      return false;
    }
    let t: HidTransport;
    try {
      t = await this.hello(port);
    } catch (e) {
      // stock or the bootloader: the Firmware page's ways (take) know it from here
      if (e instanceof UsbOpenError && (e.firmware === "stock" || e.firmware === "silent") && e.reopen)
        radio.usbFound = { firmware: e.firmware, label: e.label || "USB (RM-08)", open: e.reopen };
      return false;
    }
    let found = false;
    try {
      if (want === "reader") {
        const c = new Console(t);
        // Enter until the reader's prompt answers (as readerPrompt, for 3 s: Ferrite has no such prompt)
        let prompt = false;
        const until = performance.now() + 3000;
        while (!prompt && performance.now() < until) {
          c.text = "";
          await c.write("\r");
          await sleep(300);
          prompt = PROMPT_RE.test(c.text) || c.text.trimEnd().endsWith(">");
        }
        found = prompt ? (await c.command("help")).includes("fdump <addr> <len>") : false;
        debugLog(`rm08 findRunning reader: prompt ${prompt}, found ${found}`);
      } else {
        const link = new Link(t);
        await link.open();
        try {
          found = (await link.ask(STOCK_RESTORE, new Uint8Array([OP_START]), 1500)).status === 0;
        } catch {
          found = false;
        } finally {
          link.close();
        }
      }
    } catch (e) {
      debugLog(`rm08 findRunning ${want}: ${(e as Error).message}`);
      found = false;
    }
    if (!found) {
      await t.close().catch(() => {});
      return false;
    }
    this.t = t;
    this.tIs = want;
    this.again = port.reopen ? () => port.reopen!() : this.again;
    this.lines.push(`The ${want} is running on the radio already: Console goes on from it.`);
    return true;
  }

  /** A .binX through the bootloader: 'U' first when the radio answers, else straight to the bootloader. The port is
   *  closed after; the bootloader's FINISH switches the radio off. */
  private async flash(port: ReportPort, file: Uint8Array, what: string) {
    this.message = `Sending ${what} to the radio's bootloader…`;
    this.done = 0;
    this.total = 0;
    await updateRm08(port, file, {
      log: (s) => this.lines.push(s),
      progress: (d, t) => {
        this.done = d;
        this.total = t;
        this.message = `Sending ${what}: ${this.pct}%`;
      },
    });
    this.lines.push(`${what}: every packet taken.`);
    await this.gone();
  }

  private setFerriteIn(on: boolean) {
    this.ferriteIn = on;
    writeFlag("rm08-ferrite-in", on);
  }

  /** The device again (it went with the restart), up to `ms`. */
  private async reopen(ms: number): Promise<ReportPort> {
    // a page reload between steps with the radio on a Ferrite Touch panel: that panel again
    if (!this.again) this.again = rm08touch.again();
    // the desktop app (hidapi), in a new session: the one RM-08 on USB
    if (!this.again && isTauri()) this.again = () => NativeHidPort.only();
    if (!this.again) {
      const hid = webHid();
      if (!hid) throw new Error("This connection can't find the radio again by itself: connect it again with USB.");
      // a page reload between steps: the RM-08 the page was granted, whenever it is on USB
      this.again = async () => {
        const all = (await hid.getDevices()).filter((d) => FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId));
        if (all.length !== 1) throw new Error(all.length ? "More than one RM-08 is connected." : "The RM-08 isn't on USB yet.");
        return WebHidPort.from(hid, all[0]);
      };
    }
    const end = performance.now() + ms;
    let last: unknown = new Error("The radio didn't come back on USB.");
    while (performance.now() < end) {
      if (this.stopAsked) throw new Error(STOPPED);
      try {
        // an opening of a device that went meanwhile (stock's start shows the device, drops it a second later and
        // shows it again) may never settle: each try has 5 s; one that finishes after that is closed, never kept
        // (the shell's connection number keeps it off the next one's device)
        const again = this.again;
        let late = false;
        const p = await within(
          again().then((p) => {
            if (late) {
              debugLog("rm08 reopen: an open given up on finished late: closed");
              void p.close().catch(() => {});
            }
            return p;
          }),
          5000,
          "The RM-08's USB device didn't open.",
        ).catch((e) => {
          late = true;
          throw e;
        });
        // the next find starts from this device: the one just gone is never taken again
        if (p.reopen) this.again = () => p.reopen!();
        return p;
      } catch (e) {
        if (String(e) !== String(last)) debugLog(`rm08 reopen: ${(e as Error).message}`);
        last = e;
        await sleep(500);
      }
    }
    throw last;
  }

  /** One wait for the radio (install's and Back to stock's): pass after pass, the device found again (`reopen`) and
   *  handed to `pass`, which returns what the wait is for, throws to look again (its reason in the debug file, once
   *  each until it changes), or throws a WaitEnds to end the wait with that error. Never longer than `ms`; Cancel
   *  (cancelWait) ends it at its next pass. `tick`, before each pass, may end it with a value (the owner said so) or
   *  give the port to try (one the owner picked). */
  private async waitLoop<T>(
    what: string,
    ms: number,
    pass: (p: ReportPort) => Promise<T>,
    opts: { timeout?: string; tick?: () => { value: T } | { port: ReportPort } | null } = {},
  ): Promise<T> {
    this.message = `Waiting for ${what}…`;
    this.waiting = true;
    const end = performance.now() + ms;
    // every pass's reason in the debug file (once each until it changes): a wait that doesn't end says why
    let said = "";
    const why = (s: string) => {
      if (s !== said) debugLog(`rm08 wait for ${what}: ${s}`);
      said = s;
    };
    try {
      while (performance.now() < end) {
        if (this.stopAsked) throw new Error(STOPPED);
        const got = opts.tick?.() ?? null;
        if (got && "value" in got) {
          why("ended by the owner");
          return got.value;
        }
        let p: ReportPort;
        if (got) {
          p = got.port;
          if (p.reopen) this.again = () => p.reopen!();
        } else {
          try {
            // a few seconds a look, so Cancel and the owner's buttons are taken between looks
            p = await this.reopen(Math.max(1000, Math.min(5000, end - performance.now())));
          } catch (e) {
            if (this.stopAsked || performance.now() >= end) throw e;
            why(`not found: ${(e as Error).message}`);
            await sleep(500);
            continue;
          }
        }
        try {
          const v = await pass(p);
          why("answered");
          return v;
        } catch (e) {
          if (e instanceof WaitEnds) {
            why(`ended: ${e.message}`);
            throw e.inner;
          }
          // The device that went with the restart (the browser hasn't dropped it yet: "Failed to write the
          // report"), off, or not up yet: try again.
          why(`opened, then: ${(e as Error).message}`);
          await within(p.close(), 3000, "close").catch(() => {});
          await sleep(500);
        }
      }
      throw new Error(opts.timeout ?? `The radio didn't start ${what} in ${Math.round(ms / 60_000)} minutes. Switch it on, then start again.`);
    } finally {
      this.waiting = false;
    }
  }

  /** The handshake on a found device, at most 8 s (a device on its way off USB may never answer). */
  private hello(p: ReportPort): Promise<HidTransport> {
    return within(HidTransport.open(p), 8000, "no answer to the handshake in 8 s");
  }

  /** After a FINISH (or the stamp): the owner switches the radio on; Console waits until `what` answers the
   *  handshake as Ferrite does (the reader, the restorer, Ferrite) and opens its pipe. */
  private async powerOn(what: string, restart = false): Promise<HidTransport> {
    // After a bootloader FINISH the radio is off until its power key. After Ferrite's own restart (the stamp) newer
    // Ferrite keeps the power on: the prompt comes only when the radio hasn't answered for a few seconds, and says
    // both ways.
    const ask = () =>
      (this.prompt = restart
        ? "The radio restarts; if it switched off, press and hold its power key until the boot screen shows."
        : `The radio switched itself off (its restart drops the power). Press and hold its power key until the boot screen shows: it starts ${what}.`);
    const later = restart ? setTimeout(ask, 6000) : null;
    if (!restart) ask();
    try {
      return await this.waitLoop(what, POWER_MS, async (p) => {
        try {
          return await this.hello(p);
        } catch (e) {
          // only stock answering ends the wait
          if (e instanceof UsbOpenError && e.firmware === "stock") throw new WaitEnds(new Error(`The radio started its stock firmware, not ${what}.`));
          throw e;
        }
      });
    } finally {
      if (later) clearTimeout(later);
      this.prompt = "";
    }
  }

  /** Cancel on a wait for the radio, or on Back to stock's writing: the job stops at the wait's next pass (within a
   *  few seconds) or the next range, so its step can be started again (Finish the install, Finish Back to stock)
   *  without closing Console. */
  cancelWait() {
    if (this.waiting || this.writing) this.stopAsked = true;
  }

  /** Back to stock after the restorer's FINISH, which jumps into the bootloader with no reset: the device the
   *  restorer had leaves USB first (up to GONE_MS), then Console waits for a device that answers as the bootloader
   *  does (the app's handshake ACKed, stock's version refused) and opens it afresh for the flasher. Never the
   *  outgoing device: one that answers nothing is looked at again, and one that answers as ours is asked whether it
   *  is the restorer (a moment before it went, or started again by the power key: a missed window starts the
   *  restorer again, BACKUP-13), which is told to hand over again. Ferrite answering ends the wait; stock answering
   *  means Radtel's firmware is in already, and goes through EXIT + BAND for the flasher (bootloaderByKeys). */
  private async bootloaderBack(afterFinish: boolean): Promise<ReportPort> {
    if (afterFinish) await this.gone();
    const later = setTimeout(
      () =>
        (this.prompt =
          "The radio should be waiting in its bootloader by now. If its screen is dark or it doesn't change, press and hold its power key until the boot screen shows: the restorer starts again and Console hands it over again."),
      BOOT_BACK_MS,
    );
    const found: { stock: (() => Promise<ReportPort>) | null } = { stock: null };
    // a device that answers nothing on two passes running (the bench's bootloader answers; one that doesn't is
    // still taken then: the flasher's own handshake tells, and fails within seconds if it isn't)
    let mute = 0;
    try {
      return await this.waitLoop(
        "the bootloader",
        POWER_MS,
        async (p) => {
          let t: HidTransport;
          try {
            t = await this.hello(p);
          } catch (e) {
            mute = e instanceof UsbOpenError && e.firmware === "silent" && !e.bootloader ? mute + 1 : 0;
            if (e instanceof UsbOpenError && e.firmware === "silent" && (e.bootloader || mute >= 2) && e.reopen) {
              if (!e.bootloader) debugLog("rm08 wait for the bootloader: no answer twice running: taken as the bootloader");
              // the bootloader: opened again, its own port for the flasher
              const open = e.reopen;
              const port = await within(open(), 5000, "the bootloader's USB device didn't open again");
              this.again = port.reopen ? () => port.reopen!() : open;
              return port;
            }
            if (e instanceof UsbOpenError && e.firmware === "stock" && e.reopen) {
              found.stock = e.reopen;
              throw new WaitEnds(new Error("stock"));
            }
            throw e;
          }
          mute = 0;
          const link = new Link(t);
          let status: number | null = null;
          try {
            await link.open();
            status = (await link.ask(STOCK_RESTORE, new Uint8Array([OP_START]), 1500)).status;
            if (status === 0) {
              this.lines.push("The restorer still answered: Console asked it again to hand over to the bootloader.");
              await link.ask(STOCK_RESTORE, new Uint8Array([OP_FINISH]), 3000).catch(() => {});
            }
          } catch {
            /* no answer: the outgoing device */
          } finally {
            link.close();
            await within(t.close(), 3000, "close").catch(() => {});
          }
          if (status !== null && status !== 0) {
            this.setRestoreAt(null); // Ferrite ran on the chip: the backup goes back again
            throw new WaitEnds(new Error("Ferrite answered on USB, not the bootloader: start the step again (Back to stock writes your backup back again)."));
          }
          if (status === 0) await this.gone();
          throw new Error(status === 0 ? "the restorer answered: told to hand over again" : "answered as ours, then nothing (the device on its way off USB)");
        },
        { timeout: `The bootloader didn't come in ${POWER_MS / 60_000} minutes. Switch the radio off and on, then start Back to stock again.` },
      );
    } catch (e) {
      if (!found.stock) throw e;
    } finally {
      clearTimeout(later);
      this.prompt = "";
    }
    // Radtel's firmware runs (it went in before a restart of Console that lost the step): its bootloader by EXIT +
    // BAND for the flasher
    this.lines.push("The radio runs its stock firmware: Radtel's firmware goes in again with stock's menu icons.");
    return this.bootloaderByKeys(found.stock);
  }

  /** After a FINISH: the device the bootloader had is gone off USB (the radio restarts), up to GONE_MS, so the
   *  first look for the radio doesn't open the outgoing device a moment before it drops (Windows, Dec 20, 2026: each
   *  wait that began that way never ended). Unknown (a Touch panel, no list): no wait. */
  /** Until the port says its device went (Ferrite's restart after the stamp), or `ms` pass. */
  private restarted(port: ReportPort, ms: number): Promise<void> {
    const t0 = performance.now();
    return new Promise<void>((ok) => {
      const timer = setTimeout(() => {
        debugLog(`rm08 restart: the device still there after ${ms} ms`);
        ok();
      }, ms);
      port.onClose = () => {
        clearTimeout(timer);
        debugLog(`rm08 restart: the device went after ${Math.round(performance.now() - t0)} ms`);
        ok();
      };
    });
  }

  private async gone() {
    const count = isTauri() ? nativeRm08s : webHidCount;
    if (rm08touch.used) return;
    const t0 = performance.now();
    while (performance.now() - t0 < GONE_MS) {
      const n = await count().catch(() => null);
      if (n === null) return;
      if (n === 0) {
        debugLog(`rm08 gone: off USB after ${Math.round(performance.now() - t0)} ms`);
        return;
      }
      await sleep(100);
    }
    debugLog(`rm08 gone: still on USB after ${GONE_MS} ms`);
  }

  /** The wizard's Connect with USB: the page's grant (the chooser when none), then what runs on the radio, told
   *  apart by the job's own ways: the reader left running (a reload mid-backup), else Ferrite, stock or the
   *  bootloader. Never the top bar's connection, whose handshake would cross the job's on the one device (the bench,
   *  Dec 15, 2026: the reader's help garbled, then a closed device kept for every Try again). */
  async detect() {
    if (this.running || this.finding) return;
    rm08touch.forget(); // this computer's USB now, not a panel
    const hid = webHid();
    if (!hid) return radio.connect("usb");
    this.finding = (async () => {
      try {
        const mine = (await hid.getDevices()).filter((d) => FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId));
        if (!mine.length && !(await hid.requestDevice({ filters: FILTERS })).length) return;
        if (!(await this.findRunning("reader"))) await this.findOnUsb();
      } catch (e) {
        debugLog(`rm08 detect: ${(e as Error).message}`);
      }
    })();
    try {
      await this.finding;
    } finally {
      this.finding = null;
    }
  }
  finding = $state<Promise<void> | null>(null);

  private async run(job: Exclude<Job, "">, f: () => Promise<void>) {
    if (this.running) return;
    if (this.finding) await this.finding.catch(() => {});
    this.running = job;
    this.cut = "";
    writeJob(job);
    this.step[job] = "idle";
    this.error = "";
    this.errorAt = "";
    this.lines = [];
    this.done = this.total = 0;
    this.stopAsked = false;
    try {
      await f();
      this.step[job] = "done";
    } catch (e) {
      this.step[job] = "failed";
      this.error = (e as Error)?.message ?? String(e);
      this.errorAt = job;
      debugLog(`rm08 ${job}: ${this.error}`);
      // A session Console took for the job (Ferrite's) is let go: the radio is found again by the Firmware page's
      // ways (it may wait in its bootloader); an image of ours still running stays for the next try.
      if (!this.t) await this.release(false).catch(() => {});
      // An image Console held stays on the radio, but its device may be gone or closed (a reload, a crossed
      // handshake): the next try finds it again (findRunning) instead of writing to a dead port. Cancelled, its
      // port is as good as before: the next try goes on from it.
      else if (this.tIs && !this.stopAsked) {
        await this.t.close().catch(() => {});
        this.t = null;
        this.tIs = "";
      }
    } finally {
      this.running = "";
      this.message = "";
      this.prompt = "";
      this.writing = false;
      writeJob("");
      this.onJobEnd?.(job, this.step[job] === "done");
    }
  }

  // ---- 1. the whole-chip backup (BACKUP-16.1) ----

  backUp() {
    return this.run("backup", async () => {
      if (!this.reader) throw new Error("No RM-08 reader image: choose one (ferrite-rm08-reader.binX).");
      this.backup = null;
      this.check = null;
      this.backupFrom = "";
      this.saved = this.downloaded = false;
      this.savedAs = "";
      if (this.tIs !== "reader" && !(await this.findRunning("reader"))) {
        const port = await this.take();
        await this.flash(port, this.reader.bytes, "the reader");
        this.t = await this.powerOn("the reader");
        this.tIs = "reader";
      }
      const c = new Console(this.t!);
      await this.readerPrompt(c);
      if (!(await c.command("help")).includes("fdump <addr> <len>")) throw new Error("The radio runs something else than the reader image (no fdump in its help).");
      const sysText = await c.command("sys");
      const sysLine = sysText.split(/\r?\n/).find((l) => / uid [0-9A-F]{24}/.test(l)) ?? "";
      const uid = readerLine<{ uid: string }>("sys", sysLine)?.uid ?? "";
      const mcuSize = rm08SysFlash(sysLine);
      if (!uid || !mcuSize) throw new Error(`The reader's sys line didn't say the radio's ID and flash size: ${JSON.stringify(sysLine)}`);
      const mcu = await this.readMcu(c, mcuSize);
      const flashText = await c.command("flash");
      const fl = readerLine<{ id: string; vendor: string; size: number }>("flash", flashText.split(/\r?\n/).find((l) => l.startsWith("flash id")) ?? "");
      if (!fl || !fl.size) throw new Error("The reader didn't say the SPI flash's size.");
      const spi = await this.readChip(c, fl.size);
      this.message = "The radio's own CRC of the whole chip…";
      c.text = "";
      await c.write("flashcrc\r");
      const m = await c.waitFor(/flash crc32 ([0-9A-F]{8}) over (\d+) KB/, 600_000);
      const mine = (await crc32Of(spi)).toString(16).toUpperCase().padStart(8, "0");
      if (!m || parseInt(m[2]) * 1024 !== spi.length) throw new Error("The radio's flashcrc didn't answer for the whole chip: take the backup again.");
      if (m[1] !== mine) throw new Error(`The radio's CRC of its chip is ${m[1]}, the backup's ${mine}: take the backup again.`);
      const chip = `${fl.vendor} ${fl.id}, ${fl.size / 1024} KB`;
      const b: Backup = { spi, mcu, uid, chip, name: `rm08-backup-${uid.replace(/\s+/g, "")}-${stamp()}.fbin` };
      this.backupFile = await rm08Fbin(b, mine);
      this.backup = b;
      this.check = backupCheck(spi);
      this.backupFrom = "taken";
      this.replan(); // the chip's size, for min_flash
      this.makeStock();
      this.lines.push(`Backed up: the MCU's ${mcu.length / 1024} KB (each 64 KB read twice) and the SPI flash's ${spi.length / 1024} KB (CRC ${mine}, the radio's own).`);
    });
  }

  /** Enter until the reader's prompt answers. */
  private async readerPrompt(c: Console) {
    const end = performance.now() + 20_000;
    while (performance.now() < end) {
      c.text = "";
      await c.write("\r");
      await c.idle(300);
      if (PROMPT_RE.test(c.text) || c.text.trimEnd().endsWith(">")) return;
    }
    throw new Error("The reader didn't answer. Switch the radio off and on, then start the backup again.");
  }

  /** BACKUP-16.1: the MCU's whole flash with `mdump`, 64 KB at a time, each read twice and kept only when both agree. */
  private async readMcu(c: Console, size: number): Promise<Uint8Array> {
    const out = new Uint8Array(size);
    this.total = size;
    for (let at = 0; at < size; at += MCU_CHUNK) {
      const n = Math.min(MCU_CHUNK, size - at);
      const addr = MCU_BASE + at;
      let got: Uint8Array | null = null;
      for (let tries = 0; tries < 3 && !got; tries++) {
        const a = await this.mdump(c, addr, n);
        const b = a && (await this.mdump(c, addr, n));
        if (a && b && a.length === b.length && a.every((x, i) => x === b[i])) got = a;
        else this.lines.push(`MCU 0x${addr.toString(16)}: the two reads differ or failed; reading again`);
      }
      if (!got) throw new Error(`The MCU's flash at 0x${addr.toString(16)} didn't read the same twice. Start the backup again.`);
      out.set(got, at);
      this.done = at + n;
      this.message = `Reading the MCU's flash (stock's icons with it): ${this.pct}%`;
    }
    return out;
  }

  private async mdump(c: Console, addr: number, n: number): Promise<Uint8Array | null> {
    let text = "";
    let done = false;
    c.sink = (b) => {
      text += latin1(b);
      done ||= /dump: end|mdump: [^\r\n]*\r?\n|\?  \(help\)/.test(text.slice(-200));
    };
    try {
      await c.write(rm08MdumpCommand(addr, n));
      const end = performance.now() + 120_000;
      while (!done && performance.now() < end) await c.idle(100);
      if (done) await c.idle(50); // the prompt after it
    } finally {
      c.sink = null;
      c.text = "";
    }
    return done ? rm08ParseMcuChunk(text, addr, n) : null;
  }

  /** BACKUP-16.1: the whole SPI flash with `fdumpz` (coded 16 KB chunks, a CRC each, NAKed and sent again when
   *  broken), USB having no rate to change. */
  private async readChip(c: Console, len: number): Promise<Uint8Array> {
    let last: Error | null = null;
    for (let tries = 0; tries < 2; tries++) {
      try {
        return await this.fdump(c, len);
      } catch (e) {
        last = e as Error;
        c.text = "";
        await c.write("\r");
        await c.waitFor(PROMPT_RE, 3000);
      }
    }
    throw new Error(`Reading the SPI flash failed: ${last?.message ?? "?"}. Start the backup again.`);
  }

  private async fdump(c: Console, len: number): Promise<Uint8Array> {
    const t = c.t;
    const fd = Fdump.z(0, len);
    const queue: FdStep[] = [];
    let started = false;
    this.done = 0;
    this.total = len;
    this.message = "Reading the SPI flash…";
    try {
      c.text = "";
      await c.write(fd.command(230_400));
      const ready = await c.waitFor(/fdump [0-9A-F]+ [0-9A-F]+ \d+ ready[^\r\n]*\r?\n|fdump: [^\r\n]*|\?  \(help\)/, 5000);
      if (!ready) throw new Error("no answer to fdumpz");
      if (!ready[0].includes("ready")) throw new Error(ready[0].trim());
      started = true;
      let heard = performance.now();
      c.sink = (b) => {
        heard = performance.now();
        const st = JSON.parse(fd.feed(b)) as FdStep;
        if (st.send.length || st.nak || st.inflate || st.done || st.error) queue.push(st);
      };
      const syncEnd = performance.now() + 3000;
      while (!fd.synced()) {
        if (performance.now() > syncEnd) throw new Error("no sync");
        await c.write("FDS1");
        await c.idle(100);
      }
      let last = performance.now();
      for (;;) {
        let st = queue.shift();
        if (!st) {
          if (performance.now() - Math.max(last, heard) < 3500) {
            await c.idle(50);
            continue;
          }
          st = JSON.parse(fd.timeout()) as FdStep;
        }
        last = performance.now();
        if (st.inflate) st = JSON.parse(fd.inflated(await inflateRaw(fd.take_inflate()))) as FdStep;
        if (st.error) throw new Error(st.error);
        if (st.send.length) await t.write(new Uint8Array(st.send));
        if (st.nak) {
          await c.idle(100);
          fd.resume();
          queue.length = 0;
          await t.write(new Uint8Array([NAK]));
        }
        this.done = st.got;
        this.message = `Reading the SPI flash: ${this.pct}%`;
        if (st.done) break;
      }
      const data = fd.take_data();
      c.sink = null;
      await c.waitFor(FDUMP_RESULT_RE, 3000);
      return data;
    } catch (e) {
      if (started) await t.write(new Uint8Array([CAN, CAN, CAN, CAN])).catch(() => {});
      throw e;
    } finally {
      c.sink = null;
      fd.free();
    }
  }

  /** BACKUP-2: the backup saved where the owner says (the browser's save dialog, the desktop app's, or a download
   *  the owner confirms). Nothing is written to the radio before. */
  async save() {
    if (!this.backup || !this.backupFile) return;
    const r = await saveAs(this.backup.name, new Blob([this.backupFile as BlobPart], { type: "application/zip" }));
    if (r.status === "saved") {
      this.saved = true;
      this.savedAs = r.name;
    } else if (r.status === "started") this.downloaded = true;
  }

  confirmSaved() {
    if (!this.downloaded || !this.backup) return;
    this.saved = true;
    this.savedAs = `${this.backup.name} (your downloads)`;
  }

  // ---- 2. install (UPD-34) and update ----

  install() {
    return this.run("install", async () => {
      // A stop after Ferrite went in (the power key not pressed in time, the parts interrupted): its parts now,
      // no second flash.
      if (this.ferriteIn) {
        this.lines.push("Ferrite is in already: its SPI parts now.");
        // Ferrite connected in the top bar (Console was restarted meanwhile): the job takes that session's device
        const held = rm08Firmware() === "ferrite" ? radio.takeUsbForUpdate() : null;
        if (held) {
          await within(held.close(), 3000, "close").catch(() => {});
          if (held.reopen) this.again = () => held.reopen!();
        }
        try {
          await this.partsAndStamp();
        } catch (e) {
          if (!(e instanceof OtherBuild)) throw e;
          // another version's Ferrite runs (not this file's): the file's firmware first, then its parts
          this.lines.push(`The radio runs Ferrite ${e.have}, the update file is ${e.want}: its firmware first.`);
          await this.flash(await this.take(), this.ffw!.mcu(), "Ferrite");
          await this.partsAndStamp();
        }
        this.setFerriteIn(false);
        this.lines.push("Ferrite is installed with its SPI parts.");
        return;
      }
      const block = this.installBlock;
      if (block) throw new Error(block);
      const mcu = this.ffw!.mcu();
      if (this.ffw!.mcu_type() !== ".binX") throw new Error("The update file's RM-08 image isn't a .binX.");
      if (this.leftover) {
        await this.eraseFerrite();
        // the restorer's FINISH: the bootloader, no reset (the radio stays on): Ferrite straight in
        await this.flash(await this.bootloaderBack(true), mcu, "Ferrite");
      } else {
        await this.flash(await this.take(), mcu, "Ferrite");
      }
      this.setFerriteIn(true);
      await this.partsAndStamp();
      this.setFerriteIn(false);
      this.lines.push("Ferrite is installed with its SPI parts.");
    });
  }

  /** The Firmware page with Ferrite running: the update file's RM-08 entry, its .binX then its parts. */
  update(supplyOk: boolean) {
    return this.run("update", async () => {
      if (!supplyOk) throw new Error("Confirm the supply first.");
      if (!this.ffw) throw new Error(this.ffwError || "No update file.");
      await this.flash(await this.take(), this.ffw.mcu(), "Ferrite");
      await this.partsAndStamp();
      this.lines.push("Updated, with its SPI parts.");
    });
  }

  /** Once Ferrite runs (the owner switched it on): its SPI parts over the link (UPD-21), the stamp, then on again. */
  private async partsAndStamp() {
    const t = await this.powerOn("Ferrite");
    const link = new Link(t);
    try {
      await link.open();
      const h = await this.helloSoon(link);
      if (h.model !== RM08) throw new Error(`The radio on USB says it is radio ${h.model}, not an RM-08: its parts weren't written.`);
      // UPD-22: a part is read only by its own build: another version's firmware would find none of them
      const want = (this.ffwSummary?.version ?? "").replace(/^v/, "");
      const have = (h.firmware ?? "").replace(/^v/, "");
      if (want && have && want !== have) {
        link.close();
        this.t = t; // the job goes on from this session: its 'U', then the update file's firmware
        this.tIs = "";
        throw new OtherBuild(have, want);
      }
      if (!this.ffw!.is_empty()) {
        this.message = "Writing the SPI parts…";
        await writeParts(
          t,
          link,
          this.ffw!,
          (m, d, n) => {
            this.message = m;
            this.done = d;
            this.total = n;
          },
          () => {},
          { atStamp: "return" },
        );
        this.lines.push(`SPI parts written and read back: ${this.ffwSummary?.parts.map((p) => p.file.replace(/^spi\//, "")).join(", ")}; the layout stamped.`);
      }
    } finally {
      link.close();
    }
    const port = t.reports();
    // The stamp restarts Ferrite: its device goes first. A wait started before that finds the old session still
    // answering, then talks to a device that's gone (Windows, Dec 20, 2026: 'answered' 6 ms after the stamp, the
    // device away and back 0.4 s later, the update held at 99% for good).
    if (!this.ffw!.is_empty()) await this.restarted(port, RESTART_MS);
    await port.close().catch(() => {});
    this.again = port.reopen ? () => port.reopen!() : this.again;
    if (this.ffw!.is_empty()) return this.handBack(port);
    // the stamp's restart switched the radio off (UPD-31.3)
    const t2 = await this.powerOn("Ferrite with its parts", true);
    const l2 = new Link(t2);
    try {
      await within(
        (async () => {
          await l2.open();
          const h = await this.helloSoon(l2);
          if (h.layouts && h.layouts.chip !== h.layouts.firmware) throw new Error(`Ferrite started with its data in layout ${h.layouts.chip}: open Finish the update.`);
        })(),
        30_000,
        "Ferrite stopped answering after its restart: open Finish the update.",
      );
    } finally {
      l2.close();
    }
    const p2 = t2.reports();
    await p2.close().catch(() => {});
    await this.handBack(p2);
  }

  /** HELLO, asked again while Ferrite is still starting (its first start after new parts takes longer), up to 20 s. */
  private async helloSoon(link: Link) {
    const end = performance.now() + 20_000;
    for (;;) {
      try {
        return await link.hello();
      } catch (e) {
        if (performance.now() > end) throw e;
        await sleep(1000);
      }
    }
  }

  /** The session Console took for the job (`radio.takeUsbForUpdate`), given up: the bar no longer says the update
   *  holds the radio; the radio is then whatever answers (stock: the caller says so). */
  private async release(ok: boolean) {
    if (radio.phase !== "updating" || !this.again) return;
    const open = this.again;
    await radio.usbUpdateDone({ label: radio.label || "USB (RM-08)", onReport: () => {}, onClose: () => {}, send: async () => {}, close: async () => {}, reopen: open }, ok);
  }

  /** Console connects to the radio again as usual. */
  private async handBack(port: ReportPort) {
    await radio.usbUpdateDone(port, true);
  }

  /** BACKUP-2.2, BACKUP-16.5: the restorer erases an earlier install's own data (never calibration, the trims, the
   *  SSB patch, the parts, the boot fonts or the update area), each range read back blank, then FINISH. */
  private async eraseFerrite() {
    const { link, start } = await this.restorerSession();
    const plan = RestorePlan.erase(JSON.stringify(start));
    try {
      const sum: RestoreSummary = JSON.parse(plan.summary());
      if (sum.problems.length) throw new Error(`${sum.problems.join(" ")} Nothing was erased.`);
      await this.runPlan(link, plan, "Erasing the earlier install's data", "A range didn't read back erased. Start Install again.");
      this.lines.push(`The earlier install's data erased and read back (${sum.bytes / 1024} KB).`);
      await this.finish(link);
    } finally {
      plan.free();
      link.close();
    }
  }

  /** The restorer running (put in through the bootloader unless it already runs), its START answer. */
  private async restorerSession(): Promise<{ link: Link; start: NonNullable<ReturnType<typeof restoreStart>> }> {
    if (this.tIs !== "restorer" && !(await this.findRunning("restorer"))) {
      const port = await this.take();
      await this.flash(port, this.restorer!.bytes, "the restorer");
      this.t = await this.powerOn("the restorer");
      this.tIs = "restorer";
    }
    const link = new Link(this.t!);
    await link.open();
    this.message = "Asking the restorer…";
    let a: { status: number; rest: Uint8Array } | null = null;
    const end = performance.now() + 15_000;
    while (!a && performance.now() < end) {
      try {
        const r = await link.ask(STOCK_RESTORE, new Uint8Array([OP_START]), 1500);
        if (r.status === 0) a = r;
        else throw new Error(`The image on the radio refused STOCK_RESTORE (${statusText(r.status, r.rest)}): it isn't the restorer (Ferrite on the RM-08 refuses it).`);
      } catch (e) {
        if (!(e instanceof TimeoutError)) {
          link.close();
          throw e;
        }
      }
    }
    const start = a && restoreStart(a.rest);
    if (!start) {
      link.close();
      throw new Error("The restorer didn't answer. Switch the radio off and on, then start again: nothing was written.");
    }
    this.lines.push(`Restorer: chip ${start.chip / 1024} KB, radio ID ${start.uid ?? "?"}.`);
    return { link, start };
  }

  private async runPlan(link: Link, plan: InstanceType<typeof RestorePlan>, what: string, mismatch: string, cancel = "") {
    this.total = plan.len();
    for (let i = 0; i < plan.len(); i++) {
      if (cancel && this.stopAsked) throw new Error(cancel);
      this.done = i;
      this.message = `${what}: ${this.pct}%`;
      let answer: { status: number; rest: Uint8Array } | null = null;
      for (let tries = 0; tries < 3 && !answer; tries++) {
        try {
          answer = await link.ask(STOCK_RESTORE, plan.payload(i), 4000);
          if (answer.status === 7) {
            answer = null; // busy: again
            await sleep(20);
          }
        } catch (e) {
          if (!(e instanceof TimeoutError)) throw e;
        }
      }
      if (!answer) throw new Error("The restorer stopped answering.");
      if (answer.status !== 0) throw new Error(`The restorer refused a ${plan.kind(i)}: ${statusText(answer.status, answer.rest)}.`);
      const want = plan.expect(i);
      if (want >= 0 && new DataView(answer.rest.buffer, answer.rest.byteOffset).getUint32(0, true) !== want) throw new Error(mismatch);
    }
    this.done = plan.len();
  }

  /** FINISH: the restorer jumps into the bootloader with no reset (the radio stays on; its USB comes back as the
   *  bootloader's). */
  private async finish(link: Link) {
    this.message = "The restorer hands over to the bootloader…";
    const fin = await link.ask(STOCK_RESTORE, new Uint8Array([OP_FINISH]), 3000);
    if (fin.status !== 0) throw new Error(`The restorer refused to finish: ${statusText(fin.status)}.`);
    link.close();
    const port = this.t!.reports();
    this.t = null;
    this.tIs = "";
    // (the restorer's device goes as it jumps: its close may never settle)
    await within(port.close(), 3000, "close").catch(() => {});
    this.again = port.reopen ? () => port.reopen!() : this.again;
  }

  // ---- 3. back to stock (BACKUP-16.2) ----

  restore() {
    return this.run("restore", async () => {
      const block = this.restoreBlock;
      if (block) throw new Error(block);
      const at = this.restoreAt;
      // Radtel's firmware went in already (a stop or a restart of Console since): the power key, then done
      if (at?.at === "stock-in") {
        this.lines.push("Radtel's firmware is in already: Console waits for the radio to start it.");
        this.seedFromBar();
        await this.stockOn();
        this.setRestoreAt(null);
        this.lines.push("Back on stock, with its menu icons.");
        return;
      }
      const b = this.backup!;
      const mark: RestoreAt = { at: "written", sha: this.spiSha(b), name: b.name, uid: b.uid };
      if (at?.at === "written") {
        // The backup went back already: the radio waits in its bootloader, or (switched off and on since) runs the
        // restorer again, which the bootloader wait hands over again
        this.lines.push("Your backup is written back already: Radtel's firmware is next.");
        this.seedFromBar();
      } else {
        const { link, start } = await this.restorerSession();
        const plan = new RestorePlan(b.spi, JSON.stringify(start), b.uid || undefined, this.typedUid || undefined);
        try {
          const sum: RestoreSummary = JSON.parse(plan.summary());
          if (sum.confirm_uid) this.confirmUid = sum.confirm_uid;
          if (sum.problems.length) throw new Error(`${sum.problems.join(" ")} Nothing was written.`);
          this.writing = true;
          try {
            await this.runPlan(link, plan, "Writing the backup back", "A range read back differently: start Back to stock again.", STOPPED_WRITE);
          } finally {
            this.writing = false;
          }
          this.lines.push(`The backup's ${sum.bytes / 1024} KB written back into Ferrite's ranges and read back (never calibration, the bootloader's fonts or the update area).`);
          this.setRestoreAt(mark);
          await this.finish(link);
        } catch (e) {
          link.close(); // the restorer keeps running: Back to stock again goes on from it
          throw e;
        } finally {
          plan.free();
        }
      }
      const p = await this.bootloaderBack(at?.at !== "written");
      await this.flash(p, this.stockBinx!, "Radtel's firmware with stock's menu icons");
      this.setRestoreAt({ ...mark, at: "stock-in" });
      await this.stockOn();
      this.setRestoreAt(null);
      this.lines.push("Back on stock, with its menu icons.");
    });
  }

  /** A step started again after a restart of Console: the RM-08 the top bar found (stock or its bootloader) is where
   *  the job looks for the radio, not the bar's (no job holds it). */
  private seedFromBar() {
    if (this.again || !radio.usbFound) return;
    this.again = radio.usbFound.open;
    radio.usbFound = null;
    radio.error = "";
  }

  /** The owner switches the radio on: stock answers the handshake (Console lets it go from its CPS mode again). */
  /** The stock wait's ways out (the bench, Dec 15, 2026: stock on and its screen up, but Console never saw the
   *  device again): the chooser (a device this page can't see without it), or the owner's word that the radio
   *  shows stock (its image was taken whole by the bootloader already). */
  stockStuck = $state(false);
  private stockSaid = false;
  private stockPicked: ReportPort | null = null;

  /** From the stock wait's "Find my radio" (a click: the chooser). */
  async pickStock() {
    const hid = webHid();
    if (!hid) return;
    try {
      const got = await hid.requestDevice({ filters: FILTERS });
      if (got.length) this.stockPicked = await WebHidPort.from(hid, got[0]);
    } catch (e) {
      debugLog(`rm08 pickStock: ${(e as Error).message}`);
    }
  }

  /** From the stock wait's "It shows stock's screen". */
  stockShown() {
    this.stockSaid = true;
  }

  private async stockOn() {
    this.prompt = "The radio switched itself off. Press and hold its power key until the boot screen shows: it starts its stock firmware.";
    this.stockStuck = false;
    this.stockSaid = false;
    this.stockPicked = null;
    const started = performance.now();
    let seen = 0;
    try {
      await this.waitLoop(
        "the stock firmware",
        POWER_MS,
        async (p) => {
          try {
            const t = await this.hello(p);
            await within(t.close(), 3000, "close").catch(() => {});
            throw new WaitEnds(new Error("Ferrite answered, not the stock firmware: start Back to stock again."));
          } catch (e) {
            if (!(e instanceof UsbOpenError) || e.firmware !== "stock") throw e; // the bootloader's device going, or not up yet
            await this.release(false);
            if (e.reopen) radio.usbFound = { firmware: "stock", label: e.label || "USB (RM-08)", open: e.reopen };
            radio.error = "";
          }
        },
        {
          timeout: "Radtel's firmware is in, but the radio didn't answer as stock. Switch it on and check its screen.",
          tick: () => {
            const now = performance.now();
            if (now - started > 20_000) this.stockStuck = true;
            if (now - seen > 10_000) {
              seen = now;
              void webHid()
                ?.getDevices()
                .then((all) => debugLog(`rm08 stockOn: ${all.length} device(s) this page sees: ${all.map((d) => `${d.productName}${d.opened ? " (open)" : ""}`).join(", ")}`))
                .catch(() => {});
            }
            if (this.stockSaid) {
              this.lines.push("You saw stock's screen on the radio: done (Console didn't find it on USB).");
              return { value: undefined };
            }
            const port = this.stockPicked;
            this.stockPicked = null;
            return port ? { port } : null;
          },
        },
      );
    } finally {
      this.stockStuck = false;
      this.prompt = "";
    }
  }
}

/** CRC-32 (zlib's) of the backup, for the radio's flashcrc. */
async function crc32Of(b: Uint8Array): Promise<number> {
  const { crc32 } = await import("./zip");
  return crc32(b) >>> 0;
}

export const rm08install = new Rm08Install();
