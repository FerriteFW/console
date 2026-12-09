// Stage 86 (FERRITE_RADIO_LOCKUPS=1): a working Ferrite radio started in update mode, as owners often do before an
// install or update (BACKUP-1.6, decision 546). Console 0.9.10 took it for a radio without Ferrite. Now Install says
// to start it normally first, offers nothing to back up, and writes nothing; started normally, Connect again finds
// Ferrite and Install hands it to Update. The radio ends as it began. The hand steps wait for word they're done.
import { rmSync, writeFileSync } from "node:fs";
import { shot } from "../e2e/helpers";
import { debugLog, done, lockups, openInstall } from "./clean";
import { expect, startSnapshot, stockMark, test } from "./radio";

test.skip(!lockups(), "the clean-install stages: FERRITE_RADIO_FLASH=1 FERRITE_RADIO_LOCKUPS=1, someone at the radio");
test.setTimeout(30 * 60_000);

test("update mode: a Ferrite radio in its bootloader is asked to start normally; nothing written", async ({ page, oracle }, info) => {
  writeFileSync(stockMark(), "lockups"); // off Ferrite for a while: a rerun keeps the run's start (setup.ts)
  oracle.restart();
  await done(page, "86-boot", "Put black in update mode (off, hold the two lower side keys, on) and leave it there.");
  const w = await openInstall(page, info, "86");
  const note = w.locator('[data-k="update-mode"]');
  await expect(note).toContainText("Your radio is in update mode. If it runs Ferrite, turn it off and on normally", { timeout: 60_000 });
  await expect(w.getByRole("button", { name: "Back up the radio" })).toHaveCount(0);
  expect(await debugLog(page)).toContain("the radio is in update mode already");
  await shot(page, info, "86-update-mode");

  // The owner does as told: started normally, Connect again finds Ferrite and goes to Update.
  await done(page, "86-normal", "Turn black off, then on normally (no keys held), to its Home screen.");
  await note.getByRole("button", { name: "Connect again" }).click();
  const ans = w.locator('[data-k="ferrite-answered"]');
  await expect(ans).toContainText("This radio runs Ferrite", { timeout: 60_000 });
  await expect(w.getByRole("button", { name: "Back up the radio" })).toHaveCount(0);
  expect(await debugLog(page)).toMatch(/answered: Update/);
  await shot(page, info, "86-ferrite-answered");
  await w.getByRole("button", { name: "Cancel" }).click();

  rmSync(stockMark(), { force: true });
  oracle.restart();
  expect(await oracle.used("channel"), "nothing written: the channels as at the start").toEqual(startSnapshot().channels);
});
