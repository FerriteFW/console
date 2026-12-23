// src/lib/chanmerge.ts (console#254): the table's edits on the radio's channels as they are now; conflicts where both
// changed the same channel; no merge where the zones can't be told apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { changedSince, mergeSets } from "../../src/lib/chanmerge.ts";
import type { Channel, ChannelSet, Zone } from "../../src/lib/core.ts";

const ch = (number: number, name = `C${number}`, zone: number | null = null) => ({ number, name, zone }) as unknown as Channel;
const zone = (number: number, name: string) => ({ number, name }) as unknown as Zone;
const set = (channels: Channel[], zones: Zone[] = []): ChannelSet => ({ zones, channels });
const names = (s: ChannelSet) => s.channels.map((c) => `${c.number} ${c.name}`);

test("one side's changes each: both are in, and the radio's are named", () => {
  const base = set([ch(1), ch(2), ch(3), ch(4)]);
  const table = set([ch(1, "MINE"), ch(2), ch(3), ch(6, "NEW HERE")]); // 4 deleted here
  const now = set([ch(1), ch(2, "RADIO"), ch(4), ch(5, "NEW THERE")]); // 3 deleted there
  const m = mergeSets(base, table, now)!;
  assert.deepEqual(names(m.set), ["1 MINE", "2 RADIO", "5 NEW THERE", "6 NEW HERE"]);
  assert.deepEqual(m.kept.map((k) => `${k.number} ${k.name} ${k.how}`), ["2 RADIO changed", "3 C3 deleted", "5 NEW THERE added"]);
  assert.deepEqual(m.conflicts, []);
});

test("both changed one: a conflict, settled either way; the same change on both is none", () => {
  const base = set([ch(1), ch(2), ch(3)]);
  const table = set([ch(1, "MINE"), ch(2, "SAME"), ch(4, "HERE")]);
  const now = set([ch(1, "THERE"), ch(2, "SAME"), ch(3, "EDITED"), ch(4, "THERE")]);
  const m = mergeSets(base, table, now)!;
  assert.deepEqual(m.conflicts.map((c) => `${c.number} ${c.here}/${c.there}`), ["1 changed/changed", "3 deleted/changed", "4 added/added"]);
  assert.deepEqual(names(m.set), ["1 THERE", "2 SAME", "3 EDITED", "4 THERE"]);
  assert.deepEqual(names(mergeSets(base, table, now, "mine")!.set), ["1 MINE", "2 SAME", "4 HERE"]);
});

test("a key order or nothing changed is no change", () => {
  const base = set([ch(1)]);
  const now = set([{ zone: null, name: "C1", number: 1 } as unknown as Channel]);
  const m = mergeSets(base, set([ch(1, "MINE")]), now)!;
  assert.deepEqual([m.kept, m.conflicts, names(m.set)], [[], [], ["1 MINE"]]);
});

test("zones: one side's additions at the end merge; a zone deleted or renamed under the other side's channels doesn't", () => {
  const [a, b, c] = [zone(1, "A"), zone(2, "B"), zone(3, "C")];
  const base = set([ch(1, "C1", 0), ch(2, "C2", 1)], [a, b]);
  // the radio added a zone with a channel in it
  const more = set([...base.channels, ch(3, "C3", 2)], [a, b, c]);
  const m = mergeSets(base, set([ch(1, "MINE", 0), ch(2, "C2", 1)], [a, b]), more)!;
  assert.deepEqual([m.set.zones, m.keptZones, names(m.set)], [[a, b, c], ["C"], ["1 MINE", "2 C2", "3 C3"]]);
  // the radio deleted zone A: its channels moved up a place, so an edit here in "zone 2" means another zone
  const less = set([ch(2, "C2", 0)], [zone(1, "B")]);
  assert.equal(mergeSets(base, set([ch(1, "C1", 0), ch(2, "MINE", 1)], [a, b]), less), null);
  // zone A deleted here, a channel added in a zone on the radio
  assert.equal(mergeSets(base, less, set([...base.channels, ch(3, "C3", 1)], [a, b])), null);
  // ... but one with no zone is safe
  assert.deepEqual(names(mergeSets(base, less, set([...base.channels, ch(3)], [a, b]))!.set), ["2 C2", "3 C3"]);
  // both sides changed the zones
  assert.equal(mergeSets(base, set(base.channels, [a, b, c]), set(base.channels, [a, b, zone(3, "D")])), null);
});

test("what a whole write undoes: the radio's changes since the read, or everything it holds when nothing was read", () => {
  const base = set([ch(1), ch(2)], [zone(1, "A")]);
  const now = set([ch(1), ch(2, "RADIO"), ch(5)], [zone(1, "Z")]);
  const changes = [
    { what: "channel", kind: "changed", number: 1 },
    { what: "channel", kind: "changed", number: 2 },
    { what: "channel", kind: "deleted", number: 5 },
    { what: "channel", kind: "added", number: 9 },
    { what: "zone", kind: "changed", number: 1 },
  ];
  assert.deepEqual(changedSince(changes, base, now), [changes[1], changes[2], changes[4]]);
  assert.deepEqual(changedSince(changes, null, now), [changes[0], changes[1], changes[2], changes[4]]);
});
