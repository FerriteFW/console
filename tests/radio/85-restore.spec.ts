// Stage 85 (only after a stock round, stages 60-70): the run's backup back on the radio, as a user restoring after a
// reinstall: everything.ferrite (stage 50) opened on Radio Settings and written while the radio still waits in its
// first-run Setup (the region left to the radio: LINK-21.4), then on Channels & Zones and written; then Setup
// finished on the radio.
// The radio answers over Bluetooth again (its Bluetooth setting is back), and stage 90 checks it holds what it began
// with.
import { existsSync } from "node:fs";
import { everythingFile, expect, stockRound, test } from "./radio";
import { finishSetup, restoreRun } from "./restore";

test.skip(!stockRound(), "only after Back to stock and Install: FERRITE_RADIO_FLASH=1 FERRITE_RADIO_STOCK=1");
test.setTimeout(15 * 60_000);

test("restore: the run's backup written back, settings then channels", async ({ page, oracle }, info) => {
  expect(existsSync(everythingFile()), "stage 50's backup").toBe(true);
  await restoreRun(page, oracle, info);
});

// Then, as the owner does at the radio after the restore (the install chapter): OK through its first-run Setup,
// choosing the backup's Region on its page. The steps are in restore.ts.
test("setup: the radio's first-run Setup finished, the backup's Region chosen", async ({ page }, info) => {
  expect(existsSync(everythingFile()), "stage 50's backup").toBe(true);
  if (!(await finishSetup(page, info))) test.skip(true, "the radio isn't in Setup: nothing to finish");
});
