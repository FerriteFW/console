// src/lib/acars.ts and the core's ACARS parsers (core/src/acars.rs, through the wasm): Decoders › ACARS reads the
// radio's list (LINK-77): the header, each message, a long text in steps of 194 characters (ACARS-2.4), a text
// already read kept; then the rows with text only (ACARS-4.2), the text's first line, a data report's kind and size
// (ACARS-4.3). The bytes here are built from the manual's layout (Appendix G, "ACARS"), not from the core.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { airlineOf, firstLine, keyOf, readAcars, rowText, shownRows, who, type AcarsParse } from "../../src/lib/acars.ts";
import type { AcarsHead, AcarsMessage } from "../../src/lib/core.ts";

const js = new URL("../../src/core-wasm/core.js", import.meta.url);
const skip = !existsSync(js) && "no core build (npm run wasm)";
async function core() {
  const m = await import(js.href);
  m.initSync({ module: readFileSync(new URL("../../src/core-wasm/core_bg.wasm", import.meta.url)) });
  return m;
}

const le32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const pad = (s: string, n: number, c = 0) => [...ascii(s), ...Array(n - s.length).fill(c)];
const head = (listening: boolean, f10: number, count: number, version: number) => [listening ? 1 : 0, ...le32(f10), count, ...le32(version)];

type M = { ago: number; flags: number; label: string; reg: string; flight: string; msgno: string; text: string };
/** A message answer as Appendix G lays it out: the header, the 36 fixed bytes, the text from `offset` (194 at most). */
function answer(h: number[], m: M, offset = 0): Uint8Array {
  const label = m.label === "_d" ? [0x5f, 0x7f] : ascii(m.label);
  const reg = pad(".".repeat(7 - m.reg.length) + m.reg, 7);
  const text = ascii(m.text);
  return new Uint8Array([
    ...h,
    ...le32(m.ago),
    m.flags,
    ...label,
    0x32, 0x15, 0x33, 1, 0, 0, // mode '2', NAK, block '3', 1 block, no repeats, no bad parity
    ...le32(13_155_000),
    ...reg,
    ...pad(m.flight, 6),
    ...pad(m.msgno, 4),
    text.length & 255, text.length >> 8,
    ...text.slice(offset, offset + 194),
  ]);
}

const base: M = { ago: 75, flags: 0, label: "H1", reg: "C-FIUA", flight: "AC0115", msgno: "M01A", text: "POSN49123W123158\r\nFOB 182" };

test("the core reads the manual's layout: header, fields, flags, labels", { skip }, async () => {
  const c = await core();
  const h: AcarsHead = JSON.parse(c.acars_head(new Uint8Array(head(true, 13_155_000, 3, 0x01020304))));
  assert.deepEqual(h, { listening: true, hz: 131_550_000, count: 3, version: 0x01020304 });
  assert.equal(JSON.parse(c.acars_head(new Uint8Array(9))), null, "short");
  const m: AcarsMessage = JSON.parse(c.acars_message(answer(head(true, 13_155_000, 1, 1), base)));
  assert.equal(m.ago_s, 75);
  assert.deepEqual([m.flight, m.reg, m.msgno, m.airline, m.label, m.tag, m.meaning], ["AC0115", "C-FIUA", "M01A", "AC", "H1", "TEXT", "Message to/from crew"]);
  assert.deepEqual([m.crc_ok, m.up, m.data, m.hz, m.text_len, m.text], [true, false, false, 131_550_000, base.text.length, base.text]);
  const ack: AcarsMessage = JSON.parse(c.acars_message(answer(head(false, 0, 1, 1), { ...base, flags: 1 | 2, label: "_d", flight: "", text: "" })));
  assert.deepEqual([ack.crc_ok, ack.up, ack.label, ack.meaning, ack.flight, ack.airline], [false, true, "_d", "General response", "", ""]);
  assert.deepEqual([...c.acars_request(undefined, 0)], []);
  assert.deepEqual([...c.acars_request(2, 388)], [2, 0x84, 0x01]);
});

test("a long joined message is read whole in steps of 194, through the core", { skip }, async () => {
  const c = await core();
  const long = Array.from({ length: 700 }, (_, i) => String.fromCharCode(65 + (i % 26))).join("");
  const asked: [number | undefined, number | undefined][] = [];
  const h = head(true, 13_155_000, 2, 9);
  const msgs: M[] = [{ ...base, text: long }, { ...base, ago: 300, flight: "WS1702", label: "QB", text: "OFF 0706 CYVR/CYYC" }];
  const ask = async (i?: number, o?: number) => {
    asked.push([i, o]);
    return i === undefined ? new Uint8Array(h) : answer(h, msgs[i], o);
  };
  const parse: AcarsParse = { head: (b) => JSON.parse(c.acars_head(b)), message: (b) => JSON.parse(c.acars_message(b)) };
  const got = await readAcars(ask, parse, [], 1_000_000);
  assert.equal(got.rows.length, 2);
  assert.equal(got.rows[0].text, long);
  assert.equal(got.rows[0].at, 1_000_000 - 75_000);
  assert.deepEqual(asked, [[undefined, undefined], [0, 0], [0, 194], [0, 388], [0, 582], [1, 0]]);
  // read again: the long text kept, not asked for again
  asked.length = 0;
  const again = await readAcars(ask, parse, got.rows, 1_000_500);
  assert.equal(again.rows[0].text, long);
  assert.deepEqual(asked, [[undefined, undefined], [0, 0], [1, 0]]);
});

const msg = (over: Partial<AcarsMessage>): AcarsMessage => ({
  ago_s: 0, crc_ok: true, up: false, cut: false, gaps: false, data: false, label: "H1", tag: "TEXT", meaning: "Message to/from crew",
  kind: "", mode: "2", block: "1", blocks: 1, repeats: 0, parity: 0, hz: 131_550_000, reg: "C-FGKZ", flight: "AC0322",
  msgno: "M03A", airline: "AC", text_len: 0, text: "", ...over,
});

test("only messages with text: words, not acknowledgements or data (ACARS-4.2)", () => {
  const words = msg({ text: "REQ WX", text_len: 6 });
  const ack = msg({ label: "_d", meaning: "General response" });
  const data = msg({ data: true, kind: "Aircraft data report", text: "#DFB...", text_len: 512 });
  assert.deepEqual(shownRows([words, ack, data], false), [words, ack, data]);
  assert.deepEqual(shownRows([words, ack, data], true), [words]);
});

test("a row's text: the first line, the label's meaning, a data report's kind and size (ACARS-4.3)", () => {
  assert.equal(firstLine("\r\n  POS N4912 \r\nFL120"), "POS N4912");
  assert.equal(firstLine(""), "");
  assert.equal(rowText(msg({ text: "\nMETAR CYVR\nBKN030", text_len: 18 })), "METAR CYVR");
  assert.equal(rowText(msg({ label: "Q0", meaning: "Link test" })), "Link test");
  assert.equal(rowText(msg({ data: true, kind: "Aircraft data report", text_len: 512 })), "Aircraft data report · 512 characters");
});

test("who and the airline", () => {
  assert.equal(who(msg({})), "AC0322");
  assert.equal(who(msg({ flight: "" })), "C-FGKZ");
  assert.equal(who(msg({ flight: "", reg: "" })), "?");
  assert.equal(airlineOf(msg({}), { AC: "Air Canada" }), "Air Canada");
  assert.equal(airlineOf(msg({ airline: "" }), { AC: "Air Canada" }), "");
  assert.equal(airlineOf(msg({}), {}), "");
});

test("the same message read again keeps its key while its age drifts", () => {
  const m = msg({ text_len: 6 });
  assert.equal(keyOf(m, 1_000_000), keyOf(m, 1_001_000));
  assert.notEqual(keyOf(m, 1_000_000), keyOf({ ...m, msgno: "M04A" }, 1_000_000));
});

test("a not found part-way is thrown for the caller to read again", async () => {
  const parse: AcarsParse = {
    head: () => ({ listening: false, hz: 0, count: 2, version: 1 }),
    message: () => msg({}),
  };
  const err = Object.assign(new Error("not found"), { status: 8 });
  const ask = async (i?: number) => {
    if (i === 1) throw err;
    return new Uint8Array();
  };
  await assert.rejects(readAcars(ask, parse), (e) => e === err);
});
