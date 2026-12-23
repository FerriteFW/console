// Which satellites go on the radio (SAT-21, SAT-26, SAT-27; decision 485), with no Svelte or core so
// tests/unit/satpicks.test.ts runs it under Node. The radio keeps 32 (SAT-2).
//
// - The list: data.ferritefw.dev's satellites in the file's order, a custom one with the same catalogue number in its
//   place, then the other custom ones in the order added.
// - Picks: null until the owner changes one (the default: every custom satellite, then the two-way ones, so a new
//   two-way satellite in the file is picked by itself), then the ids the owner picked. Ids no longer listed drop out.

/** What the picks need of a satellite (a SatRow has it). */
export type PickSat = { id: number; status: string; tps: { up: number; kind: string }[] };

/** SAT-14.1: the SSTV bits of a record's flags byte (the link record's byte 1: transponder k at bit 2 + k). */
export const SSTV_BITS = 0x7c;

/**
 * SAT-26, SAT-21: a custom satellite's record as typed, with the starting flags the radio held for it (byte 1's other
 * bits: half duplex, Doppler on one side); its SSTV bits stay as typed (SAT-14.1, console#241).
 */
export function keepStarting(record: ArrayLike<number>, held: ArrayLike<number> | undefined): Uint8Array {
  const rec = new Uint8Array(record);
  if (held) rec[1] = (held[1] & ~SSTV_BITS) | (rec[1] & SSTV_BITS);
  return rec;
}

/** Two-way: a transponder with an uplink that isn't a beacon (the radio can transmit to it). */
export const twoWay = (s: PickSat) => s.tps.some((t) => t.up > 0 && t.kind !== "Beacon");

/** SAT-26: a satellite record that looks like one added in a Console rather than the list's own (core/src/sats.rs
 *  `owners`): status unknown, as Console writes its own, and another name than the list's. */
export const looksOwn = (s: PickSat & { short: string }, listed: { short: string }) => s.status === "unknown" && s.short !== listed.short;

/** The file's satellites with the custom ones: a custom one takes the place of the file's with its number. Then the
 *  ones taken from a .ferrite (`opened`, console#253) that neither has, or that look like someone's own version. */
export function merged<T extends PickSat & { short: string }>(file: T[], custom: T[], opened: T[] = []): T[] {
  const mine = new Map(custom.map((c) => [c.id, c]));
  const theirs = new Map(opened.map((c) => [c.id, c]));
  const out = file.map((s) => {
    const o = theirs.get(s.id);
    return mine.get(s.id) ?? (o && looksOwn(o, s) ? o : s);
  });
  const have = new Set([...file, ...custom].map((s) => s.id));
  return [...out, ...custom.filter((c) => !file.some((s) => s.id === c.id)), ...opened.filter((c) => !have.has(c.id))];
}

/**
 * The default picks: every custom satellite, then the two-way ones in the list's order; past `max`, the custom ones
 * first, then active before the rest and voice before APRS (as Console 0.9.8 cut the list).
 */
export function defaults(list: PickSat[], customIds: Set<number>, max: number): number[] {
  const rank = (s: PickSat) =>
    (customIds.has(s.id) ? 0 : 4) + (s.status === "active" ? 0 : 2) + (s.tps.some((t) => t.kind === "Voice") ? 0 : 1);
  return list
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => customIds.has(s.id) || twoWay(s))
    .sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i)
    .slice(0, max)
    .map((x) => x.s.id);
}

/** The picked ids, in the list's order: the default while `stored` is null, else the stored ones still listed. */
export function picked(list: PickSat[], customIds: Set<number>, stored: number[] | null, max: number): number[] {
  const want = new Set(stored ?? defaults(list, customIds, max));
  return list.filter((s) => want.has(s.id)).map((s) => s.id).slice(0, max);
}

/**
 * A tick changed: the new picks (from then on stored), or why not: past `max` is refused (the radio keeps 32;
 * untick one first). `name` for the message; `others` more satellites stay on the radio (console#259).
 */
export function toggle(
  list: PickSat[],
  customIds: Set<number>,
  stored: number[] | null,
  id: number,
  on: boolean,
  max: number,
  name = "it",
  others = 0,
): { picks: number[] } | { refused: string } {
  const now = picked(list, customIds, stored, max);
  if (on === now.includes(id)) return { picks: now };
  if (!on) return { picks: now.filter((x) => x !== id) };
  const n = now.length + others;
  if (n >= max) return { refused: `The radio keeps ${max} satellites and ${n} are picked: untick one before picking ${name}.` };
  const want = new Set([...now, id]);
  return { picks: list.filter((s) => want.has(s.id)).map((s) => s.id) };
}
