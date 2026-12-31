// Another radio's file (src/lib/moved.ts): which radio it is from, and the note's words.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { movedNote, on125, partModel } from "../../src/lib/moved.ts";

const settings = (rows: string[], radio = {}) =>
  JSON.stringify({ format: "ferrite-console-settings", version: 1, radio, settings: Object.fromEntries(rows.map((r) => [r, "1"])) });

test("a file says its radio; a settings file from before says it by its menu", () => {
  assert.equal(partModel(settings(["0 7 1 1 Theme"], { model: "rm08" })), "rm08");
  assert.equal(partModel(settings(["0 7 1 1 Theme"])), "rt950");
  assert.equal(partModel(settings(["0 3 9 5 BT volume", "0 7 1 1 Theme"])), "rm08");
  const channels = readFileSync(new URL("../../core/tests/fixtures/codeplug/channels.json", import.meta.url), "utf8");
  assert.equal(partModel(channels), "", "a channels file from before doesn't say");
  assert.equal(partModel("not JSON"), "");
});

test("the note names what doesn't carry over, or says all of it does", () => {
  assert.equal(
    movedNote("This file", "RT-950 Pro", "RM-08", ["0 7 7 1 Battery Save", "0 7 7 3 Auto below"]),
    "This file is from an RT-950 Pro. Not carried over: 0 7 7 1 Battery Save, 0 7 7 3 Auto below. This RM-08 keeps its own for these; the rest carries over.",
  );
  assert.equal(movedNote("This table", "RM-08", "RT-950 Pro", []), "This table is from an RM-08. All of it carries over to this RT-950 Pro.");
});

test("the channels that transmit on 1.25 m", () => {
  const c = (number: number, rx: string, duplex = "", offset = "", rx_only = false) => ({ number, name: `C${number}`, rx, duplex, offset, rx_only });
  const list = [c(1, "146.520"), c(2, "223.500"), c(3, "224.100", "-", "1.6"), c(4, "223.500", "", "", true), c(5, "145.000", "split", "222.500"), c(6, "446.000")];
  assert.deepEqual(on125(list), ["Ch 2 C2", "Ch 3 C3", "Ch 5 C5"]);
});
