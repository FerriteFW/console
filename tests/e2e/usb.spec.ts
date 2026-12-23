// The RM-08 over USB without hardware: a fake RM-08 (tools/fakerm08.py) behind the bridge (--fake-rm08), its
// console pipe to a simulator's cable. The bridge carries whole HID reports, so Console's own framing, handshake and
// console pipe (transport/hidpipe.ts, the core's usbhid.rs) run as over WebHID; the stock-side jobs (rm08usb.ts)
// run against the fake's stock app and bootloader. The simulator is the RM-08's (FERRITE_E2E_RM08_SIM, a ferrite-sim
// built with --features radio-rm08) when there is one.
//
// The radio is an RM-08 because the connection is its USB (CONSOLE-RM08.md 2): a Ferrite whose HELLO has no model
// byte yet (before the link's change) is still taken as one. Screenshots: test-results/shots/sim-usb-*.png.
import { closeWelcome, disconnect, expect, noPick, noSaveDialog, screenId, shot, test } from "./helpers";
import { startRm08Bridge, type Bridges } from "./procs";
import { onRadio } from "./helpers";
import type { Page } from "@playwright/test";

test.skip(onRadio(), "the fake RM-08 is the simulator's only");

let b: Bridges | null = null;
test.afterEach(async ({ page }) => {
  await disconnect(page);
  b?.stop();
  b = null;
});

const open = async (page: Page, url: string, section = "live") => {
  await noSaveDialog(page);
  await page.goto(`/?bridge=${encodeURIComponent(url)}#/${section}`);
  await closeWelcome(page);
};

const status = (page: Page) => page.locator(".bar .status");
const bridge = (page: Page) => page.getByRole("button", { name: "Bridge", exact: true }).click();
const model = (page: Page) => page.evaluate(() => (window as any).ferrite.radio.model?.slug ?? null);

/** A flat image with the RM-08's tags and sane vectors (as Ferrite's tools/tests make them). */
const flat = (n: number) => {
  const b = Array.from({ length: n }, (_, i) => (i * 13 + 5) & 0xff);
  const put32 = (at: number, v: number) => [0, 1, 2, 3].forEach((k) => (b[at + k] = (v >>> (8 * k)) & 0xff));
  put32(0, 0x20018000);
  put32(4, 0x08004000 + 0x191);
  for (const off of [0x3e0, 0x7e0]) [..."C8000       "].forEach((c, k) => (b[off + k] = c.charCodeAt(0)));
  return b;
};

/** A packed test .binX (the core's pack of `flat`), as a file to choose. */
async function binx(page: Page, mangle = false) {
  const bytes = await page.evaluate(
    async ([raw, bad]) => {
      const f: Uint8Array = await (window as any).ferrite.rm08panel.pack(Uint8Array.from(raw as number[]));
      if (bad) f.set(new TextEncoder().encode("RT-950      "), 0x3e0);
      return Array.from(f);
    },
    [flat(30000), mangle] as const,
  );
  return { name: mangle ? "rt950.binX" : "ferrite-test.binX", mimeType: "application/octet-stream", buffer: Buffer.from(bytes) };
}

/** Chooses `file` on the RM-08's Firmware page, confirms the supply when asked, and updates. */
async function update(page: Page, file: Awaited<ReturnType<typeof binx>>) {
  // on Ferrite the bare .binX is under Advanced (the update file is the page's own)
  const adv = page.getByText(/^Advanced: (update with|send) a bare \.binX/);
  if (await adv.count()) await adv.click();
  const card = page.getByRole("region", { name: "RM-08 update" });
  await card.getByLabel("RM-08 update file").setInputFiles(file);
  await expect(card.locator('[data-k="rm08-file"]')).toContainText(file.name);
  const confirm = card.getByLabel("The supply gives 13.8 V");
  if (await confirm.count()) await confirm.check();
  await card.getByRole("button", { name: `Update with ${file.name}` }).click();
  return card;
}

test("usb: an RM-08 over USB: connects, is an RM-08, shows its landscape screen and reads channels", async ({ page }, info) => {
  b = await startRm08Bridge("ferrite");
  await open(page, b.url);
  await bridge(page);
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 20_000 });
  expect(await page.evaluate(() => (window as any).ferrite.radio.kind)).toBe("usb");
  expect(await model(page)).toBe("rm08");
  // Live View: the RM-08's landscape screen and face
  await expect.poll(() => screenId(page), { timeout: 15_000 }).not.toBeNull();
  const screen = page.locator("[data-readback-screen]");
  expect(await screen.evaluate((el) => [el.offsetWidth, el.offsetHeight])).toEqual([320, 240]);
  await expect(page.locator('[data-face="rm08"]')).toBeVisible();
  await shot(page, info, "usb-rm08-live");
  // A read of the channels, over the USB link
  await page.evaluate(() => (location.hash = "#/channels"));
  const toolbar = page.getByRole("toolbar", { name: "Channels" });
  await toolbar.getByRole("button", { name: "Read from radio" }).click();
  await expect(toolbar.getByRole("button", { name: "Read from radio" })).toBeEnabled({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as any).ferrite.channels.table.channels.length)).toBeGreaterThan(0);
  await expect(page.locator('[data-k="writes-refused"]')).toHaveCount(0); // GOAL-14 lifted for storing
  await shot(page, info, "usb-rm08-channels");
});

test("usb: a picture to send is written over the RM-08's USB, as over the cable", async ({ page }) => {
  test.setTimeout(180_000);
  b = await startRm08Bridge("ferrite");
  await open(page, b.url, "sstv");
  await bridge(page);
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 20_000 });
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    [c.width, c.height] = [320, 256];
    const g = c.getContext("2d")!;
    g.fillStyle = "#c03020";
    g.fillRect(0, 0, 320, 128);
    return c.toDataURL("image/png").split(",")[1];
  });
  await page.getByLabel("Picture to send 1").setInputFiles({ name: "cq.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  const slot = page.getByRole("region", { name: "Pictures to send" }).locator('[data-slot="0"]');
  const write = slot.getByRole("button", { name: "Write to radio" });
  await expect(write).toBeEnabled();
  await write.click();
  await expect(page.getByText(/^Wrote ".*" as picture 1 to send\.$/)).toBeVisible({ timeout: 150_000 });
});

test("usb: the connect choices: the RM-08's USB where WebHID is", async ({ page }, info) => {
  await noSaveDialog(page);
  await noPick(page);
  await page.goto("/#/live");
  const dialog = page.getByRole("dialog");
  await dialog.locator('[data-k="radio-card"][data-slug="rm08"]').click(); // step one: the radio
  await expect(dialog.getByRole("button", { name: /^USB The RM-08's USB-C DATA port/ })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^Cable/ })).toHaveCount(0); // the RT-950 Pro's ways aren't the RM-08's
  await shot(page, info, "usb-connect-choices");
  await closeWelcome(page);
  await expect(page.getByRole("button", { name: "Connect with USB" })).toBeEnabled();
});

test("usb: an RM-08 on its stock firmware: told apart; the welcome and Firmware open the install wizard, never an update", async ({ page }, info) => {
  b = await startRm08Bridge("stock");
  // From the welcome: the radio is told apart there, and Install (its wizard) is the way on
  await noSaveDialog(page);
  await page.goto(`/?bridge=${encodeURIComponent(b.url)}#/live`);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.evaluate(() => (window as any).ferrite.radio.connectBridge());
  await expect(dialog.locator('[data-k="usb-found"]')).toContainText("This RM-08 runs its stock firmware", { timeout: 15_000 });
  await shot(page, info, "usb-stock-welcome");
  await dialog.getByRole("button", { name: "Install Ferrite…" }).click();
  const wiz = page.locator('[data-k="rm08-wizard"]');
  await expect(wiz).toHaveAttribute("data-kind", "install");
  await expect(wiz).toHaveAttribute("data-step", "0"); // its first step: nothing started
  await expect(page.locator('[data-k="usb-found"]')).toHaveCount(0); // the welcome closed
  await expect(status(page)).toContainText("RM-08 on its stock firmware");
  await wiz.getByRole("button", { name: "Close" }).click();
  // Firmware: no update, no stock-settings backup, no bare .binX; one way on, the install wizard
  await page.evaluate(() => (location.hash = "#/firmware"));
  await expect(page.locator('[data-k="rm08-firmware"]')).toContainText("its stock firmware");
  await expect(page.locator(".card dd").nth(1)).toContainText("Bridge (RM-08 USB");
  await expect(page.getByRole("region", { name: "RM-08 update" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back up stock settings" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Update/ })).toHaveCount(0);
  await expect(page.locator('[data-k="rm08-install-link"]')).toContainText("backs up the whole radio first");
  await shot(page, info, "usb-stock-firmware");
  await page.getByRole("region", { name: "Install Ferrite" }).getByRole("button", { name: "Install Ferrite…" }).click();
  await expect(wiz).toHaveAttribute("data-kind", "install");
});

test("usb: a radio in its bootloader found from the welcome: Console asks what to do, and nothing starts by itself", async ({ page }, info) => {
  b = await startRm08Bridge("bootloader");
  await noSaveDialog(page);
  await page.goto(`/?bridge=${encodeURIComponent(b.url)}#/live`);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.evaluate(() => (window as any).ferrite.radio.connectBridge());
  const choice = dialog.locator('[data-k="rm08-boot-choice"]');
  await expect(choice).toContainText("Your radio is waiting for an update. What do you want to do?", { timeout: 15_000 });
  for (const name of ["Install Ferrite", "Update Ferrite", "Back to stock", "Not sure"]) await expect(choice.getByRole("button", { name, exact: true })).toBeVisible();
  await choice.getByRole("button", { name: "Not sure" }).click();
  await expect(choice.locator('[data-k="rm08-boot-unsure"]')).toContainText("Switch the radio off, then on again normally");
  await shot(page, info, "usb-bootloader-choice");
  // Update Ferrite: its wizard at the update file, nothing sent
  await choice.getByRole("button", { name: "Update Ferrite", exact: true }).click();
  const wiz = page.locator('[data-k="rm08-wizard"]');
  await expect(wiz).toHaveAttribute("data-kind", "update");
  await expect(wiz).toHaveAttribute("data-step", "0");
  await expect(wiz.getByRole("heading", { name: "The update file" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).ferrite.rm08install.running)).toBe("");
  await shot(page, info, "usb-bootloader-update-wizard");
  await wiz.getByRole("button", { name: "Close" }).click();
  // the Firmware page asks the same; the bare .binX only under Advanced
  await page.evaluate(() => (location.hash = "#/firmware"));
  await expect(page.locator('[data-k="rm08-boot-choice"]')).toBeVisible();
  await expect(page.getByRole("region", { name: "RM-08 update" })).toBeHidden();
  await page.locator('[data-k="rm08-boot-choice"]').getByRole("button", { name: "Back to stock", exact: true }).click();
  await expect(wiz).toHaveAttribute("data-kind", "restore");
  await expect(wiz).toHaveAttribute("data-step", "0");
  expect(await page.evaluate(() => (window as any).ferrite.rm08install.running)).toBe("");
});

test("usb: a radio in its bootloader (silent): a bare .binX from Firmware's Advanced, then Ferrite answers", async ({ page }, info) => {
  b = await startRm08Bridge("bootloader");
  await open(page, b.url, "firmware");
  await bridge(page);
  await expect(status(page)).toContainText("RM-08 waiting in its bootloader", { timeout: 15_000 });
  await expect(page.locator('[data-k="rm08-firmware"]')).toContainText("bootloader");
  const card = await update(page, await binx(page));
  await expect(card.getByText("no answer to the handshake: the radio waits in its bootloader already")).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText("Done: the radio restarts")).toBeVisible({ timeout: 60_000 });
  await shot(page, info, "usb-bootloader-updated");
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 30_000 });
});

test("usb: Ferrite connected: the update takes the session's port ('U', the bootloader), then reconnects", async ({ page }, info) => {
  b = await startRm08Bridge("ferrite");
  await open(page, b.url, "firmware");
  await bridge(page);
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 20_000 });
  await expect(page.locator('[data-k="rm08-firmware"]')).toContainText("Ferrite");
  // the update file's update is the wizard's (rm08-install.spec.ts); a bare .binX under Advanced
  await expect(page.getByRole("button", { name: "Update Ferrite…" })).toBeVisible();
  await shot(page, info, "usb-ferrite-firmware");
  const card = await update(page, await binx(page));
  await expect(card.getByText("the radio acknowledged 'U'")).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText("Done: the radio restarts")).toBeVisible({ timeout: 60_000 });
  await expect(status(page)).toContainText("Connected: Bridge (RM-08 USB", { timeout: 30_000 });
});

test("usb: the update refuses a file that isn't an RM-08 image", async ({ page }) => {
  b = await startRm08Bridge("bootloader");
  await open(page, b.url, "firmware");
  await bridge(page);
  await expect(page.locator('[data-k="rm08-firmware"]')).toContainText("bootloader", { timeout: 15_000 });
  await page.getByText("Advanced: send a bare .binX to the bootloader").click();
  const card = page.getByRole("region", { name: "RM-08 update" });
  await card.getByLabel("RM-08 update file").setInputFiles(await binx(page, true));
  await expect(card.getByRole("alert", { name: "File refused" })).toContainText("0x3e0");
  await expect(card.getByRole("button", { name: /^Update/ })).toBeDisabled();
});

test("usb: Install and Back to stock on an RM-08 are its own (BACKUP-16; rm08-install.spec.ts runs them)", async ({ page }) => {
  b = await startRm08Bridge("stock");
  await open(page, b.url, "install");
  await bridge(page);
  await expect(page.getByRole("region", { name: "RM-08 install" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-k="not-on-this-radio"]')).toHaveCount(0);
  await page.evaluate(() => (location.hash = "#/restore"));
  await expect(page.getByRole("region", { name: "RM-08 back to stock" })).toBeVisible({ timeout: 15_000 });
});
