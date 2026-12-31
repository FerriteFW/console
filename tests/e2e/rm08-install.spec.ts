import { createZip } from "../../src/lib/zip";
import { createHash } from "node:crypto";
// The RM-08 from stock to Ferrite and back over its USB (BACKUP-16, UPD-31 – UPD-36), against the fake RM-08
// (tools/fakerm08.py behind the bridge, its console pipe to the RM-08's simulator): the whole-chip backup through the
// reader image (the MCU's flash read twice, the SPI flash by fdumpz and the radio's flashcrc), the install from an
// update file for both radios (ferrite-update-2: its RM-08 entry and its parts; a language pack through the API, not
// offered in the UI yet), the update, and back to stock (the restorer's STOCK_RESTORE, FINISH into the bootloader, stock's app with its
// icons from the backup); the clean install's erase. Every file is the tests' own (tests/e2e/rm08files.py): nothing
// of Radtel's or of a radio's. Screenshots also go to console-shots/ (rm08-*.png).
import { closeWelcome, expect, noSaveDialog, onRadio, shot, test } from "./helpers";
import { ferriteDir, startRm08Bridge, type Bridges } from "./procs";
import type { Page, TestInfo } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test.skip(onRadio(), "the fake RM-08 is the simulator's only");
test.setTimeout(420_000);

const root = fileURLToPath(new URL("../..", import.meta.url));
let dir = "";
let b: Bridges | null = null;
let statePath = "";

test.beforeAll(() => {
  // The tests run against the last build (playwright's webServer is `vite preview` of dist/), whose firmware/ comes
  // from public/firmware/ (git-ignored) at build time. Without it the preview serves index.html for
  // firmware/manifest.json, and the tests that want the bundled reader and restorer fail far from the cause.
  if (!existsSync(join(root, "dist/firmware/manifest.json")))
    throw new Error("dist/firmware/manifest.json is missing: copy the firmware bundle into public/firmware/ (scripts/bundle-firmware.mjs, or from another checkout), then build again (npm run e2e, or VITE_DEV_TOOLS=1 vite build).");
  dir = mkdtempSync(join(tmpdir(), "ferrite-rm08-"));
  const r = spawnSync("python3", [join(root, "tests/e2e/rm08files.py"), dir], { encoding: "utf8", env: { ...process.env, FERRITE_DIR: ferriteDir } });
  if (r.status !== 0) throw new Error(`rm08files.py: ${r.stderr}`);
});

test.afterEach(async ({ page }) => {
  await page.evaluate(() => (window as any).ferrite?.radio.disconnect()).catch(() => {});
  b?.stop();
  b = null;
});

const file = (name: string) => ({ name, mimeType: "application/octet-stream", buffer: readFileSync(join(dir, name)) });
const json = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
const status = (page: Page) => page.locator(".bar .status");

async function shots(page: Page, info: TestInfo, name: string) {
  await shot(page, info, name);
  const out = join(root, "console-shots");
  mkdirSync(out, { recursive: true });
  // the wizard's panel when it is open, else the page
  const panel = page.locator('[data-k="rm08-wizard"]');
  await (await panel.count() ? panel : page.locator("main")).screenshot({ path: join(out, `${name}.png`) });
}

async function open(page: Page, state: string, mode: "stock" | "ferrite", section: string) {
  statePath = join(dir, state);
  b = await startRm08Bridge(mode, statePath);
  await noSaveDialog(page);
  await page.goto(`/?bridge=${encodeURIComponent(b.url)}#/${section}`);
  await closeWelcome(page);
  await page.locator(".bar").getByRole("button", { name: "Bridge", exact: true }).click(); // the bar's, not a page's
  await expect(status(page)).toContainText(mode === "stock" ? "RM-08 on its stock firmware" : "Connected: Bridge (RM-08 USB", { timeout: 20_000 });
}

/** The RM-08's wizard (Rm08Wizard.svelte), and the page it shows. */
const wiz = (page: Page) => page.locator('[data-k="rm08-wizard"]');
const atStep = (page: Page, kind: string, step: number, ms = 10_000) =>
  Promise.all([expect(wiz(page)).toHaveAttribute("data-kind", kind, { timeout: ms }), expect(wiz(page)).toHaveAttribute("data-step", String(step), { timeout: ms })]);
const nextStep = (page: Page) => wiz(page).getByRole("button", { name: "Next", exact: true }).click();

/** Install's wizard opened from the Install tab, the reader and restorer images chosen on its first page. */
async function startInstall(page: Page) {
  await page.getByRole("region", { name: "RM-08 install" }).getByRole("button", { name: /^(Start|Continue) install/ }).click();
  await atStep(page, "install", 0);
  await wiz(page).getByText("Already backed up this radio, or your own reader and restorer images").click();
  await wiz(page).getByLabel("RM-08 reader or restorer").setInputFiles([file("reader.binX"), file("restorer.binX")]);
  await expect(wiz(page).getByText("reader.binX, restorer.binX")).toBeVisible();
  // experimental: the warning is ticked before anything goes on
  await expect(wiz(page).getByRole("button", { name: "Next", exact: true })).toBeDisabled();
  await wiz(page).getByLabel("I've read the warning").check();
  await expect(wiz(page).getByRole("button", { name: "Next", exact: true })).toBeEnabled();
}

/** Back up starts the backup; Console asks for EXIT + BAND on stock (the fake's owner does it), then the power key. */
async function startBackup(page: Page, info: TestInfo, name: string) {
  await nextStep(page);
  await atStep(page, "install", 1);
  await wiz(page).getByRole("button", { name: "Back up", exact: true }).click();
  const prompt = page.locator('[data-k="rm08-power"]');
  await expect(prompt).toContainText(/hold EXIT and BAND|until the boot screen shows: it starts the reader/, { timeout: 30_000 });
  return prompt;
}

/** The whole-chip backup, the power prompt seen, then saved (the download confirmed) and on to Install; its bytes. */
async function backUp(page: Page, info: TestInfo, name: string): Promise<Buffer> {
  const prompt = await startBackup(page, info, name);
  if ((await prompt.textContent())?.includes("EXIT and BAND")) {
    await shots(page, info, `${name}-keys`);
    writeFileSync(`${statePath}.keys`, "");
  }
  await expect(prompt).toContainText("until the boot screen shows: it starts the reader", { timeout: 120_000 });
  await shots(page, info, `${name}-power`);
  // done: the wizard moves on to Save the backup by itself
  await atStep(page, "install", 2, 240_000);
  await expect(wiz(page).locator('[data-k="rm08-backup"]')).toContainText("R28JM FS305");
  await expect(wiz(page).getByRole("button", { name: "Next", exact: true })).toBeDisabled(); // not saved yet
  const dl = page.waitForEvent("download");
  await wiz(page).getByRole("button", { name: "Save the backup…" }).click();
  const d = await dl;
  expect(d.suggestedFilename()).toMatch(/^rm08-backup-.*\.fbin$/);
  await wiz(page).getByRole("button", { name: "I have the downloaded file" }).click();
  await expect(wiz(page).locator('[data-k="rm08-saved"]')).toBeVisible();
  await shots(page, info, `${name}-saved`);
  await nextStep(page);
  await atStep(page, "install", 3);
  return readFileSync((await d.path())!);
}

async function chooseFfw(page: Page, scope = wiz(page)) {
  await scope.getByLabel("Allow unsigned files").check();
  await scope.getByLabel("Update file (.ffw)").setInputFiles(file("update.ffw"));
  await expect(scope.locator('[data-k="rm08-ffw-summary"]')).toContainText("RT-950 Pro and RM-08");
}

const flashedIn = (name: string) => (existsSync(join(dir, name)) ? json(name) : []).map((r: { flashed?: string }) => r.flashed).filter(Boolean);
const flashed = () => (existsSync(join(dir, "state.rm08.json")) ? json("state.rm08.json") : []).map((r: { flashed?: string }) => r.flashed).filter(Boolean);

test("rm08: backup, install (English built in), update, back to stock", async ({ page }, info) => {
  await open(page, "state.json", "stock", "install");
  await expect(page.getByRole("region", { name: "RM-08 install" })).toBeVisible();
  await shots(page, info, "rm08-install-tab");
  await startInstall(page);
  await shots(page, info, "rm08-install-start");

  // 1. The whole-chip backup through the reader, saved
  const fbin = await backUp(page, info, "rm08-backup");
  const backup = await page.evaluate(() => {
    const r = (window as any).ferrite.rm08install;
    return { spi: r.backup.spi.length, mcu: r.backup.mcu.length, problems: r.check.problems };
  });
  expect(backup).toEqual({ spi: 4 << 20, mcu: 960 * 1024, problems: [] });

  // 2. Install from the update file: its RM-08 entry
  const w = wiz(page);
  await chooseFfw(page);
  await expect(w.locator('[data-k="rm08-ffw-shared"]')).toContainText("logo.bin");
  // Language packs aren't offered yet: English built in, no pack written (the next test writes one through the API)
  await expect(w.locator('[data-k="rm08-language"]')).toContainText("aren't offered yet");
  await expect(w.getByLabel("Language pack")).toHaveCount(0);
  await expect(w.locator('[data-k="rm08-ffw-summary"]')).not.toContainText("lang-");
  await shots(page, info, "rm08-install-ready");
  await w.getByRole("button", { name: "Install Ferrite" }).click();
  await expect(page.locator('[data-k="rm08-power"]')).toContainText("it starts Ferrite", { timeout: 60_000 });
  await shots(page, info, "rm08-install-power");
  await atStep(page, "install", 4, 120_000);
  await expect(w.getByRole("region", { name: "Installed" })).toBeVisible();
  // INST-10.3: SSB from the backup's MCU dump. The tests' stock carries no patch (Ferrite never ships it), and the
  // install says so; with FERRITE_SSB_FROM (rm08files.py) it has the owner's own, and it goes in
  await expect(w.locator('[data-k="rm08-ssb"]')).toContainText(process.env.FERRITE_SSB_FROM ? "the patch from your backup is in and checked" : "no patch found in the backup");
  await shots(page, info, "rm08-install-done");
  expect(flashed()).toEqual(["reader", "ferrite"]);
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 30_000 });
  // UPD-34: the RM-08's own text pack went in (not the RT-950 Pro's), read back over the link
  const text = await page.evaluate(async () => Array.from(await (window as any).ferrite.radio.connectedLink.dataRead(0x090000, 49)));
  expect(Buffer.from(text.slice(32)).toString("latin1")).toBe("rm08 text, longer");
  await w.getByRole("button", { name: "Close", exact: true }).click();
  await expect(w).toHaveCount(0);

  // 3. The update from Firmware: its wizard; Add SSB there takes the RM-08's own files, not a .BTF (INST-10.2)
  await page.evaluate(() => (location.hash = "#/firmware"));
  const ssb = page.getByRole("region", { name: "SSB" });
  if (process.env.FERRITE_SSB_FROM) await expect(ssb.locator('[data-k="ssb-held"]')).toContainText("This radio has SSB", { timeout: 30_000 });
  else {
    await expect(ssb.locator('[data-k="ssb-held"]')).toContainText("the backup Console took before Ferrite went in (.fbin)", { timeout: 30_000 });
    await page.getByLabel("Stock firmware for SSB").setInputFiles({ name: "rm08-backup.fbin", mimeType: "application/zip", buffer: fbin });
    await expect(ssb.locator('[data-k="ssb-error"]')).toContainText("No SSB patch in rm08-backup.fbin. Choose the backup");
  }
  await page.getByRole("region", { name: "Ferrite update file" }).getByRole("button", { name: "Update Ferrite…" }).click();
  await atStep(page, "update", 0);
  await chooseFfw(page);
  await nextStep(page);
  await atStep(page, "update", 1);
  // The supply: Ferrite's volts when it has reported them, else the owner's tick
  const supply = w.getByLabel("The supply gives 13.8 V");
  if (await supply.count()) await supply.check({ timeout: 5_000 }).catch(() => {});
  await expect(w.getByRole("button", { name: /^Update to Ferrite/ })).toBeEnabled();
  await shots(page, info, "rm08-update-ready");
  await w.getByRole("button", { name: /^Update to Ferrite/ }).click();
  await atStep(page, "update", 2, 120_000);
  await expect(w.locator('[data-k="rm08-updated"]')).toBeVisible();
  await shots(page, info, "rm08-update-done");
  expect(flashed()).toEqual(["reader", "ferrite", "ferrite"]);
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 30_000 });
  await w.getByRole("button", { name: "Close", exact: true }).click();

  // 4. Back to stock: the restorer, the backup written back, stock's app with its icons
  await page.evaluate(() => (location.hash = "#/restore"));
  await page.getByRole("region", { name: "RM-08 back to stock" }).getByRole("button", { name: /Back to stock…$/ }).click();
  await atStep(page, "restore", 0);
  await w.getByLabel("RM-08 backup file").setInputFiles({ name: "rm08-backup.fbin", mimeType: "application/zip", buffer: fbin });
  await w.getByLabel("Radtel's stock firmware for the RM-08").setInputFiles(file("stock.binX"));
  await expect(w.locator('[data-k="rm08-stock-notes"]')).toContainText("the icons");
  await expect(w.locator('[data-k="rm08-stock-notes"]')).toContainText("bootloader 0x08000000-0x08003fff: not in the file");
  await shots(page, info, "rm08-restore-files");
  await nextStep(page);
  await atStep(page, "restore", 1);
  await w.getByLabel("The supply gives 13.8 V").check();
  await shots(page, info, "rm08-restore-ready");
  await w.getByRole("button", { name: "Back to stock", exact: true }).click();
  await expect(page.locator('[data-k="rm08-power"]')).toContainText("it starts the restorer", { timeout: 60_000 });
  await shots(page, info, "rm08-restore-power");
  await atStep(page, "restore", 2, 240_000);
  await expect(w.getByRole("region", { name: "Back on stock" })).toBeVisible();
  await shots(page, info, "rm08-restore-done");
  const r = json("state.restore.json");
  expect(r).toMatchObject({ errors: [], equal: true, cal_untouched: true, fonts_untouched: true, update_untouched: true });
  const log = json("state.rm08.json");
  expect(flashed()).toEqual(["reader", "ferrite", "ferrite", "restorer", "stock"]);
  // stock's icons at 0x08080000 went back with its app (the backup's MCU dump), the bootloader never in the file
  expect(log[log.length - 1].icons).toBe(readFileSync(join(dir, "icons.bin")).subarray(0, 16).toString("hex"));
  await expect(status(page)).toContainText("RM-08 on its stock firmware", { timeout: 30_000 });
});

test("rm08: captive while a job runs: the top bar's connect and the pages are held, the owner alerted; a reload comes back into the wizard", async ({ page }, info) => {
  await open(page, "state.json", "stock", "install");
  await startInstall(page);
  const title = await page.title();
  const prompt = await startBackup(page, info, "rm08-captive");
  await expect(prompt).toContainText("EXIT and BAND");
  // the bar can't start or stop a connection meanwhile (its USB pressed while Console waited broke the flow)
  const bar = page.locator(".bar");
  await expect(bar.getByRole("button", { name: "Bridge", exact: true })).toBeDisabled();
  for (const name of ["Connect with cable", "Connect with Bluetooth"]) await expect(bar.getByRole("button", { name })).toBeDisabled();
  await expect(status(page)).toContainText("Console is working on the RM-08");
  // no close, no Back, and no page change: the wizard stays
  await expect(wiz(page).getByRole("button", { name: "Close" })).toHaveCount(0);
  await expect(wiz(page).getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  await page.evaluate(() => (location.hash = "#/live"));
  await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/install");
  await expect(wiz(page)).toBeVisible();
  // the tab's title flashes while the owner must act
  await expect.poll(() => page.title(), { timeout: 5_000 }).toContain("Your radio needs you");
  await shots(page, info, "rm08-captive-prompt");
  // a reload mid-job: back in the wizard at its step, told to start it again
  await page.reload();
  await atStep(page, "install", 1);
  await expect(wiz(page).locator('[data-k="rm08-resumed"]')).toContainText("reloaded while it was backing up");
  await expect(page.getByRole("button", { name: "Look around without a radio" })).toHaveCount(0); // no welcome over it
  await expect.poll(() => page.title()).toBe(title);
  await shots(page, info, "rm08-captive-reloaded");
});

test("rm08: a language pack the core planned is written into the language region and read back (UPD-35)", async ({ page }, info) => {
  // Not offered in the UI yet: chosen through the install's API, as the UI will. The simulator's chip holds the
  // language region (Ferrite rm08-ffw's sim.rs).
  await open(page, "state.json", "stock", "install");
  await startInstall(page);
  await backUp(page, info, "rm08-language");
  const w = wiz(page);
  await chooseFfw(page);
  await page.evaluate(() => (window as any).ferrite.rm08install.chooseLanguage("fr"));
  await expect(w.locator('[data-k="rm08-ffw-summary"]')).toContainText("lang-fr");
  await w.getByRole("button", { name: "Install Ferrite" }).click();
  await atStep(page, "install", 4, 180_000);
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 30_000 });
  const lang = await page.evaluate(async () => Array.from(await (window as any).ferrite.radio.connectedLink.dataRead(0x210000, 40)));
  expect(Buffer.from(lang.slice(0, 4)).toString("latin1")).toBe("FLNG");
  expect(Buffer.from(lang.slice(32, 40)).toString("latin1")).toBe("Francais");
  // the core tells the pack from the radio's header (what an update will keep as the default)
  const kept = await page.evaluate(async () => {
    const r = (window as any).ferrite.rm08install;
    r.chooseLanguage("");
    await r.languageFromRadio();
    return r.language;
  });
  expect(kept).toBe("fr");
});

test("rm08: a chip with an earlier install's data: the restorer erases it first (BACKUP-2.2)", async ({ page }, info) => {
  await open(page, "state-ferrite.json", "ferrite", "install");
  await startInstall(page);
  await backUp(page, info, "rm08-clean");
  const w = wiz(page);
  await chooseFfw(page);
  await expect(w.locator('[data-k="rm08-install-block"]')).toContainText("Tick the box to erase");
  await w.getByLabel("Erase the earlier install's data").check();
  await shots(page, info, "rm08-clean-ready");
  await w.getByRole("button", { name: "Install Ferrite" }).click();
  await atStep(page, "install", 4, 180_000);
  const r = json("state-ferrite.restore.json");
  expect(r).toMatchObject({ errors: [], erased_ferrite: true, cal_untouched: true, fonts_untouched: true });
  const fl = json("state-ferrite.rm08.json").map((x: { flashed?: string }) => x.flashed).filter(Boolean);
  expect(fl).toEqual(["reader", "restorer", "ferrite"]);
});

test("rm08: a wait for the power key can be cancelled, and Finish the install is offered after Console restarts", async ({ page }, info) => {
  // An RM-08 tester on Windows, Dec 20, 2026: the wait after Ferrite went in never ended, its Cancel didn't exist, and
  // closing Console lost "Ferrite is in, its parts are next", so the parts could never be written.
  await open(page, "state-stall.json", "stock", "install");
  await startInstall(page);
  await backUp(page, info, "rm08-stall");
  const w = wiz(page);
  await chooseFfw(page);
  writeFileSync(`${statePath}.stayoff`, ""); // the owner never gets the radio back on (as the stall looked)
  await w.getByRole("button", { name: "Install Ferrite" }).click();
  await expect(page.locator('[data-k="rm08-power"]')).toContainText("it starts Ferrite", { timeout: 60_000 });
  await w.locator('[data-k="rm08-cancel-wait"]').click();
  await expect(w.locator('[data-k="rm08-error"]')).toContainText("Stopped", { timeout: 15_000 });
  await expect(w.getByRole("button", { name: "Finish the install (its SPI parts)" })).toBeEnabled();
  await shots(page, info, "rm08-stall-cancelled");

  // Console closed and started again: a new page (sessionStorage gone, localStorage kept)
  const again = await page.context().newPage();
  await page.close();
  rmSync(`${statePath}.stayoff`);
  await noSaveDialog(again);
  await again.goto(`/?bridge=${encodeURIComponent(b!.url)}#/install`);
  await closeWelcome(again);
  // as the tester's fresh Console: connected to the Ferrite that runs (the job takes that session's device)
  await again.locator(".bar").getByRole("button", { name: "Bridge", exact: true }).click();
  await expect(status(again)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 30_000 });
  await again.getByRole("region", { name: "RM-08 install" }).getByRole("button", { name: /^(Start|Continue|Finish) install/ }).click();
  const w2 = wiz(again);
  await expect(w2.locator('[data-k="rm08-ferrite-in"]')).toBeVisible();
  await nextStep(again); // its SPI parts are next: straight to the install step
  await chooseFfw(again);
  await w2.getByRole("button", { name: "Finish the install (its SPI parts)" }).click();
  await atStep(again, "install", 4, 180_000);
  const fl = json("state-stall.rm08.json").map((x: { flashed?: string }) => x.flashed).filter(Boolean);
  expect(fl).toEqual(["reader", "ferrite"]); // the parts only: no second flash
});

test("rm08: Ferrite answering on for a moment after the layout stamp doesn't hold the update at 99% (UPD-31.3)", async ({ page }, info) => {
  // Windows, Dec 20, 2026: the wait after the stamp took the old session's handshake 6 ms after it, the device went
  // and came back 0.4 s later, and the update sat on "Waiting for Ferrite with its parts" for good.
  await open(page, "state-stamp.json", "ferrite", "firmware");
  await page.getByRole("region", { name: "Ferrite update file" }).getByRole("button", { name: "Update Ferrite…" }).click();
  await atStep(page, "update", 0);
  const w = wiz(page);
  await chooseFfw(page);
  await nextStep(page);
  await atStep(page, "update", 1);
  const supply = w.getByLabel("The supply gives 13.8 V");
  if (await supply.count()) await supply.check({ timeout: 5_000 }).catch(() => {});
  await w.getByRole("button", { name: /^Update to Ferrite/ }).click();
  await atStep(page, "update", 2, 120_000);
  await expect(w.locator('[data-k="rm08-updated"]')).toBeVisible();
  await shots(page, info, "rm08-stamp-late-done");
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 30_000 });
});

/** This copy of Console as one without a bundled restorer (manifest.json without rm08_restorer): the restorer is
 *  chosen under Back to stock's Advanced, the tests' own (the fake tells it by its mark). */
async function noBundledRestorer(page: Page) {
  await page.route("**/firmware/manifest.json", async (route) => {
    const r = await route.fetch();
    // the preview's index.html when this build has no firmware bundle: no bundled restorer either
    const m = r.ok() && (r.headers()["content-type"] ?? "").includes("json") ? await r.json() : {};
    delete m.rm08_restorer;
    await route.fulfill({ response: r, json: m });
  });
}

/** Back to stock's first page from the Back to stock tab: the backup (Ferrite's tools/rm08.py's, of the fake's chip)
 *  and the stock image chosen, the restorer under Advanced. */
async function restoreFiles(page: Page, info: TestInfo, name: string, restorer = true, stock = "stock.binX") {
  const w = wiz(page);
  await w.getByLabel("RM-08 backup file").setInputFiles({ ...file("rm08py.fbin"), mimeType: "application/zip" });
  await w.getByLabel("Radtel's stock firmware for the RM-08").setInputFiles(file(stock));
  await expect(w.locator('[data-k="rm08-stock-notes"]')).toContainText(stock === "stock.binX" ? "the icons" : "with its icons");
  if (restorer) {
    const adv = w.locator('[data-k="rm08-restorer-adv"]');
    await expect(adv).toBeVisible();
    await expect(adv).not.toHaveAttribute("open", /.*/); // collapsed
    await expect(w.locator('[data-k="rm08-restore-block"]')).toContainText("under Advanced");
    await shots(page, info, `${name}-files-no-restorer`);
    await adv.getByText("Advanced: the RM-08 restorer image").click();
    await adv.getByLabel("RM-08 restorer").setInputFiles(file("restorer.binX"));
    await expect(adv).toContainText("Restorer: restorer.binX");
  }
  await expect(w.locator('[data-k="rm08-restore-block"]')).toHaveCount(0);
  await nextStep(page);
  await atStep(page, "restore", 1);
  await w.getByLabel("The supply gives 13.8 V").check();
}

const restoreAt = (page: Page) => page.evaluate(() => localStorage.getItem("rm08-restore-at"));

test("rm08: Back to stock through a restorer device that lingers after FINISH (the Windows stall pattern)", async ({ page }, info) => {
  // An RM-08 tester on Windows, Dec 20, 2026: a wait after a handover found a device at once (the outgoing one, a
  // moment before it dropped), then never ended. Here the restorer's old device answers the handshake for 4 s after
  // FINISH, and nothing behind it: Console must look past it to the bootloader.
  await noBundledRestorer(page);
  await open(page, "state-linger.json", "ferrite", "restore");
  await page.getByRole("region", { name: "RM-08 back to stock" }).getByRole("button", { name: /Back to stock…$/ }).click();
  await atStep(page, "restore", 0);
  await restoreFiles(page, info, "rm08-linger");
  const w = wiz(page);
  await w.getByRole("button", { name: "Back to stock", exact: true }).click();
  await expect(page.locator('[data-k="rm08-power"]')).toContainText("it starts the restorer", { timeout: 60_000 });
  await atStep(page, "restore", 2, 240_000);
  await expect(w.getByRole("region", { name: "Back on stock" })).toBeVisible();
  expect(json("state-linger.restore.json")).toMatchObject({ errors: [], equal: true, cal_untouched: true });
  const fl = json("state-linger.rm08.json").map((x: { flashed?: string }) => x.flashed).filter(Boolean);
  expect(fl).toEqual(["restorer", "stock"]);
  // each pass's reason in the debug file: the old device seen and passed over
  const dbg: string[] = await page.evaluate(() => (window as any).ferrite.debugLines());
  expect(dbg.some((l) => l.includes("rm08 wait for the bootloader: opened, then: answered as ours, then nothing"))).toBe(true);
  expect(await restoreAt(page)).toBeNull();
  await expect(status(page)).toContainText("RM-08 on its stock firmware", { timeout: 30_000 });
});

test("rm08: Back to stock with stock V0.16's file (Intel HEX, its own icons), repacked for the bootloader", async ({ page }, info) => {
  // Radtel's V0.16 (Dec 2026) ships the image as HEX text with the menu icons inside: Console packs it the old way,
  // and the icons come from the file, not the backup (whose stock is another version)
  await noBundledRestorer(page);
  await open(page, "state-v016.json", "ferrite", "restore");
  await page.getByRole("region", { name: "RM-08 back to stock" }).getByRole("button", { name: /Back to stock…$/ }).click();
  await atStep(page, "restore", 0);
  await restoreFiles(page, info, "rm08-v016", true, "stock-v016.binX");
  const w = wiz(page);
  await w.getByRole("button", { name: "Back to stock", exact: true }).click();
  await expect(page.locator('[data-k="rm08-power"]')).toContainText("it starts the restorer", { timeout: 60_000 });
  await atStep(page, "restore", 2, 240_000);
  await expect(w.getByRole("region", { name: "Back on stock" })).toBeVisible();
  expect(json("state-v016.restore.json")).toMatchObject({ errors: [], equal: true, cal_untouched: true });
  const log = json("state-v016.rm08.json");
  expect(log.map((x: { flashed?: string }) => x.flashed).filter(Boolean)).toEqual(["restorer", "stock"]);
  // the flat image went over, not the HEX text: the fake's decoded image starts with the vectors, icons from the file
  expect(log[log.length - 1].icons).toBe(Buffer.from("V016 icons here!").toString("hex"));
  await expect(status(page)).toContainText("RM-08 on its stock firmware", { timeout: 30_000 });
  // BACKUP-16: the backup that went back isn't one of the stock on the radio now: Install takes a fresh one
  await w.getByRole("button", { name: "Close", exact: true }).last().click();
  await page.evaluate(() => (location.hash = "#/install"));
  await page.getByRole("region", { name: "RM-08 install" }).getByRole("button", { name: "Start install…" }).click({ timeout: 10_000 });
  await expect(w.getByText("rm08-v016")).toHaveCount(0);
});

test("rm08: Back to stock: Cancel while waiting for the bootloader, Console restarted, Finish Back to stock without writing the backup again", async ({ page }, info) => {
  await noBundledRestorer(page);
  await open(page, "state-resume.json", "ferrite", "restore");
  await page.getByRole("region", { name: "RM-08 back to stock" }).getByRole("button", { name: /Back to stock…$/ }).click();
  await atStep(page, "restore", 0);
  await restoreFiles(page, info, "rm08-resume");
  const w = wiz(page);
  await w.getByRole("button", { name: "Back to stock", exact: true }).click();
  await expect(page.locator('[data-k="rm08-power"]')).toContainText("it starts the restorer", { timeout: 60_000 });
  writeFileSync(`${statePath}.bootgone`, ""); // after the restorer's FINISH the bootloader never comes on USB
  await expect(w.locator('[data-k="rm08-message"]')).toContainText("Waiting for the bootloader", { timeout: 120_000 });
  expect(JSON.parse((await restoreAt(page))!)).toMatchObject({ at: "written", name: "rm08py.fbin" });
  // not the outgoing device's wait for good: after 20 s the owner is told what to do
  await expect(page.locator('[data-k="rm08-power"]')).toContainText("waiting in its bootloader", { timeout: 30_000 });
  await shots(page, info, "rm08-resume-waiting");
  await w.locator('[data-k="rm08-cancel-wait"]').click();
  await expect(w.locator('[data-k="rm08-error"]')).toContainText("Stopped", { timeout: 15_000 });
  await expect(w.locator('[data-k="rm08-restore-kept"]')).toContainText("Your backup is written back; Radtel's firmware is next.");
  await expect(w.getByRole("button", { name: "Finish Back to stock" })).toBeVisible();
  await shots(page, info, "rm08-resume-cancelled");

  // Console closed and started again: a new page (sessionStorage gone, localStorage kept)
  const again = await page.context().newPage();
  await page.close();
  rmSync(`${statePath}.bootgone`);
  await noBundledRestorer(again);
  await noSaveDialog(again);
  await again.goto(`/?bridge=${encodeURIComponent(b!.url)}#/restore`);
  await closeWelcome(again);
  await again.locator(".bar").getByRole("button", { name: "Bridge", exact: true }).click();
  await expect(status(again)).toContainText("RM-08 waiting in its bootloader", { timeout: 30_000 });
  await again.getByRole("region", { name: "RM-08 back to stock" }).getByRole("button", { name: "Continue Back to stock…" }).click();
  const w2 = wiz(again);
  await expect(w2.locator('[data-k="rm08-restore-kept"]')).toContainText("Your backup is written back");
  await expect(w2.locator('[data-k="rm08-restorer-adv"]')).toHaveCount(0); // no restorer needed now
  await shots(again, info, "rm08-resume-restarted");
  await restoreFiles(again, info, "rm08-resume-again", false);
  await w2.getByRole("button", { name: "Finish Back to stock" }).click();
  await atStep(again, "restore", 2, 240_000);
  await expect(w2.getByRole("region", { name: "Back on stock" })).toBeVisible();
  const fl = json("state-resume.rm08.json").map((x: { flashed?: string }) => x.flashed).filter(Boolean);
  expect(fl).toEqual(["restorer", "stock"]); // the backup written back once: no second restorer
  expect(await restoreAt(again)).toBeNull();
});

/** As WebHID on Windows (console#247): an open of a device that isn't on USB (stock switched off for EXIT + BAND)
 *  never settles, instead of the bridge's refusal. Every port the radio's found stock device leads to (its reopen,
 *  and theirs) is wrapped; window.__hung counts the opens left hanging. */
async function opensHangWhileOff(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.__hung = 0;
    const wrap = (open: () => Promise<any>) => () =>
      open().then(
        (p) => {
          const re = p.reopen?.bind(p);
          if (re) p.reopen = wrap(re);
          return p;
        },
        (e) => {
          if (!/isn't on USB/.test(String(e?.message))) throw e;
          w.__hung++;
          return new Promise(() => {});
        },
      );
    const r = w.ferrite.radio;
    r.usbFound.open = wrap(r.usbFound.open);
  });
}

test("rm08: Install from stock: the stock device's opens never settle once it's switched off for EXIT + BAND; Console finds the bootloader (console#247)", async ({ page }, info) => {
  await open(page, "state-keysoff.json", "stock", "install");
  await startInstall(page);
  await opensHangWhileOff(page);
  const prompt = await startBackup(page, info, "rm08-keysoff");
  await expect(prompt).toContainText("EXIT and BAND");
  // the wait has Cancel, like every other wait
  await expect(wiz(page).locator('[data-k="rm08-cancel-wait"]')).toBeVisible();
  writeFileSync(`${statePath}.keys`, ""); // the owner switches it off; on with EXIT + BAND held 12 s later
  await expect.poll(() => page.evaluate(() => (window as any).__hung), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(prompt).toContainText("until the boot screen shows: it starts the reader", { timeout: 120_000 });
  await expect(wiz(page).locator('[data-k="rm08-line"]').filter({ hasText: "you can let go of the keys" })).toHaveCount(1);
  // each pass's reason in the debug file: the open that never finished, given up on
  const dbg: string[] = await page.evaluate(() => (window as any).ferrite.debugLines());
  expect(dbg.some((l) => l.includes("rm08 wait for the bootloader (EXIT + BAND at power-on)"))).toBe(true);
  expect(dbg.some((l) => l.includes("didn't open"))).toBe(true);
  await atStep(page, "install", 2, 240_000);
  await expect(wiz(page).locator('[data-k="rm08-backup"]')).toContainText("R28JM FS305");
  await shots(page, info, "rm08-keysoff-backed-up");
  expect(flashedIn("state-keysoff.rm08.json")).toEqual(["reader"]);
});

test("rm08: Install from stock: Cancel on the EXIT + BAND page stops the wait, even while an open never settles (console#247)", async ({ page }, info) => {
  await open(page, "state-keyscancel.json", "stock", "install");
  await startInstall(page);
  await opensHangWhileOff(page);
  const prompt = await startBackup(page, info, "rm08-keyscancel");
  await expect(prompt).toContainText("EXIT and BAND");
  writeFileSync(`${statePath}.keys`, ""); // switched off: each open meanwhile hangs
  await expect.poll(() => page.evaluate(() => (window as any).__hung), { timeout: 30_000 }).toBeGreaterThan(0);
  await shots(page, info, "rm08-keyscancel-waiting");
  await wiz(page).locator('[data-k="rm08-cancel-wait"]').click();
  await expect(wiz(page).locator('[data-k="rm08-error"]')).toContainText("Stopped", { timeout: 15_000 });
  await expect(page.locator('[data-k="rm08-power"]')).toHaveCount(0);
  await expect(wiz(page).getByRole("button", { name: "Try again", exact: true })).toBeEnabled();
  expect(flashedIn("state-keyscancel.rm08.json")).toEqual([]);
});

test("rm08: Back to stock with the restorer bundled shows no restorer picker", async ({ page }) => {
  await open(page, "state.json", "stock", "restore");
  await page.getByRole("region", { name: "RM-08 back to stock" }).getByRole("button", { name: /Back to stock…$/ }).click();
  const w = wiz(page);
  await expect.poll(() => page.evaluate(() => (window as any).ferrite.rm08install.filesLoaded)).toBe(true);
  test.skip(!(await page.evaluate(() => !!(window as any).ferrite.rm08install.restorerBundled)), "this build bundles no restorer (bundle-firmware)");
  await expect(w.locator('[data-k="rm08-restorer-adv"]')).toHaveCount(0);
  await expect(w.getByText(/^Restorer:/)).toHaveCount(0);
});

test("rm08: a backup written by Ferrite's tools/rm08.py (.fbin) is read for Back to stock", async ({ page }) => {
  await open(page, "state.json", "stock", "restore");
  await page.getByRole("region", { name: "RM-08 back to stock" }).getByRole("button", { name: /Back to stock…$/ }).click();
  const rs = wiz(page);
  await rs.getByLabel("RM-08 backup file").setInputFiles({ ...file("rm08py.fbin"), mimeType: "application/zip" });
  await expect(rs.locator('[data-k="rm08-restore-backup"]')).toContainText("radio ID R28JM FS305 27VVY DNE4G");
  await rs.getByLabel("Radtel's stock firmware for the RM-08").setInputFiles(file("stock.binX"));
  await expect(rs.locator('[data-k="rm08-stock-notes"]')).toContainText("the icons");
  // only the restorer image missing, unless this build bundles one (bundle-firmware with Ferrite's built restorer)
  if (existsSync("dist/firmware/ferrite-rm08-restorer.binX")) await expect(rs.locator('[data-k="rm08-restore-block"]')).toHaveCount(0);
  else await expect(rs.locator('[data-k="rm08-restore-block"]')).toContainText("restorer");
});

test("rm08: an update file with nothing for the RM-08 is refused", async ({ page }) => {
  await open(page, "state.json", "stock", "install");
  await page.getByRole("region", { name: "RM-08 install" }).getByRole("button", { name: /^(Start|Continue) install/ }).click();
  // straight to Install with a backup of this radio's (Ferrite's tools/rm08.py's), as an owner who has one
  await wiz(page).getByText("Already backed up this radio, or your own reader and restorer images").click();
  await wiz(page).getByLabel("RM-08 backup (.fbin)").first().setInputFiles({ ...file("rm08py.fbin"), mimeType: "application/zip" });
  await wiz(page).getByLabel("I've read the warning").check();
  await nextStep(page);
  await atStep(page, "install", 3);
  const card = wiz(page);
  await card.getByLabel("Allow unsigned files").check();
  const ffw = spawnSync("python3", ["-c", `import sys; sys.path.insert(0, "${ferriteDir}/tools"); import test_ffw; sys.stdout.buffer.write(test_ffw.make2(test_ffw.radios()[:1], sign=False)[0])`], { maxBuffer: 1 << 24 });
  expect(ffw.status).toBe(0);
  await card.getByLabel("Update file (.ffw)").setInputFiles({ name: "rt950-only.ffw", mimeType: "application/octet-stream", buffer: ffw.stdout });
  await expect(card.locator('[data-k="rm08-ffw-error"]')).toContainText("nothing in this file for the RM-08 (it has: RT-950 Pro)");
  await expect(card.getByRole("button", { name: "Install Ferrite" })).toBeDisabled();
});

for (const [from, state] of [["rm08py.fbin", "state-ssb.json"], ["stock.binX", "state-ssb2.json"]] as const)
  test(`rm08: Add SSB takes the patch from ${from} (INST-10.2)`, async ({ page }, info) => {
    test.skip(!process.env.FERRITE_SSB_FROM, "the owner's own stock file: FERRITE_SSB_FROM (the patch is never in the tests)");
    await open(page, state, "ferrite", "firmware");
    const card = page.getByRole("region", { name: "SSB" });
    await expect(card.locator('[data-k="ssb-held"]')).toContainText("no SSB yet", { timeout: 30_000 });
    await page.getByLabel("Stock firmware for SSB").setInputFiles(file(from));
    await expect(card.locator('[data-k="ssb-notice"]')).toContainText("SSB added and checked", { timeout: 60_000 });
    await expect(card.locator('[data-k="ssb-held"]')).toContainText("This radio has SSB");
    await shots(page, info, `rm08-ssb-added-${from}`);
  });

test("back to stock names the stock version the backup is from (BACKUP-17)", async ({ page }) => {
  await open(page, "state-ver.json", "stock", "restore");
  await page.getByRole("region", { name: "RM-08 back to stock" }).getByRole("button", { name: /Back to stock…$/ }).click();
  const w = wiz(page);
  await expect(w.locator('[data-k="rm08-stock-version"]')).toHaveCount(0);
  const [spi, mcu] = [Buffer.alloc(4 << 20, 0xff), Buffer.alloc(960 * 1024, 0xff)];
  mcu.write("Ver1.00\0Ver0.15\0", 0x6da30, "latin1"); // where stock V0.15 has it
  const part = (name: string, b: Buffer) => ({ file: name, bytes: b.length, sha256: createHash("sha256").update(b).digest("hex") });
  const manifest = { format: "ferrite-backup", version: 1, radio: "rm08", radio_id: "R28JM", saved: "", console: "0.9.18", chip: "", spi: part("spi.bin", spi), mcu: part("mcu.bin", mcu), marker: null, icons: null };
  const zip = await createZip([
    { name: "manifest.json", data: new TextEncoder().encode(JSON.stringify(manifest)) },
    { name: "spi.bin", data: spi },
    { name: "mcu.bin", data: mcu },
  ]);
  await w.getByLabel("RM-08 backup file").setInputFiles({ name: "rm08-backup-X.fbin", mimeType: "application/zip", buffer: Buffer.from(await zip.arrayBuffer()) });
  await expect(w.locator('[data-k="rm08-stock-want"]')).toHaveText("Choose V0.15, the version your backup is from, or V0.16 or newer");
  await expect(w.locator('[data-k="rm08-stock-version"]')).toContainText("on stock V0.15");
});
