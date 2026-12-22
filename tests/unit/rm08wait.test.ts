// The RM-08's waits (src/lib/rm08wait.ts) against the fake RM-08: the wait for the bootloader by EXIT + BAND, whose
// switched-off stock device's open never settled on Windows (console#247).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../../src/core-wasm/core.js";
import type { ReportPort } from "../../src/lib/transport/hidpipe.ts";
import { findAgain, keysPass, LIMITS, STOPPED, waitFor } from "../../src/lib/rm08wait.ts";
import { FakeRm08, type FakePort } from "./fakeRm08.ts";

initSync({ module: readFileSync(new URL("../../src/core-wasm/core_bg.wasm", import.meta.url)) });

// short limits: the tests' passes take a fraction of a second
LIMITS.open = 300;
LIMITS.close = 200;

/** The wait as Install from stock runs it (rm08install's bootloaderByKeys on waitLoop), from the stock device. */
function keysWait(dev: FakeRm08, stopped = () => false) {
  const lines: string[] = [];
  const log = (s: string) => lines.push(s);
  let again: () => Promise<ReportPort> = () => (dev.ports[0] as FakePort).reopen();
  const mute = { n: 0 };
  const run = waitFor("the bootloader (EXIT + BAND at power-on)", 20_000, (p) => keysPass(p, mute), {
    find: async (ms) => {
      const p = await findAgain(again, ms, stopped, log);
      again = () => p.reopen!();
      return p;
    },
    stopped,
    log,
  });
  return { run, lines };
}

test("rm08wait: EXIT + BAND: the switched-off stock device's open never settles; the wait looks past it and finds the bootloader (console#247)", async () => {
  const dev = new FakeRm08("stock");
  dev.bootAnswersCps = true; // as the RM-08's bootloader on the bench: the app's handshake ACKed, the version refused
  dev.offHangs = true;
  dev.port(); // the stock device Console found
  const { run, lines } = keysWait(dev);
  // the owner switches it off; 1.5 s later on again with EXIT and BAND held
  setTimeout(() => dev.switchOff(), 300);
  setTimeout(() => dev.switchOn("bootloader"), 1800);
  const got = await run;
  assert.equal(dev.mode, "bootloader");
  assert.ok(!(got.port as FakePort).gone && !(got.port as FakePort).closed);
  // each pass's reason in the debug log: stock still on, then the opens that never finished
  assert.ok(lines.some((l) => l.includes("stock answered: the radio isn't switched off yet")), lines.join("\n"));
  assert.ok(lines.some((l) => l.includes("didn't open")), lines.join("\n"));
});

test("rm08wait: EXIT + BAND: a bootloader that answers nothing (the contract's) is taken on the second silent pass", async () => {
  const dev = new FakeRm08("stock");
  dev.offHangs = true;
  dev.port();
  const { run } = keysWait(dev);
  setTimeout(() => dev.switchOff(), 300);
  setTimeout(() => dev.switchOn("bootloader"), 1200);
  const got = await run;
  assert.equal(dev.mode, "bootloader");
  assert.ok(!(got.port as FakePort).gone);
});

test("rm08wait: EXIT + BAND: Ferrite answering ends the wait with its reason", async () => {
  const dev = new FakeRm08("ferrite");
  dev.port();
  await assert.rejects(keysWait(dev).run, /Ferrite answered on USB, not the bootloader/);
});

test("rm08wait: EXIT + BAND: Cancel ends the wait while the open never settles", async () => {
  const dev = new FakeRm08("stock");
  dev.offHangs = true;
  dev.port();
  let stop = false;
  const { run } = keysWait(dev, () => stop);
  setTimeout(() => dev.switchOff(), 200);
  setTimeout(() => (stop = true), 1200);
  await assert.rejects(run, (e: Error) => e.message === STOPPED);
});
