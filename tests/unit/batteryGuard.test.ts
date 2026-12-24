// src/lib/batteryGuard.ts: the battery check before Update and Back to stock (decision 477, console#127).
import { test } from "node:test";
import assert from "node:assert/strict";
import { batteryAllows, batteryCheck, powerCheck, supplyCheck } from "../../src/lib/batteryGuard.ts";

test("UPD-29: 50% and over goes ahead", () => {
  assert.deepEqual(batteryCheck(50, "updating"), { level: "ok", pct: 50 });
  assert.deepEqual(batteryCheck(100, "updating"), { level: "ok", pct: 100 });
  assert.equal(batteryAllows(batteryCheck(80, "updating"), false), true);
});

test("UPD-29: 30% to 49% warns and goes ahead only when asked", () => {
  for (const p of [30, 42, 49]) {
    const c = batteryCheck(p, "updating");
    assert.equal(c.level, "warn", `${p}%`);
    assert.equal(batteryAllows(c, false), false);
    assert.equal(batteryAllows(c, true), true);
  }
  const c = batteryCheck(42, "updating");
  assert.ok("text" in c && c.text.includes("42%") && c.text.includes("50%"));
});

test("UPD-29: below 30% is refused, whatever the owner says", () => {
  for (const p of [0, 25, 29]) {
    const c = batteryCheck(p, "going back to stock");
    assert.equal(c.level, "refuse", `${p}%`);
    assert.equal(batteryAllows(c, true), false);
  }
  const c = batteryCheck(25, "going back to stock");
  assert.ok("text" in c && c.text.includes("25%") && c.text.includes("going back to stock"));
});

test("UPD-29: an unread battery gives the advice and holds nothing", () => {
  for (const p of [null, undefined, NaN]) {
    const c = batteryCheck(p, "updating");
    assert.equal(c.level, "unknown");
    assert.equal(batteryAllows(c, false), true);
  }
});

test("UPD-29: a fraction rounds (29.6 is 30)", () => {
  assert.equal(batteryCheck(29.6, "updating").level, "warn");
  assert.equal(batteryCheck(49.4, "updating").level, "warn");
});

// A fixed supply (the RM-08: 13.8 V, core model.rs): volts, refused below 11.7 V, no warning step.
const RM08_SUPPLY = { kind: "fixed", amber_mv: 11_700, red_mv: 10_600 } as const;

test("RM-08: a 13.8 V supply goes ahead, in volts", () => {
  assert.deepEqual(supplyCheck(13_800, "updating", 11_700), { level: "ok", volts: 13.8 });
  assert.deepEqual(powerCheck(RM08_SUPPLY, { pct: 0, mv: 11_700 }, "updating"), { level: "ok", volts: 11.7 });
});

test("RM-08: below 11.7 V is refused, and says why", () => {
  for (const mv of [11_699, 11_000, 9_000]) {
    const c = powerCheck(RM08_SUPPLY, { pct: 0, mv }, "updating");
    assert.equal(c.level, "refuse", `${mv} mV`);
    assert.equal(batteryAllows(c, true), false);
  }
  const c = powerCheck(RM08_SUPPLY, { pct: 0, mv: 11_200 }, "updating");
  assert.ok("text" in c && c.text.includes("11.2 V") && c.text.includes("11.7 V") && !c.text.includes("%"));
});

test("RM-08: an unread supply gives the advice in volts, nothing held", () => {
  const c = powerCheck(RM08_SUPPLY, null, "updating");
  assert.equal(c.level, "unknown");
  assert.ok("text" in c && c.text.includes("13.8 V"));
  assert.equal(batteryAllows(c, false), true);
});

test("RT-950: powerCheck is the battery check (a supply absent or a battery)", () => {
  assert.deepEqual(powerCheck(undefined, { pct: 42, mv: 7_400 }, "updating"), batteryCheck(42, "updating"));
  assert.deepEqual(powerCheck({ kind: "battery" }, { pct: 80, mv: 8_000 }, "updating"), { level: "ok", pct: 80 });
  assert.deepEqual(powerCheck({ kind: "battery" }, null, "updating"), batteryCheck(null, "updating"));
});
