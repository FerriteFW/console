// src/lib/panelradio.ts: Live View's side panel, the power, GPS and Bluetooth lines (console#281).
import { test } from "node:test";
import assert from "node:assert/strict";
import { panelRadio } from "../../src/lib/panelradio.ts";
import type { RadioNow } from "../../src/lib/core.ts";

const now = (x: Partial<RadioNow>) => ({ battery_pct: 80, battery_mv: 7900, battery_low: false, gps: "off", ...x }) as RadioNow;
const fixed = { kind: "fixed", amber_mv: 11_700, red_mv: 10_600 } as const;

test("the readback's status bar, when it has one", () => {
  const r = panelRadio({ gps: "searching", bt_on: 1, bt: 0, battery: 64, low: 0 }, now({ gps: "off" }), { kind: "battery" });
  assert.deepEqual(r, { power: { label: "Battery", text: "64%", warn: false }, gps: { text: "searching", tone: "warn" }, bluetooth: "on" });
  assert.equal(panelRadio({ gps: "fix", supply: 11_500, tier: 1 }, null, fixed)?.power.text, "11.5 V · sagging");
});

test("an empty readback (the RM-08): the radio's state, never GPS off by default", () => {
  assert.equal(panelRadio({}, null, fixed), null, "nothing said yet: nothing shown");
  assert.deepEqual(panelRadio({}, now({ gps: "fix", battery_mv: 12_100 }), fixed), {
    power: { label: "Supply", text: "12.1 V", warn: false },
    gps: { text: "fix", tone: "ok" },
    bluetooth: null,
  });
  assert.equal(panelRadio(null, now({ gps: "searching" }), fixed)?.gps.text, "searching");
  assert.equal(panelRadio({}, now({ gps: "off" }), fixed)?.gps.text, "off");
});

test("a fixed supply from the state: its levels, and above what the radio measures", () => {
  const p = (mv: number) => panelRadio({}, now({ battery_mv: mv }), fixed)!.power;
  assert.deepEqual([12_000, 11_700, 10_600, 10_590].map((mv) => p(mv).text), ["12.0 V", "11.7 V · sagging", "10.6 V · sagging", "10.6 V · low"]);
  assert.deepEqual(p(65_530), { label: "Supply", text: "OK (above 12.3 V)", warn: false });
});
