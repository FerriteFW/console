// Stage 86 (FERRITE_RADIO_LOCKUPS=1): a working Ferrite radio started in update mode, as owners often do before an
// install or update (BACKUP-1.6, decision 546). Console 0.9.10 took it for a radio without Ferrite. Now Install says
// to start it normally first, offers nothing to back up, and writes nothing; started normally, the radio answers as
// Ferrite and Install hands it to Update. The radio ends as it began.
import { shot } from "../e2e/helpers";
import { lockups, openInstall, say, debugLog } from "./clean";
import { expect, startSnapshot, test } from "./radio";

test.skip(!lockups(), "the clean-install stages: FERRITE_RADIO_FLASH=1 FERRITE_RADIO_LOCKUPS=1, someone at the radio");
test.setTimeout(20 * 60_000);

/** Opens Install until `note` shows (each open probes the radio once), asking the person at the radio meanwhile. */
async function until(page: Parameters<typeof openInstall>[0], info: Parameters<typeof openInstall>[1], tag: string, k: string, ask: string) {
  for (let i = 0, end = Date.now() + 8 * 60_000; Date.now() < end; i++) {
    if (i % 3 === 0) say(ask);
    const w = await openInstall(page, info, tag);
    const note = w.locator(`[data-k="${k}"]`);
    if (await note.waitFor({ timeout: 25_000 }).then(() => true, () => false)) return { w, note };
  }
  throw new Error(`no ${k} note within 8 minutes`);
}

test("update mode: a Ferrite radio in its bootloader is asked to start normally; nothing written", async ({ page, oracle }, info) => {
  oracle.restart(); // the radio leaves Ferrite for its bootloader
  const { w, note } = await until(page, info, "86-boot", "update-mode", "Put black in update mode now: off, hold the two lower side keys, on. Leave it there.");
  await expect(note).toContainText("Your radio is in update mode. If it runs Ferrite, turn it off and on normally");
  await expect(w.getByRole("button", { name: "Back up the radio" })).toHaveCount(0);
  expect(await debugLog(page)).toContain("the radio is in update mode already");
  await shot(page, info, "86-update-mode");

  // The owner does as told: started normally, the radio answers as Ferrite and goes to Update.
  const again = await until(page, info, "86-normal", "ferrite-answered", "Now turn black off, then on normally (no keys held).");
  await expect(again.note).toContainText("This radio runs Ferrite");
  await expect(again.w.getByRole("button", { name: "Back up the radio" })).toHaveCount(0);
  expect(await debugLog(page)).toContain("answered: Update");
  await shot(page, info, "86-ferrite-answered");

  oracle.restart();
  expect(await oracle.used("channel"), "nothing written: the channels as at the start").toEqual(startSnapshot().channels);
});
