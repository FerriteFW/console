// src/lib/recordLength.ts (LINK-21): when the radio's record is another length than Console's, Write stays off and
// the page says which side to update: the radio when its firmware is older (shorter record), Console when newer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lengthNote } from "../../src/lib/recordLength.ts";

test("the same length: nothing to say", () => assert.equal(lengthNote(426, 426), ""));
test("a shorter record: the radio's firmware is older, update it", () => assert.match(lengthNote(425, 426), /firmware is older than this Console\. Update the radio/));
test("a longer record: the radio's firmware is newer, update Console", () => assert.match(lengthNote(427, 426), /firmware is newer than this Console\. Update Console/));
