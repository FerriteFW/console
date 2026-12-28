// src/lib/bootpic.ts: the boot picture's bytes, crop and writes (ferrite manual BOOT-20).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOT_AT, BOOT_SECTORS, bodyLen, bodyOf, bootPlan, cropRect, erasePlan, headerOf, pictureCrc, screenOf } from "../../src/lib/bootpic.ts";
import { crc32 } from "../../src/lib/zip.ts";

const size = screenOf([240, 320]);
const px = Uint8Array.from({ length: 240 * 320 * 2 }, (_, i) => (i * 7) >> 3);

test("boot picture: the body and header are where the radio reads them (BOOT-20.1)", () => {
  const body = bodyOf(px, size);
  assert.equal(body.length, 153_608);
  assert.deepEqual([...body.subarray(0, 8)], [1, 0, 240, 0, 64, 1, 0, 0]);
  assert.deepEqual([...bodyOf(px, screenOf([320, 240])).subarray(0, 8)], [1, 0, 64, 1, 240, 0, 0, 0]);
  const h = headerOf(body);
  assert.deepEqual([...h.subarray(0, 8)], [0x46, 0x50, 0x49, 0x43, 1, 0, 0, 0]);
  assert.ok(h.subarray(8, 24).every((x) => x === 0), "no build ID: an update keeps it");
  const d = new DataView(h.buffer);
  assert.equal(d.getUint32(24, true), body.length);
  assert.equal(d.getUint32(28, true), crc32(body));
  assert.throws(() => bodyOf(px.subarray(2), size));
});

test("boot picture: only this screen's whole header is a picture (BOOT-20.2)", () => {
  const body = bodyOf(px, size);
  const first = new Uint8Array(40);
  first.set(headerOf(body));
  first.set(body.subarray(0, 8), 32);
  assert.equal(pictureCrc(first, size), crc32(body));
  assert.equal(pictureCrc(first, screenOf([320, 240])), null, "the other shape");
  assert.equal(pictureCrc(first.subarray(0, 32), size), null);
  assert.equal(pictureCrc(new Uint8Array(40).fill(0xff), size), null, "erased");
  for (const i of [0, 4, 9, 24, 32, 34]) {
    const bad = first.slice();
    bad[i] ^= 1;
    assert.equal(pictureCrc(bad, size), null, `byte ${i}`);
  }
});

test("boot picture: the writes stay in its own flash, the header first to go and last to come (BOOT-20.5)", () => {
  const body = bodyOf(px, size);
  const plan = bootPlan(body);
  const flash = new Uint8Array(BOOT_SECTORS * 4096).fill(0x5a);
  const isPicture = () => pictureCrc(flash.subarray(0, 40), size) !== null;
  flash.set(headerOf(body)); // a picture there before
  flash.set(body, 32);
  assert.ok(isPicture());
  for (const op of [...plan.body, ...plan.header]) {
    assert.ok(op.addr >= BOOT_AT && op.addr < BOOT_AT + flash.length);
    const at = op.addr - BOOT_AT;
    if (op.what === "erase") flash.fill(0xff, at, at + 4096);
    else {
      const bytes = op.payload.subarray(5);
      assert.ok(bytes.length <= 64 && (op.addr % 256) + bytes.length <= 256, "inside a page");
      bytes.forEach((b, i) => (flash[at + i] &= b));
    }
    if (op !== plan.header.at(-1)) assert.ok(!isPicture(), "cut here: no picture");
  }
  assert.ok(isPicture());
  assert.deepEqual(flash.subarray(32, 32 + bodyLen(size)), body);
  assert.equal(erasePlan()[0].addr, BOOT_AT, "removing: the header's sector first");
  assert.equal(erasePlan().at(-1)!.addr, 0x275000);
});

test("boot picture: the crop fills the screen, never stretched, never past the picture", () => {
  assert.deepEqual(cropRect(480, 640, size), { sx: 0, sy: 0, sw: 480, sh: 640 });
  assert.deepEqual(cropRect(1000, 400, size), { sx: 350, sy: 0, sw: 300, sh: 400 });
  assert.deepEqual(cropRect(480, 640, size, 2, 0, 1), { sx: 0, sy: 320, sw: 240, sh: 320 });
  for (const [w, h] of [[3000, 40], [40, 3000], [240, 320], [7, 9]])
    for (const zoom of [1, 1.7, 4])
      for (const at of [0, 0.3, 1]) {
        const r = cropRect(w, h, size, zoom, at, at);
        assert.ok(Math.abs(r.sw / r.sh - 0.75) < 1e-9);
        assert.ok(r.sx >= 0 && r.sy >= 0 && r.sx + r.sw <= w + 1e-9 && r.sy + r.sh <= h + 1e-9);
      }
});
