// src/lib/chirpzone.ts: a CHIRP import's channels that name no zone go in the zone CHIRP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { commentZones, intoChirpZone } from "../../src/lib/chirpzone.ts";

const nz = (n: number, name: string) => ({ number: n, name });
const ch = (zone: number | null) => ({ zone });

test("chirp zone: a new one after the table's, for the channels that named none", () => {
  const r = intoChirpZone([nz(1, "Local"), nz(2, "Repeaters")], [ch(null), ch(1), ch(null)], 512, nz);
  assert.deepEqual(r.zones.map((z) => z.name), ["Local", "Repeaters", "CHIRP"]);
  assert.deepEqual(r.channels.map((c) => c.zone), [2, 1, 2]);
});

test("chirp zone: the table's own when it has one (any case), and nothing when every channel named a zone", () => {
  const r = intoChirpZone([nz(1, "chirp ")], [ch(null)], 512, nz);
  assert.equal(r.zones.length, 1);
  assert.deepEqual(r.channels.map((c) => c.zone), [0]);
  const z = [nz(1, "Local")];
  const same = intoChirpZone(z, [ch(0)], 512, nz);
  assert.equal(same.zones, z);
});

test("chirp zone: no room for another zone: they stay in none", () => {
  const r = intoChirpZone([nz(1, "A")], [ch(null)], 1, nz);
  assert.deepEqual(r.channels.map((c) => c.zone), [null]);
});

test("chirp zone: a merge keeps a channel's own zone, no zone included; only new channels go in CHIRP", () => {
  const ch2 = (number: number, zone: number | null) => ({ number, zone });
  const kept = new Map<number, number | null>([
    [1, null],
    [2, 0],
  ]);
  const r = intoChirpZone([nz(1, "Local")], [ch2(1, null), ch2(2, null), ch2(3, null)], 512, nz, kept);
  assert.deepEqual(
    r.channels.map((c) => c.zone),
    [null, 0, 1],
  );
  assert.deepEqual(r.zones.map((z) => z.name), ["Local", "CHIRP"]);
  // Every channel already in the table: no CHIRP zone is made (an export and import changes nothing)
  const same = intoChirpZone([nz(1, "Local")], [ch2(1, null), ch2(2, null)], 512, nz, kept);
  assert.deepEqual(same.zones.map((z) => z.name), ["Local"]);
  assert.deepEqual(
    same.channels.map((c) => c.zone),
    [null, 0],
  );
});

test("zones from Comment (console#292): made in the file's order after the table's, the table's own used in any case", () => {
  const c = (number: number, zone: number | null = null) => ({ number, zone });
  const names = { 1: "Discone Test", 2: "Hills", 3: "discone test", 4: "LOCAL" };
  const r = commentZones([nz(1, "Local")], [c(1), c(2), c(3), c(4), c(5), c(6, 0)], names, 512, nz);
  assert.deepEqual(r.zones, [nz(1, "Local"), nz(2, "Discone Test"), nz(3, "Hills")]);
  assert.deepEqual(r.channels.map((x) => x.zone), [1, 2, 1, 0, null, 0]);
  assert.deepEqual([r.made, r.left], [["Discone Test", "Hills"], []]);
  // Only what names nothing is left for the zone CHIRP
  const z = intoChirpZone(r.zones, r.channels, 512, nz);
  assert.deepEqual([z.zones.at(-1)!.name, z.channels[4].zone], ["CHIRP", 3]);
});

test("zones from Comment: no room for them all: the first ones made, the rest said, their channels in no zone", () => {
  const ch3 = [1, 2, 3, 4].map((number) => ({ number, zone: null as number | null }));
  const r = commentZones([nz(1, "Local")], ch3, { 1: "A", 2: "B", 3: "C", 4: "b" }, 2, nz);
  assert.deepEqual(r.zones.map((z) => z.name), ["Local", "A"]);
  assert.deepEqual(r.channels.map((x) => x.zone), [1, null, null, null]);
  assert.deepEqual(r.left, ["B", "C"]);
});
