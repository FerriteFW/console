// src/lib/chansort.ts (console#120): the Channels list sorted for viewing only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sortChannels, sortKey } from "../../src/lib/chansort.ts";
import type { Channel } from "../../src/lib/core.ts";

const ch = (number: number, name: string, rx: string, zone: number | null) => ({ number, name, rx, zone }) as Channel;
const list = [ch(1, "Calling", "146.52000", 1), ch(2, "", "446.00625", null), ch(3, "airport", "119.55000", 0), ch(7, "Repeater 10", "145.27000", 1), ch(9, "repeater 9", "145.27000", null), ch(12, "Bravo", "27.18500", 0)];
const nums = (l: Channel[]) => l.map((c) => c.number);

test("by number: the radio's order", () => {
  assert.deepEqual(nums(sortChannels([...list].reverse(), "number")), [1, 2, 3, 7, 9, 12]);
});

test("by name: alphabetical, any case, numbers in names in order; unnamed last", () => {
  assert.deepEqual(nums(sortChannels(list, "name")), [3, 12, 1, 9, 7, 2]);
});

test("by zone: in zone order, then by number; no zone last", () => {
  assert.deepEqual(nums(sortChannels(list, "zone")), [3, 12, 1, 7, 2, 9]);
});

test("by frequency: lowest first; the same frequency by number", () => {
  assert.deepEqual(nums(sortChannels(list, "rx")), [12, 3, 7, 9, 1, 2]);
});

test("view only: the table's own array and numbers are left alone", () => {
  const before = JSON.stringify(list);
  sortChannels(list, "name");
  assert.equal(JSON.stringify(list), before);
});

test("a kept choice: unknown words fall back to number", () => {
  assert.equal(sortKey("name"), "name");
  assert.equal(sortKey("rx"), "rx");
  assert.equal(sortKey(null), "number");
  assert.equal(sortKey("power"), "number");
});
