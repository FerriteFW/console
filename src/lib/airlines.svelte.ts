// The radio's airline table (ferrite ACARS-6.1, decision 495): every Ferrite update carries one, and this refreshes
// it between releases from data.ferritefw.dev's list (airlines/airlines.csv, through sitedata.ts, kept for offline
// use). The core packs the list with ferrite's own packer (core/src/airlines.rs) and plans its writes as an update's
// part (erased, programmed, read back by CRC, then the layout stamp: the radio restarts); parts.ts writes them over
// the cable, as Firmware › Update writes its parts. The radio's table is read raw (its header, then the rows' CRC),
// on either port.
import { airlinesHeader, FfwFile, loadCore, type AirlineTable } from "./core";
import { writeParts } from "./parts";
import { radio } from "./radio.svelte";
import { sites } from "./sites.svelte";

/** layout.rs AIRLINES: where the table starts on the radio's SPI flash. */
const AIRLINES_AT = 0x0c0000;

class Airlines {
  /** The radio's table: undefined before a read, null when it has none (or a damaged one). */
  radioTable = $state<AirlineTable | null | undefined>(undefined);
  /** The latest list, packed: null until it loads. */
  latest = $state<AirlineTable | null>(null);
  /** The list came from the cache (no network). */
  latestKept = $state(false);
  error = $state("");
  /** "" when idle; else what's happening. */
  busy = $state("");
  private csv = "";

  /** The radio's table is the latest list's (same rows, same CRC). */
  get same(): boolean {
    return !!this.latest && !!this.radioTable && this.latest.rows === this.radioTable.rows && this.latest.crc >>> 0 === this.radioTable.crc >>> 0;
  }

  /** Both sides: the list (once) and the radio's table (each time). */
  async refresh() {
    if (this.busy) return;
    this.error = "";
    this.busy = "Reading the airline tables…";
    try {
      if (!this.latest) await this.loadLatest();
      await this.readRadio();
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.busy = "";
    }
  }

  private async loadLatest() {
    await loadCore();
    let got: { text: string; kept: boolean };
    try {
      got = await sites.client.airlines();
    } catch (e) {
      throw new Error(`The airline list didn't load: ${(e as Error).message}`);
    }
    const f = FfwFile.airlines(got.text);
    try {
      this.latest = airlinesHeader(f.head(16));
    } finally {
      f.free();
    }
    this.csv = got.text;
    this.latestKept = got.kept;
  }

  private async readRadio() {
    const link = radio.connectedLink;
    if (!link) {
      this.radioTable = undefined;
      return;
    }
    let t = airlinesHeader(await link.dataRead(AIRLINES_AT, 16));
    if (t && (await link.dataCrc(t.rows_at, t.rows_len)) >>> 0 !== t.crc >>> 0) t = null; // damaged: as none
    this.radioTable = t;
  }

  /** Writes the latest list to the radio over the cable; the radio restarts with it, then is read again. */
  async update() {
    if (this.busy || !this.csv) return;
    this.error = "";
    const f = FfwFile.airlines(this.csv);
    const got = radio.takeForUpdate();
    if (!got) {
      f.free();
      this.error = "Connect the radio by its cable to write the airline table.";
      return;
    }
    try {
      this.busy = "Writing the airline table…";
      await writeParts(got.t, got.link, f, (m) => (this.busy = m.replace(/^Writing airlines\.bin$/, "Writing the airline table…")), () => {
        if (!radio.holds(got.t)) throw new Error("The cable went away while the airline table was written: write it again.");
      });
    } catch (e) {
      this.error = `The airline table didn't go in (${(e as Error).message}). The radio shows flight codes without it: write it again.`;
    } finally {
      f.free();
      await radio.handBack(got.t);
      this.busy = "";
    }
    if (!this.error) await this.refresh();
  }
}

export const airlines = new Airlines();
