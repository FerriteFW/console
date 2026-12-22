// The RM-08's USB side in the web build: the console pipe (transport/hidpipe.ts), WebHID with a mocked
// navigator.hid (transport/webhid.ts), and the stock-side jobs (rm08usb.ts: backup, 'U', the flasher) against a
// simulated radio (fakeRm08.ts). The machines are the core's (core/src/rm08stock.rs); this checks the drivers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../../src/core-wasm/core.js";
import { binxPack, binxProblems, Rm08Task } from "../../src/lib/core.ts";
import { HidLink, HidTransport, UsbOpenError, withId, type ReportPort } from "../../src/lib/transport/hidpipe.ts";
import { FILTERS, WebHidPort, type HIDDeviceLike, type HIDLike } from "../../src/lib/transport/webhid.ts";
import { backupStock, runJob, updateRm08 } from "../../src/lib/rm08usb.ts";
import { crc16, decode, encode, FakeRm08, RAM_WINDOWS } from "./fakeRm08.ts";

initSync({ module: readFileSync(new URL("../../src/core-wasm/core_bg.wasm", import.meta.url)) });

/** A flat image as Ferrite's tools/tests make them: vectors, both tags (the same as core/tests/rm08usb.rs). */
function image(n: number): Uint8Array {
  const b = Uint8Array.from({ length: n }, (_, i) => (i * 13 + 5) & 0xff);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, 0x20018000, true);
  dv.setUint32(4, 0x08004000 + 0x191, true);
  for (const off of [0x3e0, 0x7e0]) b.set(new TextEncoder().encode("C8000       "), off);
  return b;
}

// ---- framing ----

test("rm08usb: the core's reports match an independent CRC and layout (the shared vector)", () => {
  assert.equal(crc16(new TextEncoder().encode("123456789")), 0x31c3);
  // drivers/at32-usbd/src/frame.rs read_request_vector: 'R' at 0x1240 = F0 05 52 12 40 1D 7B
  assert.deepEqual(Array.from(encode(0x52, 0x1240, [], 0xff).subarray(0, 7)), [0xf0, 0x05, 0x52, 0x12, 0x40, 0x1d, 0x7b]);
  const sent: Uint8Array[] = [];
  const link = new HidLink(async (r) => void sent.push(r.slice()));
  void link.hello(10, 1);
  assert.equal(sent.length, 1);
  const h = decode(sent[0])!;
  assert.equal(h.cmd, 1);
  assert.equal(new TextDecoder().decode(h.data), "PROGRAMC8000U");
  assert.ok(sent[0].subarray(20).every((b) => b === 0xff));
  link.free();
});

test("rm08usb: withId puts a dropped report ID back", () => {
  const r = encode(0x63, 0, [1, 2]);
  assert.deepEqual(withId(r.subarray(1)), r);
  assert.equal(withId(r), r);
});

// ---- the console pipe ----

test("rm08usb: HidTransport opens on Ferrite's answer and carries bytes both ways, 57 a report", async () => {
  const dev = new FakeRm08("ferrite");
  const t = await HidTransport.open(dev.port());
  assert.equal(t.kind, "usb");
  const got: number[] = [];
  t.onData = (b) => got.push(...b);
  const out = Uint8Array.from({ length: 200 }, (_, i) => i);
  await t.write(out);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(got, Array.from(out, (b) => (b + 1) & 0xff));
  const consoles = dev.sent.map((r) => decode(r)!).filter((f) => f.cmd === 0x63);
  assert.deepEqual(consoles.map((f) => f.arg), [0, 1, 2, 3]);
  assert.deepEqual(consoles.map((f) => f.data.length), [57, 57, 57, 29]);
  await t.close();
});

test("rm08usb: HidTransport refuses stock and silence, and says which", async () => {
  const stock = new FakeRm08("stock");
  await assert.rejects(HidTransport.open(stock.port()), (e) => e instanceof UsbOpenError && e.firmware === "stock");
  // and let go of stock's CPS mode again (version, session, end: reads only), so a backup can start next
  assert.equal(stock.state, 0);
  assert.deepEqual(stock.cmds, [1, 2, 0x46, 0x45]);
  const boot = new FakeRm08("bootloader").port();
  const t0 = performance.now();
  await assert.rejects(HidTransport.open(boot), (e) => e instanceof UsbOpenError && e.firmware === "silent");
  assert.ok(performance.now() - t0 >= 1900, "two handshakes, a second each");
  assert.ok(boot.closed);
});

test("rm08usb: the bootloader's own answer is told from no answer at all (Back to stock's wait for the bootloader)", async () => {
  // the bootloader ACKs the app's handshake, then refuses stock's version request: a device that answers nothing
  // (off, or on its way off USB after the restorer's FINISH) is not it
  const boot = new FakeRm08("bootloader");
  boot.bootAnswersCps = true;
  await assert.rejects(HidTransport.open(boot.port()), (e) => e instanceof UsbOpenError && e.firmware === "silent" && e.bootloader === true);
  const mute: ReportPort = { label: "", onReport: () => {}, onClose: () => {}, send: async () => {}, close: async () => {} };
  await assert.rejects(HidTransport.open(mute), (e) => e instanceof UsbOpenError && e.firmware === "silent" && e.bootloader === false);
});

test("rm08usb: a job on a device whose write never settles fails instead of waiting for good", async () => {
  // a device on its way off USB (Windows, Dec 20, 2026): its write may never settle
  const stuck: ReportPort = { label: "", onReport: () => {}, onClose: () => {}, send: () => new Promise<void>(() => {}), close: async () => {} };
  const task = Rm08Task.flash(binxPack(image(3000)));
  const t0 = performance.now();
  await assert.rejects(runJob(stuck, task), /took no report for 5 s/);
  assert.ok(performance.now() - t0 < 7000);
  task.free();
});

test("rm08usb: a lost report from the radio is noticed, the bytes still go on", async () => {
  const losses: string[] = [];
  const got: number[] = [];
  const link = new HidLink(async () => {});
  link.onLoss = (w) => losses.push(w);
  link.onData = (b) => got.push(...b);
  const opened = link.hello(500, 1);
  link.report(encode(1, 6, new TextEncoder().encode("FERRITE")));
  assert.equal(await opened, "ferrite");
  link.report(encode(0x63, 0, [1]));
  link.report(encode(0x63, 2, [3])); // 1 lost
  const bad = encode(0x63, 3, [4]);
  bad[5] ^= 1;
  link.report(bad);
  link.report(encode(1, 0xe4)); // the radio got a garbled one of ours
  assert.deepEqual(got, [1, 3]);
  assert.deepEqual(losses, ["1 report from the radio lost", "a garbled report from the radio", "the radio got a garbled report"]);
  link.free();
});

// ---- WebHID, with a mocked navigator.hid ----

function mockHid(answer: (r: Uint8Array) => Uint8Array | null) {
  const listeners: Record<string, ((e: any) => void)[]> = {};
  const devListeners: ((e: any) => void)[] = [];
  const reports: [number, Uint8Array][] = [];
  const device: HIDDeviceLike = {
    opened: false,
    vendorId: 0x2e3c,
    productId: 0x5745,
    productName: "Custom HID",
    async open() {
      this.opened = true;
    },
    async close() {
      this.opened = false;
    },
    async sendReport(id: number, data: BufferSource) {
      const body = new Uint8Array(data as ArrayBuffer);
      reports.push([id, body]);
      const full = new Uint8Array(64);
      full[0] = id;
      full.set(body, 1);
      const a = answer(full);
      if (a) {
        // the browser gives the ID apart and 63 bytes
        const dv = new DataView(a.buffer.slice(1));
        setTimeout(() => devListeners.forEach((f) => f({ device, reportId: a[0], data: dv })), 1);
      }
    },
    addEventListener(_t: string, f: (e: any) => void) {
      devListeners.push(f);
    },
    removeEventListener(_t: string, f: (e: any) => void) {
      devListeners.splice(devListeners.indexOf(f), 1);
    },
  };
  const asked: unknown[] = [];
  const hid: HIDLike = {
    async requestDevice(o) {
      asked.push(o);
      return [device];
    },
    async getDevices() {
      return [device];
    },
    addEventListener(t: string, f: (e: any) => void) {
      (listeners[t] ??= []).push(f);
    },
    removeEventListener(t: string, f: (e: any) => void) {
      listeners[t] = (listeners[t] ?? []).filter((g) => g !== f);
    },
  };
  const unplug = () => (listeners.disconnect ?? []).forEach((f) => f({ device }));
  return { hid, device, reports, asked, unplug, devListeners };
}

test("webhid: the chooser asks for 2E3C:5745 only; reports go as sendReport(0xF0, 63 bytes)", async () => {
  let seq = 0;
  const m = mockHid((r) => {
    const f = decode(r)!;
    if (f.cmd === 1) return encode(1, 6, new TextEncoder().encode("FERRITE"));
    if (f.cmd === 0x63) return encode(0x63, seq++, f.data);
    return null;
  });
  const port = await WebHidPort.request(m.hid);
  assert.deepEqual(m.asked, [{ filters: FILTERS }]);
  assert.deepEqual(FILTERS, [{ vendorId: 0x2e3c, productId: 0x5745 }]);
  assert.ok(m.device.opened);
  const t = await HidTransport.open(port);
  assert.equal(m.reports[0][0], 0xf0);
  assert.equal(m.reports[0][1].length, 63);
  assert.equal(m.reports[0][1][0], 18); // len: the ID isn't in the body
  const got: number[] = [];
  t.onData = (b) => got.push(...b);
  await t.write(Uint8Array.of(9, 8, 7));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(got, [9, 8, 7]);
  // unplugged: the transport says so
  let why = "";
  t.onClose = (w) => (why = w);
  m.unplug();
  assert.match(why, /unplugged/);
  await t.close();
  assert.equal(m.devListeners.length, 0);
});

test("webhid: reopen finds the granted device again, without a chooser", async () => {
  const m = mockHid(() => null);
  const port = await WebHidPort.request(m.hid);
  await port.close();
  const again = await port.reopen();
  assert.equal(again.device, m.device);
  assert.equal(m.asked.length, 1);
  await again.close();
});

// ---- the stock-side jobs ----

test("rm08usb: the stock backup reads 64 KB with 2,048 'R's, marks the RAM windows, ends with 'E'", async () => {
  const dev = new FakeRm08("stock");
  let last = [0, 0];
  const { data, info } = await backupStock(dev.port(), (d, t) => (last = [d, t]));
  assert.equal(data.length, 0x10000);
  assert.equal(dev.cmds.filter((c) => c === 0x52).length, 2048);
  for (let a = 0; a < 0x10000; a += 32) if (!RAM_WINDOWS.includes(a)) assert.deepEqual(data.subarray(a, a + 32), dev.spi.subarray(a, a + 32));
  const j = JSON.parse(info);
  assert.equal(j.version, "Ver0.14SVer1.00");
  assert.equal(j.not_flash.length, 9);
  assert.equal(dev.state, 0);
  assert.deepEqual(new Set(dev.cmds), new Set([1, 2, 0x46, 0x52, 0x45]));
  assert.deepEqual(last, [0x10000, 0x10000]);
});

test("rm08usb: the backup refuses Ferrite", async () => {
  await assert.rejects(backupStock(new FakeRm08("ferrite").port()), /runs Ferrite/);
});

test("rm08usb: the update from stock: 'U', the bootloader again, every packet, finish", async () => {
  const dev = new FakeRm08("stock");
  const file = binxPack(image(20000));
  const log: string[] = [];
  await updateRm08(dev.port(), file, { log: (s) => log.push(s), backMs: 3000 });
  assert.ok(dev.finished);
  assert.deepEqual(dev.image, file);
  assert.equal(dev.count, file.length / 56);
  assert.equal(dev.ports.length, 2, "reopened once after 'U'");
  assert.match(log[0], /'U'/);
});

test("rm08usb: the update from Ferrite, and from a radio already in its bootloader", async () => {
  const fer = new FakeRm08("ferrite");
  await updateRm08(fer.port(), binxPack(image(3000)), { backMs: 3000 });
  assert.ok(fer.finished);
  const boot = new FakeRm08("bootloader");
  const log: string[] = [];
  await updateRm08(boot.port(), binxPack(image(3000)), { log: (s) => log.push(s) });
  assert.ok(boot.finished);
  assert.match(log[0], /bootloader already/);
  assert.equal(boot.ports.length, 1);
});

test("rm08usb: the update refuses a file that isn't an RM-08 image, before sending anything", async () => {
  const dev = new FakeRm08("stock");
  const bad = image(20000);
  bad.set(new TextEncoder().encode("RT-950      "), 0x7e0);
  assert.ok(binxProblems(bad).some((p) => p.includes("0x7e0")));
  await assert.rejects(updateRm08(dev.port(), bad), /Not an RM-08 update/);
  assert.equal(dev.sent.length, 0);
});

test("rm08usb: the flasher resends a lost reply and stops on an error", async () => {
  const dev = new FakeRm08("bootloader");
  dev.drop.set(5, 1);
  const file = binxPack(image(3000));
  const task = Rm08Task.flash(file);
  await runJob(dev.port(), task);
  assert.ok(dev.finished);
  assert.equal(dev.sent.filter((r) => decode(r)!.cmd === 3 && decode(r)!.arg === 5).length, 2);
  task.free();

  const dev2 = new FakeRm08("bootloader");
  dev2.error.set(5, 0xe4);
  const task2 = Rm08Task.flash(file);
  await assert.rejects(runJob(dev2.port(), task2), /packet 5/);
  assert.ok(!dev2.finished);
  task2.free();
});
