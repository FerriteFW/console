// Stage 88 (FERRITE_RADIO_LOCKUPS=1): ferrite#446, the radio that went from Ferrite to stock with Radtel's updater.
// Stock goes on over the MCU only (flash.py, as the updater does), so Ferrite's data stays on the SPI chip. Console
// 0.9.10 refused every backup of that radio as "a radio running Ferrite". Now (BACKUP-1.6, BACKUP-2.2, decision 546)
// the backup completes and is saved, the old data is named, and Install waits for its tick, then erases Ferrite's
// data and installs. The cable is pulled during the erase (the person at the radio does it when asked): Install
// again finds the restorer still running and goes on. Then the run's backup goes back on.
import { disconnect, openConsole, shot } from "../e2e/helpers";
import { backUpAndSave, byHand, debugLog, done as handDone, flashMcuOnly, lockups, openInstall, say } from "./clean";
import { everythingFile, expect, stockBtf, test, stockMark } from "./radio";
import { existsSync, writeFileSync } from "node:fs";
import { connectFresh, finishSetup, inSetup, restoreRun } from "./restore";

test.skip(!lockups(), "the clean-install stages: FERRITE_RADIO_FLASH=1 FERRITE_RADIO_LOCKUPS=1, someone at the radio");
test.setTimeout(14 * 60 * 60_000); // it may wait hours for the person at the radio to come back

test("#446: stock over Ferrite's data; the backup saved, the old data erased once ticked, a pulled cable survived", async ({ page, oracle, radio }, info) => {
  expect(existsSync(everythingFile()), "stage 50's backup (run the journey first)").toBe(true);
  // A break between stages: nothing starts until the person at the radio is back.
  await handDone(page, "88-go", "Paused before stage 88 (stock over Ferrite's data). Say when you're back at the radio.", 13 * 60 * 60_000);
  writeFileSync(stockMark(), "lockups"); // off Ferrite's data for a while: a rerun keeps the run's start (setup.ts)
  oracle.restart(); // the radio leaves Ferrite
  flashMcuOnly(radio, stockBtf());

  const w = await openInstall(page, info, "88");
  await expect(w.locator('[data-k="ferrite-answered"]')).toHaveCount(0);
  await backUpAndSave(page, w, info, "88");
  // Whether the backup finds the patch in stock's image depends on stock's menu icons being in place; the radio's own
  // copy on the chip (0x8000) is outside the erase either way, and the Firmware page checks it after the install.
  console.log(`  ssb at backup: ${await w.locator('[data-k="ssb"]').textContent()}`);
  const left = w.locator('[data-k="leftover"]');
  await expect(left).toContainText("Old Ferrite data is on this radio's chip and will be erased");
  await expect(left).toContainText("If this radio runs Ferrite and works, stop here");
  const go = w.getByRole("button", { name: "Erase old data and install" });
  await expect(go).toBeDisabled(); // never the default
  await expect(w.locator('[data-k="install-block"]')).toContainText("Tick the box");
  await shot(page, info, "88-leftover");
  await w.locator('[data-k="erase-ok"]').check();
  await expect(go, "enabled: a restorer is bundled (scripts/bundle-firmware.mjs)").toBeEnabled({ timeout: 30_000 });
  await go.click();

  // The cable pulled during the erase (FERRITE_RADIO_PULL=1 only: the test bridge on macOS doesn't notice a pulled
  // cable, so Console never sees it go; a hand check in the desktop app covers it).
  if (process.env.FERRITE_RADIO_PULL === "1") {
    await expect(w.getByText(/Erasing Ferrite's old data/)).toBeVisible({ timeout: 10 * 60_000 });
    say("Pull black's cable now. Leave the radio on.", true);
    const gone = w.getByText(/The install stopped|The cable went away|didn't answer|Start Install again/).first();
    await expect(gone).toBeVisible({ timeout: 120_000 });
    await shot(page, info, "88-cable-pulled");
    await handDone(page, "88-plugged", "Plug black's cable back in (the same USB socket).");
    // Connected again if Console asks for it; then Try again, as the stop note says.
    const bridge = w.getByRole("button", { name: "Bridge", exact: true });
    if (await bridge.isVisible().catch(() => false)) await bridge.click();
    const again = w.getByRole("button", { name: /^(Try again|Erase old data and install)$/ }).first();
    await expect(again).toBeEnabled({ timeout: 60_000 });
    await again.click();
  }
  const done = page.getByRole("region", { name: "Installed" });
  await byHand(page, w, done, 20 * 60_000);
  await expect(done).toContainText("The radio runs Ferrite v", { timeout: 15 * 60_000 });
  const log = await debugLog(page);
  if (process.env.FERRITE_RADIO_PULL === "1") expect(log.match(/install: clean start: the restorer/g)?.length ?? 0, "Install ran twice").toBeGreaterThanOrEqual(2);
  expect(log).toContain("install: clean start: Ferrite sent");
  expect(log).toMatch(/backup: step:/);
  console.log(log.split("\n").filter((l) => /clean start|backup: step:/.test(l)).join("\n"));
  await shot(page, info, "88-installed");

});

// After the install, on a page of its own: the radio set up as new, the SSB patch kept, the run's backup back on.
test("after the clean install: first-run Setup, SSB kept, restored", async ({ page, oracle }, info) => {
  // First boot formats: Setup, no reboot loop; the SSB patch kept.
  expect(await inSetup(page), "the radio starts its first-run Setup").toBe(true);
  await openConsole(page, "firmware");
  await connectFresh(page);
  await expect(page.getByRole("region", { name: "SSB" }).locator('[data-k="ssb-held"]')).toContainText("This radio has SSB", { timeout: 30_000 });
  await disconnect(page);

  await restoreRun(page, oracle, info, "88");
  await finishSetup(page, info, "88");
});
