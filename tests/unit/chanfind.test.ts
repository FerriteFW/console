// src/lib/chanfind.ts: the Channels list's Find box, words and filters (NeonPlug's search, brought over).
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesFind, parseFind } from "../../src/lib/chanfind.ts";
import type { Channel, Zone } from "../../src/lib/core.ts";

const ch = (number: number, name: string, rx: string, o: Partial<Channel> = {}) =>
  ({ number, name, rx, mode: "FM", power: "High", rx_tone: "", tx_tone: "", zone: null, skip: false, ...o }) as Channel;
const list = [
  ch(1, "Calling", "146.52000"),
  ch(2, "Club rpt", "146.94000", { mode: "NFM", tx_tone: "100.0", zone: 0, power: "Low" }),
  ch(3, "Tower", "119.10000", { mode: "AM", zone: 1, skip: true }),
  ch(12, "GMRS 1", "462.56250", { mode: "NFM", rx_tone: "D023N", tx_tone: "D023N", zone: 1 }),
  ch(112, "CB 19", "27.18500", { mode: "AM" }),
];
const zones = [{ number: 1, name: "Repeaters" }, { number: 2, name: "Airport" }] as Zone[];
const find = (q: string) => list.filter((c) => matchesFind(c, parseFind(q), zones)).map((c) => c.number);

test("a word: the name anywhere, the number exactly, the start of the frequency", () => {
  assert.deepEqual(find("rpt"), [2]);
  assert.deepEqual(find("12"), [12], "channel 12, not 112 nor 146.52");
  assert.deepEqual(find("146"), [1, 2]);
  assert.deepEqual(find(""), [1, 2, 3, 12, 112]);
});

test("#12: that channel only", () => {
  assert.deepEqual(find("#112"), [112]);
});

test("mode, power and skip", () => {
  assert.deepEqual(find("mode:am"), [3, 112]);
  assert.deepEqual(find("power:low"), [2]);
  assert.deepEqual(find("skip:on"), [3]);
  assert.deepEqual(find("skip:off"), [1, 2, 12, 112]);
});

test("tone: either tone; tone:none for neither", () => {
  assert.deepEqual(find("tone:100"), [2]);
  assert.deepEqual(find("tone:d023"), [12]);
  assert.deepEqual(find("tone:none"), [1, 3, 112]);
});

test("zone: its number as shown, its name, or none", () => {
  assert.deepEqual(find("zone:2"), [3, 12]);
  assert.deepEqual(find("zone:repeat"), [2]);
  assert.deepEqual(find("zone:none"), [1, 112]);
});

test("band: by RX frequency", () => {
  assert.deepEqual(find("band:vhf"), [1, 2]);
  assert.deepEqual(find("band:air"), [3]);
  assert.deepEqual(find("band:cb"), [112]);
  assert.deepEqual(find("band:uhf"), [12]);
});

test("every word and filter must match; an unknown prefix is a plain word", () => {
  assert.deepEqual(find("mode:nfm zone:2"), [12]);
  assert.deepEqual(find("band:vhf club"), [2]);
  assert.deepEqual(find("foo:bar"), []);
});
