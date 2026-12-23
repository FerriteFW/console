// Satellite mode's satellites (manual chapter 28a: SAT-2, SAT-3, SAT-13, SAT-15, SAT-18, SAT-21, SAT-26, SAT-27;
// LINK-63 – LINK-65): data.ferritefw.dev's satellites/sats.json (through sitedata.ts, kept for offline use), the
// FM-workable list with the owner's own satellites (SAT-26, from a pasted TLE), the picks (SAT-27: which go on the
// radio, 32 at most), what the radio holds (READ_MANY of SAT and SAT_INFO), and the write: the clock, then the picked
// satellites (clear all, records 0..n-1 in order), then the info record with the WMM2025 declination at the radio's
// position. With "Keep satellites up to date" on, a connect gives the satellites the radio holds the file's fresh
// elements, each in its own place (SAT-21, console#259: at most once a day): it never adds or removes one, as this
// computer may not know the radio's (picks and own satellites stay on the computer they were made on). Only a radio
// with none at all gets the picks then. A satellite the
// radio holds that isn't listed here stays on it, on a Write too, until it is unticked.
import { untrack } from "svelte";
import {
  P,
  clockOf,
  loadCore,
  parsePlace,
  satHeld,
  satInfoOf,
  satInfoRecord,
  satsParse,
  satsRefresh,
  satsRefreshHeld,
  satsSyncDue,
  satCustom,
  type SatCustom,
  wmmDeclination,
  type RadioClock,
  type SatInfo,
  type SatRow,
  type SatsFile,
} from "./core";
import type { Link } from "./link";
import { radio } from "./radio.svelte";
import { radioPlace } from "./radioplace";
import { library } from "./library.svelte";
import { sites } from "./sites.svelte";
import { keepStarting, merged, picked, toggle } from "./satpicks";
import { bytesOf, hexOf, readSats, satsJson, type SatsPart } from "./codeplug";

const AUTO_KEY = "satsAutoSync";
const CLOCK_KEY = "clockOnConnect";
/** SAT-27: the picked catalogue numbers (absent: the default, never changed). */
const PICKS_KEY = "satsPicks";
/** SAT-26: the owner's own satellites, as typed (`SatCustom[]`). */
const CUSTOM_KEY = "satsCustom";
/** Satellites taken from a .ferrite (console#253), their records as hex: kept while the list doesn't have them. */
const OPENED_KEY = "satsOpened";

/** Satellites unticked that only a radio holds, or removed from your own: a Write takes them off (console#259). */
const DROPPED_KEY = "satsDropped";

function stored<T>(key: string, ok: (v: unknown) => boolean): T | null {
  try {
    const t = localStorage.getItem(key);
    const v = t === null ? null : JSON.parse(t);
    return ok(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

function keep(key: string, v: unknown) {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* not kept */
  }
}

export { ISS, ageDays, ageLevel, declText } from "./satage";
import { declText } from "./satage";

function storedClock(): boolean {
  try {
    return localStorage.getItem(CLOCK_KEY) !== "off";
  } catch {
    return true;
  }
}

function storedAuto(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== "off";
  } catch {
    return true;
  }
}

/** Your own satellites as text, to compare. */
const satsRead = (l: SatCustom[]) => l.map((c) => JSON.stringify([c.tle, c.short, c.tps.map((t) => [t.desc, t.mode, t.down, t.up, t.tone])]));
const nowS = () => Math.floor(Date.now() / 1000);

class Satellites {
  /** sats.json read (the workable satellites); its text for SAT-21's refresh. */
  file = $state.raw<SatsFile | null>(null);
  private fileText = "";
  fileError = $state("");
  /** The file came from the offline copy (the server couldn't be reached). */
  fileKept = $state(false);
  loadingFile = $state(false);
  /** What the radio holds: its satellites (null: not read), the info record, its clock. */
  held = $state.raw<SatRow[] | null>(null);
  info = $state.raw<SatInfo | null>(null);
  clock = $state.raw<RadioClock | null>(null);
  /** The radio's records by place, as read; the ones this Console can't read among them. */
  private places: { at: number; record: Uint8Array; row: SatRow | null }[] = [];
  private unread = $state.raw<Uint8Array[]>([]);
  /** The link the radio's list was read on. */
  private heldFor: Link | null = null;
  busy = $state("");
  error = $state("");
  /** The page's note after a write. */
  notice = $state("");
  /** SAT-21's note after a rewrite on connect (shown as a toast on any page). */
  toast = $state("");
  /** "Keep satellites up to date" (SAT-21), on to start. */
  #auto = $state(storedAuto());
  get auto() {
    return this.#auto;
  }
  set auto(v: boolean) {
    this.#auto = v;
    try {
      localStorage.setItem(AUTO_KEY, v ? "on" : "off");
    } catch {
      /* not kept */
    }
  }
  /** "Set the radio's clock on connect" (LINK-65), on to start: a radio that loses its clock at power-off (GPS-23)
   * gets this computer's time at each connect, unless its clock is already from GPS. */
  #setClock = $state(storedClock());
  get setClock() {
    return this.#setClock;
  }
  set setClock(v: boolean) {
    this.#setClock = v;
    try {
      localStorage.setItem(CLOCK_KEY, v ? "on" : "off");
    } catch {
      /* not kept */
    }
  }
  /** SAT-26: the owner's satellites as typed (kept with Console's settings) and as rows (once the core is up). */
  #custom = $state.raw<SatCustom[]>(stored<SatCustom[]>(CUSTOM_KEY, Array.isArray) ?? []);
  get custom(): SatCustom[] {
    return this.#custom;
  }
  customRows = $state.raw<SatRow[]>([]);
  /** SAT-27: the picks (null: the default, never changed). */
  #picks = $state.raw<number[] | null>(stored<number[]>(PICKS_KEY, (v) => Array.isArray(v) && v.every((x) => typeof x === "number")));
  get picksChanged(): boolean {
    return this.#picks !== null;
  }
  private setPicks(v: number[] | null) {
    this.#picks = v;
    keep(PICKS_KEY, v);
  }
  /** Satellites taken from a .ferrite, as rows (once the core is up). */
  #openedHex = $state.raw<string[]>(stored<string[]>(OPENED_KEY, (v) => Array.isArray(v) && v.every((x) => typeof x === "string")) ?? []);
  private opened = $state.raw<SatRow[]>([]);
  private setOpened(rows: SatRow[]) {
    this.opened = rows;
    this.#openedHex = rows.map((r) => hexOf(r.record));
    keep(OPENED_KEY, rows.length ? this.#openedHex : null);
  }
  /** Satellites opened from a .ferrite, not taken yet: the page offers them (`take`), as Contacts does its own. */
  pending = $state.raw<{ part: SatsPart; from: string; unread: string[] } | null>(null);
  /** A pick refused (past 32) or a custom satellite's note. */
  pickNote = $state("");

  /** The link each connect's check ran for (once a connection). */
  private syncedFor: Link | null = null;

  /** A radio is connected: it takes satellites (LINK-63). */
  get supported(): boolean {
    return !!radio.connectedLink;
  }

  /** sats.json (once; again by `loadFile(true)`). */
  async loadFile(again = false): Promise<SatsFile | null> {
    if (this.file && !again) return this.file;
    this.loadingFile = true;
    this.fileError = "";
    try {
      await loadCore();
      this.rebuildCustom();
      const { text, kept } = await sites.client.sats();
      const f = satsParse(text);
      this.fileText = text;
      this.fileKept = kept;
      this.file = f;
      return f;
    } catch (e) {
      this.fileError = `The satellite list didn't load: ${(e as Error).message}`;
      return null;
    } finally {
      this.loadingFile = false;
    }
  }

  /** The places on the radio (SAT-2). */
  get max(): number {
    return P?.limits?.sats ?? 32; // read before the core has loaded too (the page's first draw)
  }

  private get customIds(): Set<number> {
    return new Set(this.customRows.map((c) => c.id));
  }

  /** The list (SAT-26, SAT-27): the file's satellites, a custom one in the place of the file's with its number, then
   * the other custom ones. */
  get list(): SatRow[] {
    return merged(this.file?.sats ?? [], this.customRows, this.opened);
  }

  /** Satellites only the radio holds, by catalogue number: taken off by the next Write (console#259). */
  #dropped = $state.raw<number[]>(stored<number[]>(DROPPED_KEY, Array.isArray) ?? []);
  private setDropped(v: number[]) {
    this.#dropped = v;
    keep(DROPPED_KEY, v.length ? v : null);
  }

  /** What only the radio holds (added on another computer, or gone from the list). */
  get onlyThere(): SatRow[] {
    const listed = new Set(this.list.map((s) => s.id));
    return (this.held ?? []).filter((h) => !listed.has(h.id));
  }

  /** The ones of those that stay on it: all, until unticked. */
  private get staying(): SatRow[] {
    return this.onlyThere.filter((s) => !this.#dropped.includes(s.id));
  }

  /** SAT-27: the picked catalogue numbers, in the list's order (the default picks leave room for what stays). */
  private get listPicks(): number[] {
    return picked(this.list, this.customIds, this.#picks, this.#picks ? this.max : Math.max(0, this.max - this.staying.length - this.unread.length));
  }

  /** What is ticked: the picks, and what stays on the radio. */
  get pickedIds(): number[] {
    return [...this.listPicks, ...this.staying.map((s) => s.id)];
  }

  /** What Write puts on the radio (SAT-27): the picked satellites, in the list's order, then what stays on it. */
  get toWrite(): SatRow[] {
    const ids = new Set(this.listPicks);
    return [...this.list.filter((s) => ids.has(s.id)), ...this.staying];
  }

  /** Why Write can't run: more satellites than places; "" when it can. */
  get tooMany(): string {
    const n = this.toWrite.length + this.unread.length;
    return n > this.max ? `The radio keeps ${this.max} satellites and ${n} are picked: untick ${n - this.max}.` : "";
  }

  /** What Write would change on the radio (console#259), by name; null when nothing, or it isn't read. */
  get changes(): { add: string[]; replace: string[]; off: string[] } | null {
    if (!this.held) return null;
    const rows = this.toWrite;
    const to = new Set(rows.map((s) => s.id));
    const on = new Map(this.held.map((h) => [h.id, h]));
    const mine = this.customIds;
    const differs = (s: SatRow) => {
      const h = on.get(s.id);
      return !!h && mine.has(s.id) && hexOf(keepStarting(s.record, h.record)) !== hexOf(h.record);
    };
    const c = {
      add: rows.filter((s) => !on.has(s.id)).map((s) => s.short),
      replace: rows.filter(differs).map((s) => s.short),
      off: this.held.filter((h) => !to.has(h.id)).map((s) => s.short),
    };
    return c.add.length + c.replace.length + c.off.length ? c : null;
  }

  /** The radio's satellites as this computer's picks. */
  useRadios() {
    const on = new Set((this.held ?? []).map((h) => h.id));
    this.setDropped(this.#dropped.filter((id) => !on.has(id)));
    this.setPicks(this.list.filter((s) => on.has(s.id)).map((s) => s.id));
    this.pickNote = "";
  }

  /** SAT-27: a tick changed; past the radio's places it is refused, and `pickNote` says why. */
  pick(id: number, on: boolean) {
    const others = this.staying.length + this.unread.length;
    const there = this.onlyThere.find((s) => s.id === id);
    if (there) {
      const n = this.listPicks.length + others;
      if (on && n >= this.max) {
        this.pickNote = `The radio keeps ${this.max} satellites and ${n} are picked: untick one before picking ${there.short}.`;
        return false;
      }
      this.pickNote = "";
      this.setDropped(on ? this.#dropped.filter((x) => x !== id) : [...this.#dropped, id]);
      return true;
    }
    const name = this.list.find((s) => s.id === id)?.short ?? String(id);
    const r = toggle(this.list, this.customIds, this.#picks, id, on, this.max, name, others);
    if ("refused" in r) {
      this.pickNote = r.refused;
      return false;
    }
    this.pickNote = "";
    this.setPicks(r.picks);
    return true;
  }

  /** SAT-27: back to the default picks (the custom and two-way satellites, following the file). */
  resetPicks() {
    this.pickNote = "";
    this.setPicks(null);
  }

  /** SAT-26: the custom satellites as rows again (one that no longer reads is left out). */
  private rebuildCustom() {
    this.#built = this.#custom.map((c) => {
      try {
        return satCustom(c);
      } catch {
        return null; // kept as typed (a later Console may read it)
      }
    });
    this.customRows = this.#built.filter((r): r is SatRow => !!r);
    this.opened = this.#openedHex.map((h) => satHeld(bytesOf(h))).filter((r): r is SatRow => !!r);
  }
  /** Each custom satellite's row (null: doesn't read), by its place in `custom`. */
  #built: (SatRow | null)[] = [];
  private customIndex(id: number): number {
    return this.#built.findIndex((r) => r?.id === id);
  }

  /**
   * SAT-26: add (or, with `was`, replace) a custom satellite: checked by the core (the TLE's checksums, the bands),
   * kept with Console's settings, picked when there's room. Throws what to fix; returns a note for the page.
   */
  async saveCustom(c: SatCustom, was: number | null = null): Promise<string> {
    await loadCore();
    const row = satCustom(c); // throws what to fix
    if (row.id !== was && this.customRows.some((r) => r.id === row.id))
      throw new Error(`You already added catalogue number ${row.id}: edit that one instead.`);
    const at = was === null ? -1 : this.customIndex(was);
    this.#custom = at < 0 ? [...this.#custom, c] : this.#custom.map((x, i) => (i === at ? c : x));
    keep(CUSTOM_KEY, this.#custom);
    this.rebuildCustom();
    this.setDropped(this.#dropped.filter((x) => x !== row.id));
    const listed = this.file?.sats.find((s) => s.id === row.id);
    const notes: string[] = [];
    if (listed) notes.push(`${listed.short} (catalogue number ${row.id}) is on the list too: yours takes its place; remove yours to have the list's back.`);
    if (was === null && this.#picks !== null) {
      // the default picks every custom satellite already; changed picks get it when there's room
      const r = toggle(this.list, this.customIds, this.#picks, row.id, true, this.max, row.short, this.staying.length + this.unread.length);
      if ("picks" in r) this.setPicks(r.picks);
      else notes.push(`Not picked: ${r.refused}`);
    } else if (was === null && !this.pickedIds.includes(row.id)) {
      notes.push(`Not picked: the radio keeps ${this.max} satellites and the picks are full.`);
    }
    if (was !== null && was !== row.id && this.#picks?.includes(was)) this.setPicks(this.#picks.map((x) => (x === was ? row.id : x)));
    return notes.join(" ");
  }

  /** SAT-26: remove a custom satellite (its pick goes with it; the list's own satellite with its number comes back).
   *  The radio's copy goes with the next Write. */
  removeCustom(id: number) {
    const i = this.customIndex(id);
    if (i < 0) return;
    this.setDropped([...this.#dropped.filter((x) => x !== id), id]);
    this.#custom = this.#custom.filter((_, k) => k !== i);
    keep(CUSTOM_KEY, this.#custom);
    this.rebuildCustom();
  }

  /** The typed form of a custom satellite (for Edit). */
  customOf(id: number): SatCustom | null {
    const i = this.customIndex(id);
    return i < 0 ? null : this.#custom[i];
  }

  /** The list's records for the radio, each keeping the starting settings the radio holds for it (by NORAD number). */
  private records(rows: SatRow[]): Uint8Array[] {
    // One taken from a .ferrite brings its own starting settings: that's what is being put back.
    const held = new Map([...(this.held ?? []), ...this.opened].map((h) => [h.id, h]));
    const mine = this.customIds;
    return rows.map((r) => {
      const h = held.get(r.id);
      if (mine.has(r.id)) {
        // SAT-26: a custom satellite as typed (never refreshed from the file), with the starting flags the radio held
        // (the link record's byte 1), its SSTV bits as typed
        return keepStarting(r.record, h?.record);
      }
      return h && this.fileText ? satsRefresh(this.fileText, [new Uint8Array(h.record)])[0] : new Uint8Array(r.record);
    });
  }

  /** Reads once a connection is up (the page open); with Keep up to date on, the connect's own check reads instead. */
  ensure() {
    const link = radio.connectedLink;
    if (!link || this.heldFor === link || this.busy || !this.supported) return;
    if (this.auto && this.syncedFor !== link) return;
    untrack(() => void this.readRadio().catch(() => {}));
  }

  /** The radio's satellites, info record and clock. Holds the link (the Live View pauses). */
  async readRadio(): Promise<void> {
    const link = radio.connectedLink;
    if (!link) throw new Error("Connect to a radio first.");
    if (!this.supported) throw new Error("This radio's firmware has no satellites over the link: update Ferrite.");
    this.heldFor = link;
    this.error = "";
    radio.busy = this.busy = "Reading satellites";
    try {
      await this.readOn(link);
    } catch (e) {
      this.error = (e as Error).message;
      throw e;
    } finally {
      radio.busy = this.busy = "";
    }
  }

  /** Whether Save as… has satellites to save: read from the radio, picked, or your own. */
  get any(): boolean {
    return this.pending !== null || this.held !== null || this.picksChanged || this.#custom.length > 0;
  }

  /** Your own satellites as typed, among `ids` (all without). */
  private own(ids?: Set<number>): SatCustom[] {
    return this.#custom.filter((_, i) => !ids || (this.#built[i] && ids.has(this.#built[i]!.id)));
  }

  /** The satellites part for Save as… (console#253): the ones a file brought, not used yet; else the picks and what
   *  Write would put on the radio. */
  text(saved: string, r: Record<string, string>): string {
    const p = this.pending?.part;
    if (p) return satsJson(p.picks, p.satellites.map((s) => ({ id: s.id, short: s.name, record: bytesOf(s.record) })), p.own, saved, r);
    const rows = this.toWrite;
    if (!rows.length) return satsJson(this.#picks, this.held ?? [], this.own(), saved, r);
    const recs = this.records(rows);
    return satsJson(this.#picks, rows.map((s, i) => ({ id: s.id, short: s.short, record: recs[i] })), this.own(), saved, r);
  }

  /** The satellites part of a backup: what the radio holds now, the page left alone. A record Console can't read is
   *  kept as it is. */
  async backup(saved: string, r: Record<string, string>): Promise<string> {
    const link = radio.connectedLink;
    if (!link) throw new Error("Connect to a radio first.");
    const recs = await link.readMany(P.what.SAT, 0, P.limits.sats);
    const rows = [...recs]
      .sort((a, b) => a[0] - b[0])
      .filter(([, rec]) => rec.length)
      .map(([, rec]) => ({ id: satHeld(rec)?.id ?? 0, short: satHeld(rec)?.short ?? "", record: rec }));
    const ids = new Set(rows.map((s) => s.id));
    this.rebuildCustom();
    return satsJson([...ids].filter(Boolean), rows, this.own(ids), saved, r);
  }

  /** A .ferrite's satellites, offered on the page: nothing changes until they're taken. */
  offer(text: string, from: string) {
    const all = readSats(text);
    const reads = (s: { record: string }) => !!satHeld(bytesOf(s.record));
    const part = { ...all, satellites: all.satellites.filter(reads) };
    // Records this Console can't read (a newer one's) are named, not dropped quietly.
    const unread = all.satellites.filter((s) => !reads(s)).map((s) => s.name || `catalogue number ${s.id || "unknown"}`);
    this.rebuildCustom();
    this.pending = !unread.length && this.sameAsHere(part) ? null : { part, from, unread };
  }

  /** Whether a file's satellites are the ones picked here already, with the same starting settings and your own as they
   *  are: then there is nothing to offer. */
  private sameAsHere(p: SatsPart): boolean {
    const now = this.toWrite;
    const recs = this.records(now);
    const flags = new Map(now.map((s, i) => [s.id, recs[i][1]]));
    const mine = new Set(satsRead(this.#custom));
    return p.satellites.length === now.length && p.satellites.every((s) => flags.get(s.id) === bytesOf(s.record)[1]) && satsRead(p.own).every((c) => mine.has(c));
  }

  /** The offered satellites into the picks: your own ones join (or replace) this computer's, and the ones no list has
   *  are kept from their records. Write then puts them on the radio. */
  async take() {
    const p = this.pending?.part;
    if (!p) return;
    await loadCore();
    this.rebuildCustom();
    for (const c of p.own) {
      const id = satCustom(c).id;
      const at = this.customIndex(id);
      this.#custom = at < 0 ? [...this.#custom, c] : this.#custom.map((x, i) => (i === at ? c : x));
      this.rebuildCustom();
    }
    keep(CUSTOM_KEY, this.#custom);
    this.setOpened(p.satellites.map((s) => satHeld(bytesOf(s.record))).filter((r): r is SatRow => !!r));
    this.setPicks(p.picks);
    this.pickNote = "";
    this.pending = null;
  }

  private async readOn(link: Link) {
    const recs = await link.readMany(P.what.SAT, 0, P.limits.sats);
    const held: SatRow[] = [];
    for (const [i, r] of [...recs].sort((a, b) => a[0] - b[0])) {
      const s = r.length ? satHeld(r) : null;
      if (s && i < P.limits.sats) held.push(s);
    }
    const info = (await link.readMany(P.what.SAT_INFO, 0, 1)).get(0);
    const c = await link.ok(P.msg.CLOCK);
    this.held = held;
    this.places = [...recs].filter(([i, r]) => r.length && i < P.limits.sats).map(([at, record]) => ({ at, record, row: satHeld(record) }));
    this.unread = this.places.filter((p) => !p.row).map((p) => p.record);
    this.info = info?.length ? satInfoOf(info) : null;
    this.clock = clockOf(c);
  }

  /**
   * The radio's position for the declination (SAT-18): its GPS fix, else its fixed position (MENU 0 6 9), else the
   * place set in Near me. Null when none.
   */
  private async position(link: Link): Promise<{ lat: number; lon: number; from: string } | null> {
    try {
      const r = await radioPlace(link);
      if (r) return { lat: r.place.lat, lon: r.place.lon, from: r.gps ? "the radio's GPS" : "the radio's fixed position" };
    } catch {
      /* Near me's */
    }
    const p = library.place;
    return p ? { lat: p.lat, lon: p.lon, from: "the place set in Near me" } : null;
  }

  /**
   * SAT-3, LINK-63 – LINK-65: the clock, the list (clear all, then records 0..n-1 in order) and the info record with
   * the declination and the file's build time. Returns where the declination came from (or that there was none).
   */
  private async writeOn(link: Link, records: Uint8Array[], stamp: number): Promise<string> {
    const clock = new Uint8Array(4);
    new DataView(clock.buffer).setUint32(0, nowS(), true);
    await link.ok(P.msg.CLOCK, clock);
    const pos = await this.position(link);
    const decl = pos ? wmmDeclination(pos.lat, pos.lon, nowS()) : null;
    await link.writeRecords(P.what.SAT, [{ index: P.satAll, record: new Uint8Array() }, ...records.map((record, index) => ({ index, record }))]);
    await link.writeRecords(P.what.SAT_INFO, [{ index: 0, record: satInfoRecord(decl, stamp, nowS()) }]);
    await this.readOn(link);
    return pos ? `declination ${declText(decl)} at ${pos.from}` : "no declination (the radio has no position: set one in Near me, or MENU 0 6 9)";
  }

  /** Writes the list to the radio (the page's Write). */
  async write(): Promise<void> {
    const link = radio.connectedLink;
    const f = this.file;
    if (!link || !f || !this.supported) return;
    const rows = this.toWrite;
    this.error = this.tooMany;
    this.notice = "";
    if (this.error) return;
    radio.busy = this.busy = `Writing ${rows.length} satellites`;
    try {
      const how = await this.writeOn(link, [...this.records(rows), ...this.unread], f.built);
      this.heldFor = link;
      this.setDropped([]);
      // What came from a file is on the radio now: only the ones no list has stay here, to be picked again.
      if (this.opened.length) {
        const listed = new Set([...f.sats, ...this.customRows].map((s) => s.id));
        this.setOpened(this.opened.filter((s) => !listed.has(s.id)));
      }
      this.notice = `Wrote ${rows.length} ${rows.length === 1 ? "satellite" : "satellites"} and set the radio's clock; ${how}.`;
    } catch (e) {
      this.error = `The satellites didn't write: ${(e as Error).message}`;
    } finally {
      radio.busy = this.busy = "";
    }
  }

  /**
   * SAT-21, on each connect (console#259): the satellites the radio holds get the file's fresh elements when the file is
   * newer than its data and Console last wrote them more than a day ago. Each goes in its own place: none is added or
   * removed, and your own and ones the file doesn't have stay as they are. A radio with no satellites at all (new, or
   * reset) gets the picks (Alex, Dec 23, 2026). No prompt; a toast says so. Quiet when
   * anything fails (the page shows errors when opened).
   */
  async connected(link: Link) {
    if (this.syncedFor === link) return;
    this.syncedFor = link;
    let busy = false;
    try {
      await loadCore();
      if (this.supported && this.setClock) {
        try {
          const c = clockOf(await link.ok(P.msg.CLOCK));
          if (c?.source !== "GPS") {
            const t = new Uint8Array(4);
            new DataView(t.buffer).setUint32(0, nowS(), true);
            await link.ok(P.msg.CLOCK, t);
          }
        } catch {
          /* the radio keeps its own clock */
        }
      }
      if (!this.supported || !this.auto) return;
      busy = true;
      radio.busy = this.busy = "Checking the radio's satellites";
      await this.readOn(link);
      this.heldFor = link;
      const held = this.held ?? [];
      const f = await this.loadFile(true);
      if (!f || radio.connectedLink !== link) return;
      if (!this.places.length) {
        // A new or reset radio: the picks, as Write would put them on it.
        const rows = this.toWrite;
        if (!rows.length || this.tooMany) return;
        radio.busy = this.busy = `Writing ${rows.length} satellites`;
        await this.writeOn(link, this.records(rows), f.built);
        this.toast = `The radio held no satellites: put your ${rows.length} ${rows.length === 1 ? "pick" : "picks"} on it (data of ${f.built_text}).`;
        return;
      }
      if (!held.length || !satsSyncDue(f.built, true, this.info, nowS())) return;
      const mine = this.customIds;
      const now = this.places.filter((p) => p.row && !mine.has(p.row.id));
      const fresh = satsRefreshHeld(this.fileText, now.map((p) => p.record));
      const writes = now.map((p, i) => ({ index: p.at, record: fresh[i], was: p.record })).filter((w) => hexOf(w.record) !== hexOf(w.was));
      radio.busy = this.busy = "Updating the radio's satellites";
      if (writes.length) await link.writeRecords(P.what.SAT, writes.map(({ index, record }) => ({ index, record })));
      // The declination for where the radio is; without a position, the one it holds.
      const pos = await this.position(link);
      const decl = pos ? wmmDeclination(pos.lat, pos.lon, nowS()) : (this.info?.decl ?? null);
      await link.writeRecords(P.what.SAT_INFO, [{ index: 0, record: satInfoRecord(decl, f.built, nowS()) }]);
      await this.readOn(link);
      if (writes.length) this.toast = `Updated ${writes.length} of the radio's ${held.length} satellites with fresh elements (data of ${f.built_text}).`;
    } catch {
      /* the page shows what's wrong when opened */
    } finally {
      if (busy) radio.busy = this.busy = "";
    }
  }
}

export const satellites = new Satellites();
