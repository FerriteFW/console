// The clean-install stages (86-89, FERRITE_RADIO_LOCKUPS=1): the radio states that stopped Console 0.9.10's Install
// (ferrite#446, console#167, decision 546), each made on the radio and installed through, with Alex at the radio for
// the cable and the power key. Shared parts: the gate, the prompts, the Install wizard as stage 70 opens it, and
// another firmware put on over Ferrite with ferrite's flash.py (only the MCU: Ferrite's data stays on the SPI chip,
// as Radtel's updater, SPARK or nicFW leave it).
import { type Locator, type Page, type TestInfo } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { allowUnsigned, disconnect, noSaveDialog, shot } from "../e2e/helpers";
import { expect, ferriteDir, flashing, python, type RadioConf, runDir, updateImage } from "./radio";

/** The clean-install stages run only when asked: they flash, and need someone at the radio. */
export const lockups = () => flashing() && process.env.FERRITE_RADIO_LOCKUPS === "1";

/** A line for the person at the radio, loud in the run's output. */
export function say(msg: string, aloud = false) {
  console.log(`\n>>> ${msg}\n`);
  // A step that can't wait for word through the chat: the Mac says it out loud.
  if (aloud && process.env.FERRITE_RADIO_SPEAK === "1") spawnSync("say", ["-v", "Samantha", msg.replace(/\(.*?\)/g, "")], { timeout: 15_000 });
}

/** The Install wizard as stage 70 opens it: the image to install and the reader under Advanced, then the cable. */
export async function openInstall(page: Page, info: TestInfo, tag: string): Promise<Locator> {
  const image = process.env.FERRITE_RADIO_INSTALL_IMAGE ?? updateImage();
  expect(existsSync(image), `the image to install: ${image}`).toBe(true);
  await noSaveDialog(page);
  await disconnect(page).catch(() => {}); // as openConsole: never navigate away from a connected page
  await page.goto(`/?bridge=${encodeURIComponent(process.env.FERRITE_E2E_BRIDGE!)}#install`);
  const wizard = page.getByRole("dialog", { name: "Install Ferrite" });
  await expect(wizard.getByRole("heading", { name: "Install Ferrite" })).toBeVisible();
  await allowUnsigned(page);
  await page.getByLabel("Ferrite file").setInputFiles(image);
  const reader = process.env.FERRITE_RADIO_READER ?? join(ferriteDir, "target", "ferrite-reader.btf");
  expect(existsSync(reader), `the reader image: ${reader} (tools/mkbtf.sh reader in ferrite)`).toBe(true);
  await page.getByLabel("Reader file").setInputFiles(reader);
  await expect(wizard.getByText("no reader image")).toHaveCount(0);
  await wizard.getByRole("button", { name: "Bridge" }).click();
  await expect(page.locator('[data-k="port"]')).toContainText("Bridge");
  await shot(page, info, `${tag}-connected`);
  return wizard;
}

const BOOT = "Power-cycle the radio into its bootloader now: off, hold the two lower side keys, on.";

/** Until `done` shows: when Console waits for the bootloader, the person at the radio is asked to start it by hand,
 *  and Try again is pressed for them (at most five tries), as stage 70 does for nicFW. */
export async function byHand(page: Page, wizard: Locator, done: Locator, ms: number) {
  const again = wizard.getByRole("button", { name: "Try again" });
  let told = false;
  for (let tries = 0, end = Date.now() + ms; Date.now() < end; ) {
    if (await done.isVisible()) return;
    const waiting = await wizard.getByText("Waiting for the bootloader").isVisible().catch(() => false);
    if (waiting && !told) say(BOOT, true);
    told = waiting;
    if (await again.isVisible().catch(() => false)) {
      expect(++tries, "the bootloader answered within five tries").toBeLessThanOrEqual(5);
      say(`${BOOT} (try ${tries + 1}: Console probes for a minute from now)`, true);
      await again.click();
      told = true;
    }
    await page.waitForTimeout(1000);
  }
  await expect(done).toBeVisible();
}

/** Back up the whole radio and save the backup (kept in the run folder), as stage 70 does. */
export async function backUpAndSave(page: Page, wizard: Locator, info: TestInfo, tag: string) {
  await wizard.getByRole("button", { name: "Back up the radio" }).click();
  const save = wizard.getByRole("button", { name: "Save the backup…" });
  await byHand(page, wizard, save, 15 * 60_000);
  // 0.9.10's lock-ups: the backup stopped at 100% or ended in Try again, or was refused as Ferrite's.
  await expect(wizard.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expect(wizard.getByRole("alert").filter({ hasText: "radio running Ferrite" })).toHaveCount(0);
  await expect(wizard.locator('[data-k="verified"]')).toContainText("matches the radio's");
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120_000 }), save.click()]);
  await dl.saveAs(join(runDir, `${tag}-${dl.suggestedFilename()}`));
  await wizard.getByRole("button", { name: "I have saved it" }).click();
  await expect(wizard.locator('[data-k="saved"]')).toContainText("saved");
  await shot(page, info, `${tag}-backed-up`);
}

/** Console's debug log, as About › Save debug info would save it. */
export const debugLog = async (page: Page) => ((await page.evaluate(() => (window as any).ferrite.debugLines())) as string[]).join("\n");

/** Another firmware over Ferrite with flash.py: only the MCU, Ferrite's data left on the SPI chip. */
export function flashMcuOnly(radio: RadioConf, btf: string) {
  expect(existsSync(btf), `the image: ${btf}`).toBe(true);
  const r = spawnSync(python(), [`${ferriteDir}/tools/flash.py`, "--wait", "120", radio.cable, btf, "--backup", radio.backup], { encoding: "utf8", timeout: 8 * 60_000 });
  const out = `${r.stdout}${r.stderr}`;
  console.log(out.trim().split("\n").slice(-3).join("\n"));
  expect(r.status, out).toBe(0);
}

/** A step done by hand at the radio: the run waits until `test-results/radio-run/<name>` exists (made when the person
 *  at the radio says it's done: `touch` it), then removes it. */
export async function done(page: Page, name: string, ask: string, ms = 20 * 60_000) {
  const { existsSync: has, rmSync } = await import("node:fs");
  const flag = join(runDir, name);
  rmSync(flag, { force: true });
  say(`${ask} [then: touch test-results/radio-run/${name}]`);
  for (const end = Date.now() + ms; !has(flag); ) {
    if (Date.now() > end) throw new Error(`no word that "${ask}" was done within ${ms / 60_000} minutes`);
    await page.waitForTimeout(1000);
  }
  rmSync(flag, { force: true });
}
