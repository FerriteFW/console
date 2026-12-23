// Which satellites go on the radio (SAT-27, SAT-26): the default picks, the 32 places, custom satellites in the list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaults, keepStarting, merged, picked, toggle, twoWay, type PickSat } from "../../src/lib/satpicks.ts";

const voice = (id: number, status = "active", short = `S${id}`): PickSat & { short: string } => ({ id, short, status, tps: [{ up: 145_850_000, kind: "Voice" }] });
const listen = (id: number): PickSat & { short: string } => ({ id, short: `S${id}`, status: "active", tps: [{ up: 0, kind: "Beacon" }] });
const aprs = (id: number): PickSat & { short: string } => ({ id, short: `S${id}`, status: "active", tps: [{ up: 145_825_000, kind: "APRS" }] });
const none = new Set<number>();

test("SAT-27: two-way satellites picked to start, receive-only ones off", () => {
  assert.equal(twoWay(voice(1)), true);
  assert.equal(twoWay(aprs(1)), true);
  assert.equal(twoWay(listen(1)), false);
  assert.equal(twoWay({ id: 1, status: "active", tps: [{ up: 145_000_000, kind: "Beacon" }] }), false);
  const list = [voice(1), listen(2), aprs(3), listen(4)];
  assert.deepEqual(picked(list, none, null, 32), [1, 3]);
});

test("SAT-27: a new two-way satellite in the file is picked only while the owner never changed the picks", () => {
  const list = [voice(1), voice(2)];
  const grown = [voice(1), voice(2), voice(5)];
  assert.deepEqual(picked(grown, none, null, 32), [1, 2, 5], "the default follows the file");
  const r = toggle(list, none, null, 2, false, 32);
  assert.ok("picks" in r);
  assert.deepEqual(r.picks, [1]);
  assert.deepEqual(picked(grown, none, r.picks, 32), [1], "changed once: the new one stays off");
});

test("SAT-27: picks of satellites no longer listed drop out quietly", () => {
  assert.deepEqual(picked([voice(1), listen(4)], none, [1, 4, 9], 32), [1, 4]);
});

test("SAT-27: the 32 places: picking past them is refused with the reason; the default stops at 32", () => {
  const list = Array.from({ length: 40 }, (_, i) => voice(i + 1, i < 35 ? "active" : "unknown"));
  const d = picked(list, none, null, 32);
  assert.equal(d.length, 32);
  const r = toggle(list, none, null, 40, true, 32, "SO-50");
  assert.ok("refused" in r);
  assert.match(r.refused, /keeps 32 satellites and 32 are picked: untick one before picking SO-50/);
  const off = toggle(list, none, null, 1, false, 32);
  assert.ok("picks" in off);
  const on = toggle(list, none, off.picks, 40, true, 32);
  assert.ok("picks" in on);
  assert.equal(on.picks.length, 32);
  assert.ok(on.picks.includes(40) && !on.picks.includes(1));
  // past 32 by default: the active ones first, voice before APRS
  const mix = [...Array.from({ length: 31 }, (_, i) => voice(i + 1, "unknown")), aprs(50), voice(60)];
  const dm = defaults(mix, none, 32);
  assert.equal(dm.length, 32);
  assert.ok(dm.includes(60) && dm.includes(50) && !dm.includes(31));
});

test("SAT-26: a custom satellite takes the place of the file's with its number, is picked to start, and comes first past 32", () => {
  const file = [voice(1), listen(2), voice(3)];
  const mine = [{ ...listen(2), status: "unknown" }, listen(7)];
  const list = merged(file, mine);
  assert.deepEqual(list.map((s) => s.id), [1, 2, 3, 7]);
  assert.equal(list[1].status, "unknown", "the custom one in the file's place");
  const ids = new Set([2, 7]);
  assert.deepEqual(picked(list, ids, null, 32), [1, 2, 3, 7], "custom ones picked though receive only");
  assert.deepEqual(picked(list, ids, null, 3), [1, 2, 7], "past the places: custom first");
});

test("SAT-26, SAT-14.1 (console#241): a custom satellite's SSTV bits as typed win over the radio's old flags byte", () => {
  // typed: SSTV on transmitter 2 (bit 3), nothing else; the radio held half duplex + 70 cm-only Doppler, no SSTV
  const typed = [0, 0b0000_1000, 1, 0];
  const held = [0, 0b0000_0011, 1, 0];
  assert.deepEqual([...keepStarting(typed, held)], [0, 0b0000_1011, 1, 0]);
  // an SSTV bit the radio held that the satellite no longer has goes
  assert.deepEqual([...keepStarting([0, 0, 1, 0], [0, 0b0000_0101, 1, 0])], [0, 0b0000_0001, 1, 0]);
  // nothing held: as typed, and a copy
  const r = [0, 0b0000_0100, 1, 0];
  const out = keepStarting(r, undefined);
  assert.deepEqual([...out], r);
  assert.notEqual(out as unknown, r as unknown);
});

test("console#253: satellites taken from a file: listed when no list has them, or when one looks like someone's own", () => {
  const list = merged([voice(1), voice(2)], [voice(3)], [voice(1), voice(2, "unknown", "MINE"), voice(3, "unknown"), voice(9)]);
  assert.deepEqual(list.map((s) => `${s.id} ${s.short}`), ["1 S1", "2 MINE", "3 S3", "9 S9"]);
});
