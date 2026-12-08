// Stage 87 (FERRITE_RADIO_LOCKUPS=1): Start fresh on a radio that answers as Ferrite (BACKUP-2.3, decision 546):
// behind its barrier (a codeplug offered first, a tick, a button that says what it does), backed up like any install,
// Ferrite's data erased by the restorer (never calibration, the trims or the SSB patch), Ferrite sent. The radio
// starts its first-run Setup, empty; the run's backup goes back on and Setup is finished, as an owner does.
import { disconnect, openConsole, shot } from "../e2e/helpers";
import { backUpAndSave, byHand, debugLog, lockups, openInstall } from "./clean";
import { everythingFile, expect, runDir, test, stockMark } from "./radio";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { connectFresh, finishSetup, inSetup, restoreRun, step } from "./restore";

test.skip(!lockups(), "the clean-install stages: FERRITE_RADIO_FLASH=1 FERRITE_RADIO_LOCKUPS=1, someone at the radio");
test.setTimeout(45 * 60_000);

test("start fresh: the barrier, the backup, Ferrite's data erased, a radio set up as new; then restored", async ({ page, oracle }, info) => {
  expect(existsSync(everythingFile()), "stage 50's backup (run the journey first)").toBe(true);
  writeFileSync(stockMark(), "lockups"); // off Ferrite's data for a while: a rerun keeps the run's start (setup.ts)
  const w = await openInstall(page, info, "87");
  await expect(w.locator('[data-k="ferrite-answered"]')).toContainText("This radio runs Ferrite", { timeout: 30_000 });
  const fresh = w.locator('[data-k="start-fresh"]');
  await fresh.locator("summary").click();
  await expect(fresh).toContainText("This erases every channel, zone, setting, contact and message on the radio");
  await expect(fresh.getByRole("button", { name: "Save a codeplug first" })).toBeVisible();
  const go = fresh.getByRole("button", { name: "Erase everything and reinstall" });
  await expect(go).toBeDisabled(); // the barrier: never the default
  await shot(page, info, "87-barrier");
  await w.locator('[data-k="fresh-ok"]').check();
  await go.click();
  oracle.restart(); // the radio leaves Ferrite for the reader

  await backUpAndSave(page, w, info, "87");
  const left = w.locator('[data-k="leftover"]');
  await expect(left).toContainText("Start fresh: everything on the radio will be erased");
  const erase = w.getByRole("button", { name: "Erase old data and install" });
  await expect(erase, "enabled: a restorer is bundled (scripts/bundle-firmware.mjs)").toBeEnabled({ timeout: 30_000 });
  await erase.click();
  const done = page.getByRole("region", { name: "Installed" });
  await byHand(page, w, done, 20 * 60_000);
  await expect(done).toContainText("The radio runs Ferrite v", { timeout: 15 * 60_000 });
  const log = await debugLog(page);
  writeFileSync(join(runDir, "87-debug.txt"), log); // what Console did, as About › Save debug info has it
  expect(log).toContain("start fresh on Ferrite");
  expect(log).toContain("install: clean start: Ferrite sent");
  await shot(page, info, "87-installed");

  // The image that went on is the one Install was given (the radio's hello says unofficial for a local build).
  oracle.restart();
});

// After the install, on a page of its own: the radio set up as new, the SSB patch kept, the run's backup back on.
test("after the clean install: first-run Setup, SSB kept, restored", async ({ page, oracle }, info) => {
  // Set up as new: its first-run Setup, the SSB patch kept.
  expect(await inSetup(page), "the radio starts its first-run Setup").toBe(true);
  step("the SSB card");
  await openConsole(page, "firmware");
  await connectFresh(page);
  await expect(page.getByRole("region", { name: "SSB" }).locator('[data-k="ssb-held"]')).toContainText("This radio has SSB", { timeout: 30_000 });
  await disconnect(page);

  await restoreRun(page, oracle, info, "87");
  await finishSetup(page, info, "87");
});
