// src/lib/rm08screen.ts: the RM-08's screen mirror (LINK-80) decoded as tools/rm08_screen.py does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventMirror, Mirror, MirrorDecoder, ViewDecoder } from "../../src/lib/rm08screen.ts";

const SYNC = [0xc2, 0x53, 0x59, 0x4e];
const win = (x0: number, y0: number, x1: number, y1: number) => [0xc1, x0 & 255, x0 >> 8, y0 & 255, y0 >> 8, x1 & 255, x1 >> 8, y1 & 255, y1 >> 8];

test("over Bluetooth the core's viewer draws, and says what changed once", () => {
  let dirty = [1, 2, 3, 4];
  const fed: number[] = [];
  const view = { feed: (b: Uint8Array) => void fed.push(...b), resync() {}, take_dirty: () => { const d = dirty; dirty = []; return Int32Array.from(d); }, unfit: () => false, pixels: () => new Uint16Array([7]), syncs: () => 3, free() {} };
  const d = new ViewDecoder(view, 8, 4);
  const link = new EventMirror(() => {}, async () => {});
  assert.equal(link.commands, true);
  const m = new Mirror(link, 8, 4, d);
  m.start();
  link.event(new Uint8Array([1, 0xc4, 9]), false);
  m.stop();
  assert.deepEqual(fed, [0xc4, 9]);
  assert.deepEqual(d.takeDirty(), [1, 2, 3, 4]);
  assert.equal(d.px[0], 7);
  assert.equal(d.takeDirty(), null);
  assert.equal(d.syncs, 3);
});

test("nothing is drawn before the first SYNC", () => {
  const d = new MirrorDecoder(8, 4);
  d.feed(new Uint8Array([0xc0, 0x1f, 0x00, 0x45]));
  assert.equal(d.syncs, 0);
  assert.equal(d.dirty, null);
});

test("a window, a colour, a run, an index and a long run", () => {
  const d = new MirrorDecoder(8, 4);
  // window 2..4 x 1..2 (3 x 2), red, run of 2 more red, then blue, then index of red, then a long run of 0+1
  const red = 0xf800, blue = 0x001f;
  const hRed = ((red >> 11) * 3) & 63;
  d.feed(new Uint8Array([0x00, ...SYNC, ...win(2, 1, 4, 2), 0xc0, red & 255, red >> 8, 0x41, 0xc0, blue & 255, blue >> 8, hRed, 0x80, 0x00]));
  assert.equal(d.syncs, 1);
  const at = (x: number, y: number) => d.px[y * 8 + x];
  assert.deepEqual([at(2, 1), at(3, 1), at(4, 1)], [red, red, red]);
  assert.deepEqual([at(2, 2), at(3, 2), at(4, 2)], [blue, red, red]);
  assert.deepEqual(d.takeDirty(), [2, 1, 4, 2]);
  assert.equal(d.takeDirty(), null);
});

test("the viewer starts, keeps on, starts over after a lost report and stops", async () => {
  const asked: number[] = [];
  const link = { onScreen: null as null | ((s: number, d: Uint8Array) => void), screen: async (a: number) => void asked.push(a) };
  const m = new Mirror(link, 8, 4);
  m.start();
  assert.deepEqual(asked, [1]);
  link.onScreen!(0, new Uint8Array(SYNC));
  link.onScreen!(1, new Uint8Array([0xc0, 1, 0]));
  link.onScreen!(3, new Uint8Array([0x41])); // 2 lost
  assert.deepEqual(asked, [1, 1]);
  m.stop();
  assert.deepEqual(asked, [1, 1, 0]);
  assert.equal(link.onScreen, null);
});

test("over Bluetooth the stream comes in events: a lost one starts it over, once", () => {
  let restarts = 0;
  const link = new EventMirror(() => restarts++, async () => {});
  const m = new Mirror(link, 8, 4);
  m.start();
  assert.equal(restarts, 1);
  // the first event may begin with nothing useful before SYNC; an op goes on in the next event
  link.event(new Uint8Array([1, ...SYNC, 0xc0, 1]), false);
  link.event(new Uint8Array([0, 0x00]), false);
  assert.equal(m.dec.px[0], 1);
  assert.equal(restarts, 1);
  link.event(new Uint8Array([0, 0x41]), true); // one lost before this
  assert.equal(restarts, 2);
  assert.equal(m.dec.px[1], 0, "nothing drawn from after the gap");
  link.event(new Uint8Array([0, 0x41]), false); // still the old stream
  assert.equal(restarts, 2);
  link.event(new Uint8Array([1, ...SYNC, 0xc0, 2, 0]), false);
  assert.deepEqual([m.dec.syncs, restarts], [2, 2]);
  m.stop();
});

test("over Bluetooth the radio hears what came, every second event, one word at a time", async () => {
  const said: number[] = [];
  let let_go = () => {};
  const link = new EventMirror(() => {}, (seq) => (said.push(seq), new Promise<void>((r) => (let_go = r))));
  const ev = (seq: number) => link.event(new Uint8Array([0, 0x41]), false, seq);
  ev(7);
  assert.deepEqual(said, []);
  ev(8);
  assert.deepEqual(said, [8]);
  ev(9), ev(10), ev(11);
  assert.deepEqual(said, [8], "the first isn't answered yet");
  let_go();
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(said, [8, 11]);
});

test("commands of another release: the pixels are asked for, once", () => {
  let unfit = false;
  const view = { feed: () => void (unfit = true), resync() {}, unfit: () => unfit, take_dirty: () => new Int32Array(0), pixels: () => new Uint16Array(0), syncs: () => 0, free() {} };
  const asked: boolean[] = [];
  const link: EventMirror = new EventMirror(() => void asked.push(link.pixels), async () => {});
  const m = new Mirror(link, 8, 4, new ViewDecoder(view, 8, 4));
  m.start();
  link.event(new Uint8Array([1, 0xc3]), false);
  link.event(new Uint8Array([1, 0xc2]), false);
  link.event(new Uint8Array([0, 0xc2]), false);
  m.stop();
  assert.deepEqual(asked, [false, true]);
  // a viewer with no drawing code of its own asks for them from the start
  const n = new Mirror(link, 8, 4);
  n.start();
  n.stop();
  assert.deepEqual(asked, [false, true, true]);
});
