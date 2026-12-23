// A write that keeps what the radio changed (console#254): the table's edits since the read, put on the radio's
// channels as they are now, channel by channel (LINK-21.1's rule for the settings, for channels). No Svelte or core, so
// tests/unit/chanmerge.test.ts runs it under Node.
//
// - Three sets: `base` as read, `table` as edited here, `now` as the radio holds it. A channel only one side changed
//   (added, edited, deleted) is that side's; one both changed the same way is settled; one both changed differently is a
//   conflict, for the owner to settle.
// - Channels name their zone by its place, so the zones must still be the ones both sides mean: only one side changed
//   them, and, when the other side changed channels in them, by adding zones at the end. Anything else (a zone deleted,
//   renamed or moved on one side with the other's channels changed) can't be told apart safely: no merge, and the
//   write asks (`changedSince` names what it would undo).
import type { Channel, ChannelSet, Zone } from "./core";

/** JSON with keys sorted: the core's objects come with keys in either struct or sorted order. */
export const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
export const sameJson = (a: unknown, b: unknown) => canon(a) === canon(b);

/** A channel changed since the read, on the radio or on both sides. */
export type Moved = { number: number; name: string; how: "added" | "changed" | "deleted" };
/** One changed on both sides, differently. */
export type Conflict = { number: number; name: string; here: Moved["how"]; there: Moved["how"] };
export type Merge = {
  set: ChannelSet;
  /** What the radio changed since the read, which the write now keeps. */
  kept: Moved[];
  /** Zones added on the radio since the read. */
  keptZones: string[];
  conflicts: Conflict[];
};

const byNumber = (l: Channel[]) => new Map(l.map((c) => [c.number, c]));
const how = (was: unknown, is: unknown): Moved["how"] => (was === undefined ? "added" : is === undefined ? "deleted" : "changed");
const appended = (was: Zone[], is: Zone[]) => is.length >= was.length && was.every((z, i) => sameJson(z, is[i]));

/** The merge, conflicts settled by `take` ("mine", the table's; else the radio's); null when the zones can't be merged. */
export function mergeSets(base: ChannelSet, table: ChannelSet, now: ChannelSet, take: "mine" | "radio" = "radio"): Merge | null {
  const [b, t, r] = [byNumber(base.channels), byNumber(table.channels), byNumber(now.channels)];
  const mine: number[] = [];
  const theirs: number[] = [];
  for (const n of new Set([...b.keys(), ...t.keys(), ...r.keys()])) {
    if (!sameJson(b.get(n), t.get(n))) mine.push(n);
    if (!sameJson(b.get(n), r.get(n))) theirs.push(n);
  }
  const zonesHere = !sameJson(base.zones, table.zones);
  const zonesThere = !sameJson(base.zones, now.zones);
  // A side's changed channels in a zone name it by its place in that side's list.
  const inZones = (l: number[], side: Map<number, Channel>) => l.some((n) => (side.get(n)?.zone ?? null) !== null);
  if (zonesHere && zonesThere && !sameJson(table.zones, now.zones)) return null;
  if (zonesHere && !appended(base.zones, table.zones) && inZones(theirs, r)) return null;
  if (zonesThere && !appended(base.zones, now.zones) && inZones(mine, t)) return null;
  // Both added the same zones at the end: the same places.

  const out = new Map(r);
  const put = (n: number, c: Channel | undefined) => (c ? out.set(n, c) : out.delete(n));
  const there = new Set(theirs);
  const conflicts: Conflict[] = [];
  for (const n of mine) {
    if (there.has(n) && !sameJson(t.get(n), r.get(n))) {
      conflicts.push({ number: n, name: (t.get(n) ?? r.get(n) ?? b.get(n))!.name, here: how(b.get(n), t.get(n)), there: how(b.get(n), r.get(n)) });
      if (take !== "mine") continue;
    }
    put(n, t.get(n));
  }
  const clash = new Set(conflicts.map((c) => c.number));
  const kept = theirs
    .filter((n) => !clash.has(n) && !sameJson(t.get(n), r.get(n)))
    .sort((x, y) => x - y)
    .map((n) => ({ number: n, name: (r.get(n) ?? b.get(n))!.name, how: how(b.get(n), r.get(n)) }));
  return {
    set: { zones: zonesHere ? table.zones : now.zones, channels: [...out.values()].sort((x, y) => x.number - y.number) },
    kept,
    keptZones: zonesThere && !zonesHere ? now.zones.slice(base.zones.length).map((z) => z.name) : [],
    conflicts: conflicts.sort((x, y) => x.number - y.number),
  };
}

/** What a write of the whole table undoes or replaces on the radio: of `changes` (the write's plan), the ones on
 *  records the radio changed since `base` was read, or every one on something it holds when there is no base for it. */
export function changedSince<C extends { what: string; kind: string; number: number }>(changes: C[], base: ChannelSet | null, now: ChannelSet): C[] {
  if (!base) return changes.filter((c) => c.kind !== "added");
  const [b, r] = [byNumber(base.channels), byNumber(now.channels)];
  return changes.filter((c) =>
    c.what === "channel"
      ? !sameJson(b.get(c.number), r.get(c.number))
      : c.what === "zone"
        ? !sameJson(base.zones[c.number - 1], now.zones[c.number - 1])
        : false,
  );
}
