// Radio Settings as Svelte state: the record read from the radio (`base`) with the values of the settings it doesn't
// carry (`baseExtras`: Watch and Battery Save, read from the radio record), the record and values being edited, and
// the view of them (the radio's menu: numbers, names, values, choices). Read, write (a fresh read kept in memory as
// the backup first, LINK-21.2, then the diff, then the write on confirm: the records' write session, then a read
// back), backup files back in. Every value, choice, check and diff is the Rust core's (ferrite's own App and link session);
// this file moves records and lines.
import { partModel, type Moved } from "./moved";
import { lengthNote } from "./recordLength";
import { backupFailed } from "./backupError";
import {
  coreSlug,
  extrasFromAcars,
  extrasFromRadio,
  P,
  settingsCodeplugPart,
  settingsLen,
  settingsMerge,
  settingsMoved,
  settingsPlan,
  settingsRestore,
  settingsKeepPin,
  settingsKeepRadioOnly,
  settingsSet,
  settingsView,
  type Extras,
  type Merged,
  type SettingChange,
  type SettingsPlan,
  type SettingsView,
} from "./core";
import { RadioError, WriteError, type Link } from "./link";
import { keepEdits, type KeptEdits } from "./keptEdits.svelte";
import { prewrite, type Kept } from "./prewrite";
import { partRadio, radio } from "./radio.svelte";

export type SettingsWriteStep =
  | { step: "backup" }
  | {
      step: "review";
      plan: SettingsPlan;
      fresh: Uint8Array;
      /** LINK-21.2: the fresh read, kept in memory (Put the radio back, Save this backup…). */
      kept: Kept;
      /** LINK-21.1: what is written: the edits on the radio's record as it is now (a loaded file whole). */
      want: Uint8Array;
      wantEx: Extras;
      /** What changed on the radio since the editor's read, and which of those the write replaces. */
      radio: SettingChange[];
      overridden: SettingChange[];
      /** A loaded file (a backup, a codeplug), written whole. */
      whole: boolean;
      /** LINK-26: the loaded file's settings that only the radio changes, left as the radio has them. */
      radioOnly?: string[];
      /** The edits or the file are another radio's: which, and what doesn't carry over. */
      moved?: Moved | null;
    }
  | { step: "writing"; plan: SettingsPlan }
  | { step: "done"; plan: SettingsPlan; verified: boolean; error: string; kept: Kept };

/** LINK-21.1: the review step of a write from the merge (shared with APRS settings). */
export function reviewStep(plan: SettingsPlan, fresh: Uint8Array, kept: Kept, m: Merged, whole: boolean, radioOnly: string[] = [], moved: Moved | null = null): SettingsWriteStep {
  return { step: "review", plan, fresh, kept, want: m.record, wantEx: m.extras, radio: m.radio, overridden: m.overridden, whole, radioOnly, moved };
}

/** The record without the PIN lock, as a .ferrite carries it. */
const withoutPin = (rec: Uint8Array) => new Uint8Array(settingsRestore(settingsCodeplugPart(rec, {}, "", {})).record);

export const same = (a: Uint8Array | null, b: Uint8Array | null) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

/** The settings the settings record doesn't carry (Watch, Battery Save), as the radio holds them: its radio record
 * (LINK-66, decision 347). A radio that refuses it gives none: those settings then show as not read. */
export async function readExtras(link: Link): Promise<Extras> {
  const one = async (what: number, of: (rec: Uint8Array) => Extras): Promise<Extras> => {
    try {
      const rec = await link.readRecord(what, 0);
      return rec ? of(rec) : {};
    } catch (e) {
      if (e instanceof RadioError) return {};
      throw e;
    }
  };
  // LINK-74, ACARS-3.2: your own ACARS frequencies, their own record (none from a radio without it)
  return { ...(await one(P.what.RADIO, extrasFromRadio)), ...(await one(P.what.ACARS_OWN, extrasFromAcars)) };
}

/** The plan's `set` lines, one at a time over the link: the first refusal, or "". */
export async function sendCmds(link: Link, cmds: string[]): Promise<string> {
  for (const c of cmds) {
    try {
      await link.cmd(c);
    } catch (e) {
      return `${c}: ${(e as Error).message}`;
    }
  }
  return "";
}

class RadioSettings {
  /** The record as the radio held it when last read (or written and read back). */
  base = $state.raw<Uint8Array | null>(null);
  /** The terminal-backed values read with it. */
  baseExtras = $state.raw<Extras>({});
  /** The record being edited. */
  record = $state.raw<Uint8Array | null>(null);
  /** The terminal-backed values being edited. */
  extras = $state.raw<Extras>({});
  view = $state.raw<SettingsView | null>(null);
  /** Each setting's value as read (for the changed marks). */
  baseValues = $state.raw<Record<string, string>>({});
  source = $state("");
  busy = $state("");
  error = $state("");
  /** The radio's reason a change was refused, by setting. */
  refused = $state<Record<string, string>>({});
  write = $state<SettingsWriteStep | null>(null);
  /** The record came from a codeplug, which never carries the PIN lock: the radio's own is kept (taken from the
   *  record read before the write). */
  keepPin = false;
  /** LINK-21.4: the loaded file's settings that only the radio changes, left as the radio has them when it opened. */
  radioOnly: string[] = [];
  /** The radio `record` is for, by its slug ("" not known): the one read, or the file's until it is fitted to it. */
  model = "";
  /** The radio `base` was read from. */
  private baseModel = "";
  /** The loaded file was another radio's: which, and what didn't carry over. */
  moved = $state.raw<Moved | null>(null);
  /** `base` is a read from the radio (not a file loaded before any read): the write merges the edits onto the radio's
   *  record as it is then (LINK-21.1). */
  baseFromRadio = $state(false);
  /** The editor holds a loaded file (a backup, a codeplug): it is written whole. */
  whole = $state(false);
  /** The last visit's edits are back (or there were none): the pages may read the radio. */
  ready = $state(false);
  /** Edits brought back from the last visit, not written or undone yet. */
  restored = $state(0);

  /** Settings whose value differs from what was read. */
  get dirty(): Set<string> {
    const out = new Set<string>();
    if (!this.view || !this.base) return out;
    for (const g of this.view.groups) for (const i of g.items) if (this.baseValues[i.id] !== undefined && this.baseValues[i.id] !== i.value) out.add(i.id);
    if (!out.size && !same(this.base, this.record)) out.add("other");
    return out;
  }

  /** A file opened before any read: none of it is on a radio yet, as far as Console knows. */
  get fileOnly(): boolean {
    return !!this.base && !this.baseFromRadio;
  }

  /** The unwritten changes: the settings edited, and a file opened before any read as one more. */
  get pending(): number {
    return this.dirty.size + (this.fileOnly ? 1 : 0);
  }

  /** The changes in words, for the status line. */
  get pendingText(): string {
    const n = this.dirty.size;
    const changed = n ? `${n} ${n === 1 ? "setting" : "settings"} changed` : "";
    return this.fileOnly ? `the file${changed && ` and ${changed}`}` : changed;
  }

  /** What is kept for the next visit, never the PIN lock (it stays the radio's own). */
  snapshot(): KeptEdits | null {
    if (!this.base || !this.record) return null;
    return {
      base: withoutPin(this.base),
      baseExtras: this.baseExtras,
      record: withoutPin(this.record),
      extras: this.extras,
      fromRadio: this.baseFromRadio,
      whole: this.whole,
      source: this.source,
      at: Date.now(),
      model: this.model,
      baseModel: this.baseModel,
      moved: this.moved,
    };
  }

  resume(k: KeptEdits) {
    this.took(k.base, k.baseExtras, `Restored from your last visit (${new Date(k.at).toLocaleString()})${k.whole ? `: ${k.source.replace(/^Restored from your last visit \([^)]*\): /, "")}` : ""}`, k.fromRadio);
    this.show(k.record, k.extras);
    this.whole = k.whole;
    this.keepPin = true;
    this.model = k.model ?? "";
    this.baseModel = k.baseModel ?? "";
    this.moved = k.moved ?? null;
  }

  private show(record: Uint8Array, extras: Extras) {
    this.record = record;
    this.extras = extras;
    this.view = settingsView(record, extras);
  }

  private values(v: SettingsView): Record<string, string> {
    return Object.fromEntries(v.groups.flatMap((g) => g.items.map((i) => [i.id, i.value])));
  }

  /** The settings record from the radio (READ what 1, in parts) and the terminal-backed values (its dump). */
  async readRadio(): Promise<{ record: Uint8Array; extras: Extras }> {
    const link = radio.connectedLink;
    if (!link) throw new Error("Connect to a radio first.");
    radio.busy = this.busy = "Reading settings";
    try {
      const r = await link.readRecord(P.what.SETTINGS, 0);
      if (!r) throw new Error("The radio has no settings record.");
      return { record: r, extras: await readExtras(link) };
    } finally {
      radio.busy = this.busy = "";
    }
  }

  private took(r: Uint8Array, extras: Extras, source: string, fromRadio = true) {
    this.base = r;
    this.baseFromRadio = fromRadio;
    this.whole = false;
    this.radioOnly = [];
    this.model = this.baseModel = fromRadio ? (radio.model?.slug ?? "") : "";
    this.moved = null;
    this.baseExtras = extras;
    this.show(r, extras);
    this.baseValues = this.values(this.view!);
    this.refused = {};
    this.source = source;
  }

  async read() {
    this.error = "";
    try {
      const { record, extras } = await this.readRadio();
      this.took(record, extras, `Read from ${radio.label} at ${new Date().toLocaleTimeString()}`);
      this.keepPin = false;
    } catch (e) {
      this.error = (e as Error).message;
    }
  }

  /** One setting changed (as the radio's menu would); a refusal is kept beside the setting. */
  change(id: string, value: string) {
    if (!this.record) return;
    const refused = { ...this.refused };
    delete refused[id];
    try {
      const e = settingsSet(this.record, this.extras, id, value);
      this.show(e.record, e.extras);
    } catch (e) {
      refused[id] = (e as Error).message;
      this.view = settingsView(this.record, this.extras); // the control back to what the record holds
    }
    this.refused = refused;
  }

  revert() {
    if (!this.base) return;
    // A file opened before any read: undone, there is nothing left (the page reads the radio again).
    if (this.fileOnly) {
      this.base = this.record = this.view = null;
      this.baseExtras = this.extras = {};
      this.baseValues = {};
      this.whole = false;
      this.keepPin = false;
      this.radioOnly = [];
      this.model = "";
      this.moved = null;
      this.refused = {};
      this.source = "";
      return;
    }
    this.show(this.base, this.baseExtras);
    this.whole = false;
    this.radioOnly = [];
    this.model = this.baseModel;
    this.moved = null;
    this.refused = {};
    this.source = "Edits undone: as read";
  }

  /** LINK-21.2: a fresh read, kept in memory as the write's backup (a .ferrite's settings part); no file. */
  async backupRadio(): Promise<{ record: Uint8Array; extras: Extras; kept: Kept }> {
    const { record, extras } = await this.readRadio();
    const kept = prewrite.keep("settings", { settings: settingsCodeplugPart(record, extras, new Date().toISOString(), partRadio()) }, radio.label);
    return { record, extras, kept };
  }

  /** A backup file (or a codeplug's settings.json) into the editor as unwritten changes (Write then shows the diff to
   * the radio and restores it): true when loaded. A value the file lacks (a file from before it) stays as read. `model`:
   * the radio it came from (else as the file says). */
  loadFile(text: string, name: string, codeplug = false, model = partModel(text)): boolean {
    this.error = "";
    try {
      const r = settingsRestore(text);
      let rec = new Uint8Array(r.record);
      // A codeplug has no PIN lock: the radio's own (as read) stays, and the write takes it from its fresh read.
      if (codeplug && this.base) rec = settingsKeepPin(rec, this.base);
      let extras = { ...this.extras, ...r.extras };
      // Another radio's file onto the one read: what only one of the two has stays as this one has it.
      let moved: Moved | null = null;
      if (this.base && this.baseFromRadio && this.baseModel === coreSlug() && model && model !== this.baseModel) {
        const f = settingsMoved(rec, extras, this.base, this.baseExtras, true);
        ({ record: rec, extras } = f);
        moved = { from: model, left: f.left };
      }
      // LINK-26: what only the radio changes (region, Extend TX, PIN, setup, ports) stays the radio's, as its menu
      // here can't change it either; the write takes it again from its fresh read.
      let kept: string[] = [];
      if (this.base) ({ record: rec, kept } = settingsKeepRadioOnly(rec, extras, this.base));
      if (!this.base) this.took(rec, extras, "", false);
      else this.show(rec, extras);
      this.radioOnly = kept;
      this.moved = moved;
      this.model = moved ? this.baseModel : model;
      this.whole = true;
      this.source = `Loaded ${name} (saved ${r.saved}${r.radio.callsign ? `, ${r.radio.callsign}` : ""})${kept.length ? `; as the radio has ${kept.length === 1 ? "it" : "them"} (changed only on the radio): ${kept.join(", ")}` : ""}`;
      this.keepPin = codeplug;
      return true;
    } catch (e) {
      this.error = `${name}: ${(e as Error).message}`;
      return false;
    }
  }

  /** Step 1: a fresh read kept as the backup (LINK-21.2); the edits put on it (LINK-21.1: only the fields edited since the
   * read; what the radio changed meanwhile stays, and the dialog lists it); then the diff (and ferrite's dry run). */
  async startWrite() {
    if (!this.record) return;
    this.error = "";
    this.write = { step: "backup" };
    try {
      const { record: fresh, extras, kept } = await this.backupRadio();
      if (this.keepPin) this.show(settingsKeepPin(this.record, fresh), this.extras);
      let m: Merged =
        this.base && this.baseFromRadio
          ? settingsMerge(this.base, this.baseExtras, this.record!, this.extras, fresh, extras, this.whole)
          : { record: this.record!, extras: this.extras, radio: [], overridden: [] };
      // Another radio's (edits on its settings, or its file opened before this one was read): fitted to this one.
      let moved = this.moved;
      const here = radio.model?.slug;
      if (this.model && here && this.model !== here) {
        const f = settingsMoved(m.record, m.extras, fresh, extras, this.whole);
        moved = { from: this.model, left: f.left };
        m = { ...m, record: f.record, extras: f.extras, overridden: m.overridden.filter((c) => !f.left.includes(`${c.path} ${c.name}`)) };
      }
      let radioOnly: string[] = [];
      if (this.whole) {
        const k = settingsKeepRadioOnly(m.record, m.extras, fresh);
        m = { ...m, record: k.record };
        radioOnly = [...new Set([...this.radioOnly, ...k.kept])];
      }
      const plan = settingsPlan(fresh, extras, m.record, m.extras);
      this.write = reviewStep(plan, fresh, kept, m, this.whole, radioOnly, moved);
    } catch (e) {
      this.write = null;
      this.error = backupFailed(e);
    }
  }

  /** Step 2, on confirm: the write session (BEGIN, WRITE parts, END) and the `set` lines, then a read back to check. */
  async commitWrite() {
    const w = this.write;
    const link = radio.connectedLink;
    if (!w || w.step !== "review" || !link || w.plan.problems.length || !(w.plan.ops.length || w.plan.cmds.length)) return;
    const plan = w.plan;
    const want = w.want;
    const wantEx = w.wantEx;
    const kept = w.kept;
    this.write = { step: "writing", plan };
    let error = "";
    radio.busy = this.busy = "Writing settings";
    try {
      if (plan.ops.length) await link.writeSession(new Uint8Array(plan.begin), plan.ops, () => {});
      error = await sendCmds(link, plan.cmds);
    } catch (e) {
      error = e instanceof WriteError ? e.reason.message : (e as Error).message;
    } finally {
      radio.busy = this.busy = "";
    }
    let verified = false;
    try {
      const back = await this.readRadio();
      verified = !error && same(back.record, want) && !settingsPlan(back.record, back.extras, want, wantEx).changes.length;
      // A failed write leaves `base` the editor's read: the next write merges the same edits onto the radio again.
      if (!error) this.took(back.record, back.extras, `Written to ${radio.label} and read back at ${new Date().toLocaleTimeString()}`);
    } catch (e) {
      error ||= `the read back failed: ${(e as Error).message}`;
    }
    await radio.refreshInfo(); // the callsign (console#281)
    this.write = { step: "done", plan, verified, error, kept };
  }

  closeWrite() {
    this.write = null;
  }

  /** The radio's record length is this Console's (else the record isn't written: LINK-21). */
  get lengthOk() {
    return !this.base || this.base.length === settingsLen();
  }

  /** LINK-21: why Write is off when the lengths differ, and what to do; "" when they match. */
  get lengthNote() {
    return this.base ? lengthNote(this.base.length, settingsLen()) : "";
  }
}

export const settings = new RadioSettings();
keepEdits(settings, "settings");

