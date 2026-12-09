// src/lib/zonedrop.ts (CHAN-12, console#46): a zone deleted, its channels kept in no zone or deleted with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropZone } from "../../src/lib/zonedrop.ts";
import type { Channel, Zone } from "../../src/lib/core.ts";

const zone = (number: number, name: string, pri1: number | null = null, pri2: number | null = null) =>
  ({ number, name, scan_all: false, shown: true, by_distance: false, resume: "Carrier", dwell: "Radio", pri1, pri2 }) as Zone;
const ch = (number: number, zone: number | null) => ({ number, name: `C${number}`, rx: "146.52000", zone }) as Channel;

const zones = [zone(1, "Local", 4), zone(2, "Repeaters", 7, 2), zone(3, "Air", 3)];
const chans = [ch(1, 0), ch(2, 1), ch(3, 1), ch(4, null), ch(5, 2), ch(6, 1)];
const summary = (d: ReturnType<typeof dropZone>) => d.channels.map((c) => [c.number, c.zone]);

test("keeping the channels: they go to no zone, the zones after move up one", () => {
  const d = dropZone(zones, chans, 3, 2, false);
  assert.deepEqual(d.zones.map((z) => [z.number, z.name]), [[1, "Local"], [2, "Air"]]);
  assert.deepEqual(summary(d), [[1, 0], [2, null], [3, null], [4, null], [5, 1], [6, null]]);
  assert.equal(d.gone, 0);
  assert.equal(d.home, 3);
  // Priority channels name channels that stay: unchanged.
  assert.deepEqual(d.zones.map((z) => [z.pri1, z.pri2]), [[4, null], [3, null]]);
});

test("with its channels: they leave the table, and the home and priority channels that named them are cleared", () => {
  const d = dropZone(zones, chans, 3, 2, true);
  assert.equal(d.gone, 3);
  assert.deepEqual(summary(d), [[1, 0], [4, null], [5, 1]]);
  assert.deepEqual(d.zones.map((z) => [z.number, z.name, z.pri1, z.pri2]), [[1, "Local", 4, null], [2, "Air", null, null]]);
  assert.equal(d.home, null);
  // A home channel elsewhere, or not read, stays as it was.
  assert.equal(dropZone(zones, chans, 4, 2, true).home, 4);
  assert.equal(dropZone(zones, chans, undefined, 2, true).home, undefined);
});

test("an empty zone, and the last zone: nothing else changes", () => {
  const d = dropZone([...zones, zone(4, "Empty")], chans, null, 4, true);
  assert.equal(d.gone, 0);
  assert.equal(d.zones.length, 3);
  assert.deepEqual(summary(d), summary({ zones, channels: chans, home: null, gone: 0 }));
  // The input is left alone (the store keeps it for Undo).
  assert.equal(chans[1].zone, 1);
});
