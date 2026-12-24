// One Console for every radio (core/src/model.rs): the RT-950 Pro's core and the RM-08's (scripts/build-wasm.mjs)
// carry the same table of radios, each was built for its own radio, and HELLO's trailing model byte names the radio.
// The RM-08's core is ferrite's crates built with `radio-rm08`: its demo radio says so on the wire.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const rm08Js = new URL("../../src/core-wasm/core-rm08.js", import.meta.url);
const skip = !existsSync(rm08Js) && "no RM-08 core build (npm run wasm)";

async function load(name: string) {
  const m = await import(new URL(`../../src/core-wasm/${name}.js`, import.meta.url).href);
  m.initSync({ module: readFileSync(new URL(`../../src/core-wasm/${name}_bg.wasm`, import.meta.url)) });
  return m;
}

test("each core is built for its radio, and both know both radios alike", { skip }, async () => {
  const rt = await load("core");
  const rm = await load("core-rm08");
  assert.equal(rt.built_for(), 1);
  assert.equal(rm.built_for(), 2);
  assert.equal(rt.models(), rm.models(), "one table in both builds");
  const models = JSON.parse(rm.models());
  const rm08 = models.find((m: { id: number }) => m.id === 2);
  assert.deepEqual(
    [rm08.name, rm08.screen, rm08.app_base, rm08.tag, rm08.update, rm08.spi_writes, rm08.supply],
    ["RM-08", [320, 240], 0x0800_4000, "C8000       ", "binx", true, { kind: "fixed", amber_mv: 11_700, red_mv: 10_600 }],
  );
  const rt950 = models.find((m: { id: number }) => m.id === 1);
  assert.deepEqual([rt950.screen, rt950.update, rt950.spi_writes, rt950.supply.kind], [[240, 320], "btf", true, "battery"]);
  // The RM-08's own key names have their codes in either core (Console sends them to an RM-08 whichever is loaded).
  for (const core of [rt, rm]) {
    assert.deepEqual(Array.from(core.key_payload("PUSH", "long")), [29, core.key_payload("MENU", "long")[1]]);
    assert.deepEqual(JSON.parse(core.protocol()).keysRm08, ["FMENU", "FEXIT", "PUSH", "BAND", "DASH", "APRS"]);
  }
});

test("HELLO: no model byte is an RT-950 Pro; the RM-08 appends 2", { skip }, async () => {
  const rt = await load("core");
  const lp = (s: string) => [s.length, ...new TextEncoder().encode(s)];
  const hello = [1, 240, 1, ...lp("0.9.9"), 0x01, 0, 3, 3, 0x78, 0x56, 0x34, 0x12];
  assert.equal(JSON.parse(rt.parse_hello(new Uint8Array(hello))).model, 1);
  assert.equal(JSON.parse(rt.parse_hello(new Uint8Array([...hello, 2]))).model, 2);
});
