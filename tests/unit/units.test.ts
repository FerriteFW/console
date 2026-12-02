// src/lib/units.ts: the APRS pages' distances, speeds and weather in the radio's Units (console#155, GPS-16.1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { altIn, distText, rainIn, speedIn, tempIn } from "../../src/lib/units.ts";

test("distances in each of 0 6 4's units", () => {
  assert.equal(distText(4.2, 0), "4.2 km");
  assert.equal(distText(23.4, 0), "23 km");
  assert.equal(distText(4.2, 1), "2.6 mi");
  assert.equal(distText(4.2, 2), "2.3 nmi");
  assert.equal(distText(100, 1), "62 mi");
});

test("speeds, altitudes, temperatures and rain", () => {
  assert.deepEqual(speedIn(100, 0), [100, "km/h"]);
  assert.equal(Math.round(speedIn(100, 1)[0]), 62);
  assert.equal(speedIn(100, 1)[1], "mph");
  assert.equal(Math.round(speedIn(100, 2)[0]), 54);
  assert.equal(speedIn(100, 2)[1], "kn");
  assert.equal(Math.round(altIn(1000, 1)[0]), 3281);
  assert.deepEqual(altIn(1000, 2), [1000, "m"]);
  assert.deepEqual(tempIn(20, 1), [68, "°F"]);
  assert.deepEqual(tempIn(20, 2), [20, "°C"]);
  assert.deepEqual(rainIn(25.4, 1), [1, "in"]);
});
