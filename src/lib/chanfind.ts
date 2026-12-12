// The Channels list's Find box: words, and filters with a prefix. A plain word matches the name (anywhere), the
// channel number exactly or the start of the RX frequency. A prefix narrows by one field: mode:nfm, power:low,
// tone:100 (either tone; tone:none for neither), zone:3, zone:repeaters (the zone's name), zone:none, band:vhf,
// skip:on / skip:off. "#12" is channel 12 only. Every word and filter must match. Nothing is changed: it only
// chooses the rows shown.
import type { Channel, Zone } from "./core";

export type Term = { field: "text" | "number" | "mode" | "power" | "tone" | "zone" | "band" | "skip"; value: string };

const FIELDS: Record<string, Term["field"]> = {
  mode: "mode",
  power: "power",
  pwr: "power",
  tone: "tone",
  zone: "zone",
  band: "band",
  skip: "skip",
};

/** The bands `band:` knows, in MHz (lowest inclusive, highest exclusive). */
export const BANDS: Record<string, [number, number]> = {
  hf: [1.8, 30],
  cb: [26.965, 27.41],
  "10m": [28, 29.7],
  "6m": [50, 54],
  air: [108, 137],
  vhf: [136, 174],
  "2m": [144, 148],
  "1.25m": [222, 225],
  uhf: [400, 520],
  "70cm": [420, 450],
};

export const FIND_HELP =
  "Words match the name, a channel number or the start of a frequency. Narrow with mode:nfm, power:low, tone:100 " +
  "(tone:none), zone:3, zone:<name>, zone:none, band:vhf (hf, cb, 10m, 6m, air, 2m, 1.25m, uhf, 70cm) or skip:on. " +
  "#12 is channel 12.";

export function parseFind(q: string): Term[] {
  return q
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      if (/^#\d+$/.test(w)) return { field: "number", value: w.slice(1) };
      const colon = w.indexOf(":");
      if (colon > 0) {
        const f = FIELDS[w.slice(0, colon)];
        if (f) return { field: f, value: w.slice(colon + 1) };
      }
      return { field: "text", value: w };
    });
}

const toneOff = (t: string) => !t.trim() || /^(off|none|-)$/i.test(t.trim());

/** Whether channel `c` matches every term (`zones` for zone names). */
export function matchesFind(c: Channel, terms: readonly Term[], zones: readonly Zone[] = []): boolean {
  return terms.every((t) => {
    const v = t.value;
    switch (t.field) {
      case "text":
        return c.name.toLowerCase().includes(v) || String(c.number) === v || c.rx.startsWith(v);
      case "number":
        return String(c.number) === v;
      case "mode":
        return !v || c.mode.toLowerCase() === v;
      case "power":
        return !v || c.power.toLowerCase().startsWith(v);
      case "tone":
        if (v === "none" || v === "off") return toneOff(c.rx_tone) && toneOff(c.tx_tone);
        return !v || c.rx_tone.toLowerCase().includes(v) || c.tx_tone.toLowerCase().includes(v);
      case "zone": {
        if (v === "none") return c.zone === null;
        if (c.zone === null) return false;
        // zone numbers as shown (1 up); the stored zone is 0 up
        if (/^\d+$/.test(v)) return c.zone + 1 === Number(v);
        const z = zones.find((z) => z.number === (c.zone ?? -1) + 1);
        return !!z && z.name.toLowerCase().includes(v);
      }
      case "band": {
        const b = BANDS[v];
        const f = parseFloat(c.rx);
        return !b || (Number.isFinite(f) && f >= b[0] && f < b[1]);
      }
      case "skip":
        return v === "off" || v === "no" ? !c.skip : c.skip;
    }
  });
}
