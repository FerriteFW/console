// src/lib/rm08steps.ts: the RM-08 wizards' pages: which one shows, Next and Back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { back, next, reach, shown, STEPS, type Facts } from "../../src/lib/rm08steps.ts";

const none: Facts = {
  warned: true,
  readerOk: false,
  backup: false,
  backupFromFile: false,
  saved: false,
  ferriteIn: false,
  restoreFiles: false,
  updateFile: false,
  done: { backup: false, install: false, restore: false, update: false },
};
const f = (o: Partial<Facts>): Facts => ({ ...none, ...o, done: { ...none.done, ...(o.done ?? {}) } });

test("rm08 steps: the three wizards' pages", () => {
  assert.deepEqual(STEPS.install, ["Your radio", "Back up", "Save the backup", "Install", "Done"]);
  assert.equal(STEPS.restore.length, 3);
  assert.equal(STEPS.update.length, 3);
});

test("rm08 steps: install goes no further than what is done", () => {
  assert.equal(reach("install", none), 0); // no reader: nothing to back up with
  assert.equal(reach("install", f({ readerOk: true })), 1);
  assert.equal(reach("install", f({ readerOk: true, backup: true })), 2); // taken, not saved: Save
  assert.equal(reach("install", f({ readerOk: true, backup: true, saved: true })), 3);
  assert.equal(reach("install", f({ backup: true, backupFromFile: true })), 3); // a backup from a file needs no saving
  assert.equal(reach("install", f({ ferriteIn: true })), 3); // a reload after Ferrite went in: its parts
  assert.equal(reach("install", f({ done: { install: true } })), 4);
  // a reload at Install with the backup gone: back at Back up
  assert.equal(shown("install", 3, f({ readerOk: true })), 1);
});

test("rm08 steps: install waits for its warning to be ticked", () => {
  const ready = { readerOk: true, backup: true, backupFromFile: true, warned: false };
  assert.equal(next("install", 0, f({ readerOk: true, warned: false })), null);
  assert.equal(next("install", 0, f(ready)), null); // a backup from a file doesn't skip it
  assert.equal(next("install", 0, f({ ...ready, warned: true })), 3);
  assert.equal(shown("install", 3, f({ warned: false, ferriteIn: true })), 3); // a cut install is finished, not asked again
  assert.equal(next("restore", 0, f({ restoreFiles: true, warned: false })), 1); // the way back to stock never waits
});

test("rm08 steps: a running job shows its own page", () => {
  assert.equal(shown("install", 0, f({ readerOk: true }), "backup"), 1);
  assert.equal(shown("install", 0, none, "install"), 3);
  assert.equal(shown("restore", 0, none, "restore"), 1);
  assert.equal(shown("update", 0, none, "update"), 1);
});

test("rm08 steps: Next and Back skip the backup steps with a backup from a file", () => {
  const file = f({ readerOk: true, backup: true, backupFromFile: true });
  assert.equal(next("install", 0, file), 3);
  assert.equal(back("install", 3, file), 0);
  const taken = f({ readerOk: true, backup: true });
  assert.equal(next("install", 1, taken), 2);
  assert.equal(next("install", 2, taken), null); // not saved yet
  assert.equal(back("install", 3, f({ readerOk: true, backup: true, saved: true })), 2);
  assert.equal(next("restore", 0, none), null);
  assert.equal(next("restore", 0, f({ restoreFiles: true })), 1);
  assert.equal(next("restore", 1, f({ restoreFiles: true })), null); // Done only by the job
  assert.equal(next("update", 0, f({ updateFile: true })), 1);
});
