// Stage 89 (FERRITE_RADIO_LOCKUPS=1): as stage 88 from another firmware: nicFW over Ferrite's data (MCU only; SPARK
// leaves the chip the same way, and we have no copy of it). nicFW doesn't answer stock's updater nudge, so the
// bootloader is started by hand when asked. The radio is turned off as it restarts after the erase (the person at the
// radio does it when asked): Install says the old data is already erased, and Install again goes on from there.
// Then the run's backup goes back on.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { disconnect, openConsole, shot } from "../e2e/helpers";
import { backUpAndSave, byHand, debugLog, done as handDone, flashMcuOnly, lockups, openInstall, say } from "./clean";
import { everythingFile, expect, nicfwBtf, stockBtf, test, stockMark } from "./radio";
import { existsSync, writeFileSync } from "node:fs";
import { connectFresh, finishSetup, inSetup, restoreRun } from "./restore";

test.skip(!lockups(), "the clean-install stages: FERRITE_RADIO_FLASH=1 FERRITE_RADIO_LOCKUPS=1, someone at the radio");
test.setTimeout(60 * 60_000);

test("nicFW over Ferrite's data: backed up, erased once ticked, a missed bootloader window survived", async ({ page, oracle, radio }, info) => {
  expect(existsSync(everythingFile()), "stage 50's backup (run the journey first)").toBe(true);
  writeFileSync(stockMark(), "lockups"); // off Ferrite's data for a while: a rerun keeps the run's start (setup.ts)
  oracle.restart();
  flashMcuOnly(radio, nicfwBtf());

  const w = await openInstall(page, info, "89");
  await backUpAndSave(page, w, info, "89");
  await expect(w.locator('[data-k="leftover"]')).toContainText("Old Ferrite data is on this radio's chip and will be erased");
  const go = w.getByRole("button", { name: "Erase old data and install" });
  await expect(go).toBeDisabled();
  await w.locator('[data-k="erase-ok"]').check();
  await expect(go, "enabled: a restorer is bundled (scripts/bundle-firmware.mjs)").toBeEnabled({ timeout: 30_000 });
  await go.click();

  // The bootloader window after the erase missed: the radio turned off as it restarts.
  // "Restarting into the bootloader…" shows for a moment only; with no one to miss the window, Done comes next.
  const restarting = w.getByText("Erased and read back. Restarting into the bootloader…");
  await byHand(page, w, process.env.FERRITE_RADIO_WINDOW === "1" ? restarting : page.getByRole("region", { name: "Installed" }), 15 * 60_000);
  // The missed window needs the radio off within a second or two of this (FERRITE_RADIO_WINDOW=1, someone right at it).
  if (process.env.FERRITE_RADIO_WINDOW === "1") say("Turn black off now. Leave it off.", true);
  const done = page.getByRole("region", { name: "Installed" });
  const missed = w.getByText(/old data is erased, but the radio didn't restart into its bootloader in time/);
  const which = await Promise.race([
    missed.waitFor({ timeout: 5 * 60_000 }).then(() => "missed", () => "none"),
    done.waitFor({ timeout: 5 * 60_000 }).then(() => "installed", () => "none"),
  ]);
  if (which === "installed") {
    // Too quick to catch: the radio restarted into the bootloader before it went off. Said, not failed.
    info.annotations.push({ type: "not hit", description: "the bootloader window after the erase: the radio restarted before it was turned off" });
    say("Too late: Ferrite went on before the radio was off. Turn black on normally if it's off.");
  } else {
    await shot(page, info, "89-window-missed");
    await handDone(page, "89-boot", "Start black in update mode: hold the two lower side keys and turn it on.");
    const again = w.getByRole("button", { name: /^(Try again|Erase old data and install)$/ }).first();
    await expect(again).toBeEnabled({ timeout: 60_000 });
    await again.click();
    await byHand(page, w, done, 20 * 60_000);
  }
  await expect(done).toContainText("The radio runs Ferrite v", { timeout: 15 * 60_000 });
  expect(await debugLog(page)).toContain("install: clean start: Ferrite sent");
  await shot(page, info, "89-installed");

});

// After the install, on a page of its own: the radio set up as new, the SSB patch kept, the run's backup back on.
test("after the clean install: first-run Setup, SSB kept, restored", async ({ page, oracle }, info) => {
  expect(await inSetup(page), "the radio starts its first-run Setup").toBe(true);
  // nicFW's flash left the SPI chip alone, so the patch stock put there should still be on it; if not, Add SSB.
  await openConsole(page, "firmware");
  await connectFresh(page);
  const card = page.getByRole("region", { name: "SSB" });
  const held = card.locator('[data-k="ssb-held"]');
  await expect(held).toContainText(/This radio has (no )?SSB/, { timeout: 30_000 });
  if ((await held.textContent())?.includes("no SSB")) {
    console.log("after nicFW: no SSB patch found; Add SSB from stock's .BTF");
    const btf = stockBtf();
    await page.getByLabel("Stock firmware for SSB").setInputFiles({ name: basename(btf), mimeType: "application/octet-stream", buffer: readFileSync(btf) });
    await expect(card.locator('[data-k="ssb-notice"]')).toContainText("SSB added and checked", { timeout: 5 * 60_000 });
  }
  await expect(held).toContainText("This radio has SSB", { timeout: 30_000 });
  await disconnect(page);

  await restoreRun(page, oracle, info, "89");
  await finishSetup(page, info, "89");
});
