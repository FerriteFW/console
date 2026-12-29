// Decoders › ACARS's state (ferrite ACARS-13, LINK-77, decision 588; Ferrite 0.9.15): the radio's ACARS list read
// over the link, as Ferrite Pocket reads it. An empty `ACARS` first says whether the radio has it (older firmware
// answers `unknown type`: a note, no error); then the header and every message, newest first, each long text read
// whole in steps (src/lib/acars.ts). While the page is open and the radio has it, SUBSCRIBE's mask 64 brings the
// header as an event when it changes (LINK-46): a new version reads the list again, else only the header is kept
// (listening started or ended, the frequency moved). Read only: ACARS is started and tuned on the radio.
import { readAcars, type AcarsRow } from "./acars";
import { acarsAirlines, acarsHead, acarsMessage, loadCore, type AcarsHead } from "./core";
import { RadioError, type Link } from "./link";
import { radio } from "./radio.svelte";
import { sites } from "./sites.svelte";

const TEXT_ONLY_KEY = "ferrite-console-acars-text-only";

function readTextOnly(): boolean {
  try {
    return localStorage.getItem(TEXT_ONLY_KEY) === "on";
  } catch {
    return false;
  }
}

class AcarsList {
  /** Whether the connected radio has `ACARS`: undefined until asked. */
  supported = $state<boolean | undefined>(undefined);
  head = $state<AcarsHead | null>(null);
  /** The messages, newest first, each with its whole text. */
  rows = $state<AcarsRow[]>([]);
  busy = $state("");
  error = $state("");
  readAt = $state(0);
  /** IATA code -> airline name, from data.ferritefw.dev's list (empty until, or unless, it loads). */
  airlines = $state<Record<string, string>>({});
  #textOnly = $state(readTextOnly());
  private forLink: Link | null = null;
  private reading = false;
  private again = false;
  private users = 0;
  private stopWant: (() => void) | null = null;
  private stopEvents: (() => void) | null = null;
  private airlinesAsked = false;

  /** "Only messages with text" (ACARS-4.2, the radio's ✱): kept on this computer. */
  get textOnly() {
    return this.#textOnly;
  }
  set textOnly(v: boolean) {
    this.#textOnly = v;
    try {
      localStorage.setItem(TEXT_ONLY_KEY, v ? "on" : "off");
    } catch {
      /* this session only */
    }
  }

  /** The page is open: the header's events while it is (once the radio is known to have them). */
  use(): () => void {
    if (this.users++ === 0) {
      this.stopEvents = radio.onAcars((h) => this.onHead(h));
      this.wantEvents();
      void this.loadAirlines();
    }
    return () => {
      if (--this.users === 0) {
        this.stopEvents?.();
        this.stopEvents = null;
        this.stopWant?.();
        this.stopWant = null;
      }
    };
  }

  /** Mask 64 only from a radio that has it: an older one refuses the whole mask (LINK-46). */
  private wantEvents() {
    if (this.users > 0 && this.supported === true && !this.stopWant) this.stopWant = radio.want("acars", 64);
  }

  /** Reads when the radio connected is not the one read (or none was). */
  ensure() {
    const link = radio.connectedLink;
    if (link && this.forLink !== link && !this.reading) void this.refresh();
    if (!link && this.forLink) {
      this.forLink = null;
      this.supported = undefined;
      this.stopWant?.();
      this.stopWant = null;
    }
  }

  /** The header and every message; once at a time (asked again meanwhile, it reads again after). */
  async refresh() {
    const link = radio.connectedLink;
    if (!link) return;
    if (this.reading) {
      this.again = true;
      return;
    }
    if (this.forLink !== link) {
      this.forLink = link;
      this.supported = undefined;
      this.stopWant?.();
      this.stopWant = null;
    }
    this.reading = true;
    this.error = "";
    try {
      for (let tries = 0; tries < 5; tries++) {
        this.again = false;
        this.busy = this.rows.length ? "" : "Reading the ACARS list";
        try {
          const got = await readAcars((i, o) => link.acars(i, o), { head: acarsHead, message: acarsMessage }, this.rows);
          if (radio.connectedLink !== link) return;
          this.head = got.head;
          this.rows = got.rows;
          this.readAt = Date.now();
          this.supported = true;
          this.wantEvents();
        } catch (e) {
          if (radio.connectedLink !== link) return;
          if (e instanceof RadioError && e.status === 2) {
            // firmware before 0.9.15: no ACARS over the link
            this.supported = false;
            this.head = null;
            this.rows = [];
            return;
          }
          if (e instanceof RadioError && e.status === 8) {
            this.again = true; // the list moved while it was read
          } else {
            this.error = `The ACARS list didn't read: ${(e as Error).message}`;
            return;
          }
        }
        if (!this.again) return;
      }
    } finally {
      this.reading = false;
      this.busy = "";
    }
  }

  /** LINK-77: the header's event; a new version (a message heard or repeated, the list cleared) reads the list. */
  private onHead(b: Uint8Array | null) {
    const h = b && acarsHead(b);
    if (h && this.head && h.version === this.head.version) {
      this.head = h;
      return;
    }
    if (this.supported) void this.refresh();
  }

  /** The airline list (ACARS-6.1; cached for offline use), once, to name a flight's airline; none when it fails. */
  private async loadAirlines() {
    if (this.airlinesAsked) return;
    this.airlinesAsked = true;
    try {
      const csv = (await sites.client.airlines()).text;
      await loadCore();
      this.airlines = acarsAirlines(csv);
    } catch {
      this.airlinesAsked = false; // tried again when the page opens next
    }
  }
}

export const acarsList = new AcarsList();
