// src/lib/installGuard.ts: the Install page's guards over the owner's stock data (console#81, console#82).
import { test } from "node:test";
import assert from "node:assert/strict";
import { installIdProblem, otherRadio, restoreProgress, stockOnlyAllowed, uidKey } from "../../src/lib/installGuard.ts";

const MINE = "N0EQ8 0R081 H4T84 MXM3G";
const OTHER = "7D440 123AB CDEF0 12345";

test("BACKUP-2.1: an ID reads the same however it is written", () => {
  assert.equal(uidKey("n0eq8-0r081 h4t84mxm3g"), "N0EQ80R081H4T84MXM3G");
  assert.equal(uidKey(""), "");
  assert.equal(uidKey("N0EQ80R081H4T84MXM3U"), "", "U isn't one of the digits");
  assert.equal(uidKey(null), "");
});

test("BACKUP-2.1: Ferrite goes into the radio the backup is from", () => {
  assert.equal(installIdProblem(MINE, "N0EQ80R081H4T84MXM3G"), "");
  assert.equal(otherRadio(MINE, MINE), false);
});

test("BACKUP-2.1: another radio on the cable is refused, and its backup forgotten", () => {
  const why = installIdProblem(MINE, OTHER);
  assert.match(why, /different radio \(ID 7D440 123AB CDEF0 12345\) from the one you backed up \(ID N0EQ8 0R081 H4T84 MXM3G\)/);
  assert.match(why, /Nothing was written/);
  assert.equal(otherRadio(MINE, OTHER), true);
});

test("BACKUP-2.1: a radio that doesn't say its ID is refused, the backup kept", () => {
  assert.match(installIdProblem(MINE, null), /couldn't read this radio's ID/);
  assert.equal(otherRadio(MINE, null), false);
});

test("BACKUP-2.1: a backup with no ID can't be checked: refused", () => {
  assert.match(installIdProblem("", MINE), /doesn't say which radio/);
  assert.equal(otherRadio("", MINE), false);
});

test("BACKUP-8.1: stock alone only after every range is read back and stock started going in", () => {
  const p = { ranges: 3, verified: 3, finished: true, stockBlocks: 1 };
  assert.equal(stockOnlyAllowed(p), true);
  assert.equal(stockOnlyAllowed({ ...p, verified: 2 }), false, "a cut during the writes");
  assert.equal(stockOnlyAllowed({ ...p, finished: false }), false, "FINISH not accepted");
  assert.equal(stockOnlyAllowed({ ...p, stockBlocks: 0 }), false, "the bootloader window missed: Ferrite may have started");
  assert.equal(stockOnlyAllowed(restoreProgress()), false, "nothing done");
  assert.equal(stockOnlyAllowed({ ...p, ranges: 0, verified: 0 }), false, "no ranges is no proof");
});


test("BACKUP-1.6: the clean start erases Ferrite's data alone, never calibration or the update area", async () => {
  const { CLEAN_RANGES, cleanRanges, cleanImage } = await import("../../src/lib/installGuard.ts");
  for (const [s, e] of CLEAN_RANGES) {
    assert.ok(e <= 0x00f000 || s >= 0x010000, `calibration clear of ${s.toString(16)}`);
    assert.ok(e <= 0x300000, "never the update area");
  }
  const writable: [number, number][] = [[0, 0x00f000], [0x010000, 0x0e0000], [0x15d000, 0x300000]];
  const r = cleanRanges(4 << 20, writable);
  assert.deepEqual(r[0], [0, 0x3000], "the header and the settings");
  const { CLEAN_KEEP } = await import("../../src/lib/installGuard.ts");
  for (const [ks, ke] of CLEAN_KEEP) assert.ok(!r.some(([s, e]) => s < ke && e > ks), `never ${ks.toString(16)}-${ke.toString(16)} (trims, SSB patch)`);
  assert.ok(r.some(([s, e]) => s <= 0x2c0000 && e >= 0x300000), "the event log and the scratch ring");
  assert.ok(r.every(([s, e]) => e <= 0x0e0000 || s >= 0x15d000), "inside the radio's ranges");
  assert.ok(!r.some(([s, e]) => s < 0x290000 && e > 0x280000), "the fonts stay");
  assert.deepEqual(cleanRanges(2 << 20, writable).at(-1), [0x1e0000, 0x200000], "a 2 MB chip: nothing past its end");
  const b = new Uint8Array(4 << 20).fill(0x5a);
  const c = cleanImage(b, r);
  assert.equal(c[0x00f800], 0x5a, "calibration as it was");
  assert.equal(c[0x300000], 0x5a, "the update area as it was");
  assert.equal(c[0x280000], 0x5a, "fonts as they were");
  assert.equal(c[0x003800], 0x5a, "trims as they were");
  assert.equal(c[0x009000], 0x5a, "the SSB patch as it was");
  assert.equal(c[0x000010], 0xff);
  assert.equal(c[0x020000], 0xff);
  assert.equal(c[0x2f0000], 0xff);
});
