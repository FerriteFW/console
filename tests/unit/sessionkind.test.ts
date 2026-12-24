// src/lib/sessionkind.ts: which radio a session can be, and the Bluetooth note (ferrite LINK-36.2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { bluetoothNote, rt950Session } from "../../src/lib/sessionkind.ts";

test("the cable is the RT-950 Pro's; Bluetooth is whoever answers", () => {
  assert.equal(rt950Session("cable", null, true), true);
  assert.equal(rt950Session("bluetooth", null, false), true, "a release build knows one radio there");
  assert.equal(rt950Session("bluetooth", null, true), false, "not answered yet: the RM-08's pick stays");
  assert.equal(rt950Session("bluetooth", 1, true), true);
  assert.equal(rt950Session("bluetooth", 2, true), false, "never the RT-950 Pro's firmware pages for an RM-08");
  assert.equal(rt950Session("usb", 2, true), false);
  assert.equal(rt950Session(null, null, true), false);
});

test("an RM-08 on Bluetooth isn't said to run at 9600", () => {
  assert.equal(bluetoothNote(9600, 2), "Bluetooth");
  assert.equal(bluetoothNote(9600, 1), "Bluetooth at 9600");
  assert.equal(bluetoothNote(115200, 1), "Bluetooth at 115200");
  assert.equal(bluetoothNote(0, 1), "");
});
