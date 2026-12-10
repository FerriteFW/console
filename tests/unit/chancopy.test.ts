// src/lib/chancopy.ts: copies of channels (console#206) at the next free number, in their zone while it has room.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyChannels } from "../../src/lib/chancopy.ts";

const ch = (number: number, zone: number | null = null, name = `CH${number}`) => ({ number, zone, name, rx: "146.52", pos: [45.4, -75.7] as [number, number] });

test("a copy goes at the first free number after its source, everything else as it was", () => {
  const table = [ch(1, 0, "Club"), ch(2), ch(3), ch(7)];
  const r = copyChannels([table[0]], [1, 2, 3, 7], 4000, [1], 256);
  assert.deepEqual(r.copies, [{ ...table[0], number: 4 }]);
  assert.equal(r.left, 0);
  assert.equal(r.noZone, 0);
  // A copy, not the same object: editing it leaves the source alone.
  r.copies[0].pos[0] = 0;
  assert.equal(table[0].pos[0], 45.4);
});

test("several copies each take the next free number; none after the source: the first free one before it", () => {
  const r = copyChannels([ch(2), ch(1)], [1, 2, 3], 4000, [], 256);
  assert.deepEqual(r.copies.map((c) => c.number), [4, 5]);
  const end = copyChannels([ch(10)], [1, 2, 9, 10], 10, [], 256);
  assert.deepEqual(end.copies.map((c) => c.number), [3]);
});

test("the radio full: nothing copied, and how many were left out", () => {
  const used = [1, 2, 3, 4];
  const r = copyChannels([ch(1), ch(2)], used, 4, [], 256);
  assert.deepEqual(r.copies, []);
  assert.equal(r.left, 2);
  const one = copyChannels([ch(1), ch(2)], [1, 2, 3], 4, [], 256);
  assert.deepEqual(one.copies.map((c) => c.number), [4]);
  assert.equal(one.left, 1);
});

test("a full zone (CHAN-35): the copy goes in no zone; the zone's room counts the copies already placed", () => {
  const r = copyChannels([ch(1, 0), ch(2, 0), ch(3, 1)], [1, 2, 3], 4000, [2, 1], 3);
  assert.deepEqual(r.copies.map((c) => [c.number, c.zone]), [[4, 0], [5, null], [6, 1]]);
  assert.equal(r.noZone, 1);
});
