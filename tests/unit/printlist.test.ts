// src/lib/printlist.ts: the printed channel list (console#243, #49): rows from channels, grouped by zone in zone
// order, the offset and tone cells. The TX and shift come from the core's WebAssembly build, as on the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { channel_tx, initSync } from "../../src/core-wasm/core.js";
import { mhz, printGroups, toneText, txText, zoneChoices } from "../../src/lib/printlist.ts";

initSync({ module: readFileSync(new URL("../../src/core-wasm/core_bg.wasm", import.meta.url)) });

type C = { number: number; name: string; rx: string; duplex: string; offset: string; mode: string; rx_tone: string; tx_tone: string; power: string; zone: number | null };
const ch = (number: number, zone: number | null, over: Partial<C> = {}): C => ({
  number,
  name: `CH${number}`,
  rx: "146.52000",
  duplex: "",
  offset: "",
  mode: "FM",
  rx_tone: "off",
  tx_tone: "off",
  power: "High",
  zone,
  ...over,
});
const txOf = (c: C) => JSON.parse(channel_tx(JSON.stringify({ ...c, step: "5k", squelch: "Radio", busy: false, reverse: false, skip: false, aprs: false, rx_only: false, hidden: false, priority: false, end_tone: "Off", tail: "Off", keep: 0 })));
const zones = [
  { number: 1, name: "Repeaters" },
  { number: 2, name: "" },
  { number: 3, name: "Air" },
];

test("MHz printed with three decimals at least, trailing zeros past them dropped", () => {
  assert.equal(mhz("146.52000"), "146.520");
  assert.equal(mhz("462.56250"), "462.5625");
  assert.equal(mhz("119.1"), "119.100");
  assert.equal(mhz("446"), "446.000");
  assert.equal(mhz("bad"), "bad");
});

test("tone cell: none, the same both ways, one way only, or TX / RX", () => {
  assert.equal(toneText("off", "off"), "");
  assert.equal(toneText("", ""), "");
  assert.equal(toneText("100.0", "100.0"), "100.0");
  assert.equal(toneText("100.0", "off"), "100.0 TX");
  assert.equal(toneText("off", "D023N"), "D023N RX");
  assert.equal(toneText("88.5", "D023I"), "88.5 / D023I");
});

test("offset cell: the shift, a split's TX, nothing for simplex", () => {
  assert.equal(txText("146.94000", { tx: "146.34000", shift: "−600 kHz" }), "−600 kHz");
  assert.equal(txText("146.52000", { tx: "146.52000", shift: "" }), "");
  assert.equal(txText("145.80000", { tx: "437.80000", shift: "" }), "437.800");
  assert.equal(txText("146.52000", { tx: "", shift: "" }), "");
});

test("groups in zone order, channels by number, empty zones left out, no zone last", () => {
  const set = {
    zones,
    channels: [
      ch(9, 2, { name: "TOWER", rx: "119.10000", mode: "AM" }),
      ch(3, 0, { name: "CLUB", rx: "146.94000", duplex: "-", offset: "0.60000", tx_tone: "100.0", rx_tone: "100.0" }),
      ch(1, 0, { name: "LINK", rx: "443.00000", duplex: "+", offset: "5.00000", tx_tone: "123.0" }),
      ch(5, null, { name: "SIMPLEX" }),
      ch(7, 9, { name: "LOST" }), // a zone the table doesn't have: printed with no zone
    ],
  };
  const g = printGroups(set, [0, 1, 2, "none"], txOf);
  assert.deepEqual(
    g.map((x) => [x.key, x.title, x.rows.map((r) => r.number)]),
    [
      [0, "1 Repeaters", [1, 3]],
      [2, "3 Air", [9]],
      ["none", "No zone", [5, 7]],
    ],
  );
  assert.deepEqual(g[0].rows[0], { number: 1, name: "LINK", rx: "443.000", tx: "+5 MHz", tone: "123.0 TX", mode: "FM", power: "High" });
  assert.deepEqual(g[0].rows[1], { number: 3, name: "CLUB", rx: "146.940", tx: "\u2212600 kHz", tone: "100.0", mode: "FM", power: "High" });
  assert.equal(g[1].rows[0].mode, "AM");
  assert.equal(g[1].rows[0].tx, "");
});

test("only the zones picked are printed", () => {
  const set = { zones, channels: [ch(1, 0), ch(2, 2), ch(3, null)] };
  assert.deepEqual(printGroups(set, [2], txOf).map((x) => x.key), [2]);
  assert.deepEqual(printGroups(set, ["none", 0], txOf).map((x) => x.key), [0, "none"]);
  assert.deepEqual(printGroups(set, [], txOf), []);
});

test("a channel whose TX doesn't parse prints with an empty offset cell", () => {
  const g = printGroups({ zones, channels: [ch(1, 0, { rx: "nope" })] }, [0], () => {
    throw new Error("rx: a frequency in MHz");
  });
  assert.equal(g[0].rows[0].tx, "");
  assert.equal(g[0].rows[0].rx, "nope");
});

test("the picker lists zones with channels, their counts, and No zone when needed", () => {
  const set = { zones, channels: [ch(1, 0), ch(2, 0), ch(3, 2), ch(4, null)] };
  assert.deepEqual(zoneChoices(set), [
    { key: 0, label: "1 Repeaters", count: 2 },
    { key: 2, label: "3 Air", count: 1 },
    { key: "none", label: "No zone", count: 1 },
  ]);
  assert.deepEqual(zoneChoices({ zones, channels: [ch(1, 1)] }), [{ key: 1, label: "Zone 2", count: 1 }]);
});
