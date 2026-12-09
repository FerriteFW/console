// console#120: the Channels list sorted for viewing only, by number (the radio's order), name, zone or frequency.
// Nothing is renumbered or written: a channel keeps its number and the radio its order.
import type { Channel } from "./core";

export type SortKey = "number" | "name" | "zone" | "rx";
export const SORTS: { key: SortKey; label: string }[] = [
  { key: "number", label: "Sort by number" },
  { key: "name", label: "Sort by name" },
  { key: "zone", label: "Sort by zone" },
  { key: "rx", label: "Sort by frequency" },
];
export const sortKey = (v: string | null): SortKey => (SORTS.some((s) => s.key === v) ? (v as SortKey) : "number");

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** `list` in `key`'s order, a new array (the table is left alone). Ties, and what has no name, zone or frequency to
 *  sort by (at the end), go in number order. */
export function sortChannels(list: readonly Channel[], key: SortKey): Channel[] {
  const out = [...list];
  const num = (a: Channel, b: Channel) => a.number - b.number;
  const last = (x: boolean, y: boolean) => (x === y ? 0 : x ? 1 : -1);
  const mhz = (c: Channel) => {
    const f = parseFloat(c.rx);
    return Number.isFinite(f) ? f : Infinity;
  };
  const cmp: Record<SortKey, (a: Channel, b: Channel) => number> = {
    number: num,
    name: (a, b) => last(!a.name.trim(), !b.name.trim()) || byName.compare(a.name.trim(), b.name.trim()) || num(a, b),
    zone: (a, b) => last(a.zone === null, b.zone === null) || (a.zone ?? 0) - (b.zone ?? 0) || num(a, b),
    rx: (a, b) => mhz(a) - mhz(b) || num(a, b),
  };
  return out.sort(cmp[key]);
}
