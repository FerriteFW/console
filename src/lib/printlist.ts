// The printed channel list (console#243, #49): the table's channels grouped by zone, one compact table per zone, for
// the field or the go-bag. Pure, so it is tested on its own; the print view (components/PrintDialog.svelte) draws it.

type Ch = {
  number: number;
  name: string;
  rx: string;
  mode: string;
  rx_tone: string;
  tx_tone: string;
  power: string;
  zone: number | null;
};
type Zn = { number: number; name: string };
/** A channel's TX and shift as Console shows them (core.ts `channelTx`: the shift empty for simplex or a split). */
export type TxOf<C> = (c: C) => { tx: string; shift: string };

/** A zone on the picker and the page: its index (as a channel's `zone`), or "none" for channels in no zone. */
export type ZoneKey = number | "none";
export type PrintRow = { number: number; name: string; rx: string; tx: string; tone: string; mode: string; power: string };
export type PrintGroup = { key: ZoneKey; title: string; rows: PrintRow[] };
/** A zone as the picker lists it, with how many channels it holds. */
export type ZoneChoice = { key: ZoneKey; label: string; count: number };

/** MHz as printed: at least three decimals, the trailing zeros past them dropped ("146.52000" -> "146.520",
 *  "462.56250" -> "462.5625"). Text that isn't a number stays as it is. */
export function mhz(text: string): string {
  const t = text.trim();
  const m = /^(\d+)(?:\.(\d*))?$/.exec(t);
  if (!m) return t;
  let frac = (m[2] ?? "").replace(/0+$/, "");
  if (frac.length < 3) frac = frac.padEnd(3, "0");
  return `${m[1]}.${frac}`;
}

const off = (t: string) => !t.trim() || t.trim().toLowerCase() === "off";

/** The tone both ways in one cell: "" with none, "100.0" when TX and RX share it, "100.0 TX" or "D023N RX" when
 *  only one way has one, "100.0 / D023N" (TX / RX) when they differ. */
export function toneText(tx: string, rx: string): string {
  const t = off(tx) ? "" : tx.trim();
  const r = off(rx) ? "" : rx.trim();
  if (!t && !r) return "";
  if (t === r) return t;
  if (!r) return `${t} TX`;
  if (!t) return `${r} RX`;
  return `${t} / ${r}`;
}

/** The offset or TX cell: the repeater shift ("+600 kHz", "−5 MHz"); a split's own TX frequency; "" for simplex. */
export function txText(rx: string, tx: { tx: string; shift: string }): string {
  if (tx.shift) return tx.shift;
  if (!tx.tx || mhz(tx.tx) === mhz(rx)) return "";
  return mhz(tx.tx);
}

/** The groups to print: the zones picked (`keys`), in zone order, channels in number order within each; then the
 *  channels in no zone (or in a zone the table doesn't have) when "none" is picked. Empty groups are left out. */
export function printGroups<C extends Ch>(set: { zones: Zn[]; channels: C[] }, keys: Iterable<ZoneKey>, txOf: TxOf<C>): PrintGroup[] {
  const want = new Set(keys);
  const byZone = new Map<ZoneKey, C[]>();
  for (const c of set.channels) {
    const k: ZoneKey = c.zone !== null && c.zone >= 0 && c.zone < set.zones.length ? c.zone : "none";
    if (!want.has(k)) continue;
    const list = byZone.get(k) ?? [];
    list.push(c);
    byZone.set(k, list);
  }
  const row = (c: C): PrintRow => {
    let tx = { tx: "", shift: "" };
    try {
      tx = txOf(c);
    } catch {
      // A field that doesn't parse: the cell stays empty.
    }
    return { number: c.number, name: c.name, rx: mhz(c.rx), tx: txText(c.rx, tx), tone: toneText(c.tx_tone, c.rx_tone), mode: c.mode, power: c.power };
  };
  const out: PrintGroup[] = [];
  const order: ZoneKey[] = [...set.zones.map((_, i) => i), "none"];
  for (const k of order) {
    const list = byZone.get(k);
    if (!list?.length) continue;
    list.sort((a, b) => a.number - b.number);
    out.push({ key: k, title: k === "none" ? "No zone" : zoneTitle(set.zones[k]), rows: list.map(row) });
  }
  return out;
}

const zoneTitle = (z: Zn) => (z.name.trim() ? `${z.number} ${z.name.trim()}` : `Zone ${z.number}`);

/** The picker's list: every zone with channels in it, in order, then "No zone" when some channel has none. */
export function zoneChoices(set: { zones: Zn[]; channels: Ch[] }): ZoneChoice[] {
  const n = new Map<ZoneKey, number>();
  for (const c of set.channels) {
    const k: ZoneKey = c.zone !== null && c.zone >= 0 && c.zone < set.zones.length ? c.zone : "none";
    n.set(k, (n.get(k) ?? 0) + 1);
  }
  const out: ZoneChoice[] = set.zones.map((z, i) => ({ key: i as ZoneKey, label: zoneTitle(z), count: n.get(i) ?? 0 })).filter((z) => z.count > 0);
  if (n.get("none")) out.push({ key: "none", label: "No zone", count: n.get("none")! });
  return out;
}
