// The boot picture (ferrite manual BOOT-20): picked, cropped, written to the simulator over the cable, read back and
// removed. Writes the simulator's flash only: skipped on a real radio.
import { connect, disconnect, expect, openConsole, test } from "./helpers";
import type { Page } from "@playwright/test";

test.skip(!!process.env.FERRITE_E2E_SERIAL, "writes the radio's boot picture");
test.afterEach(async ({ page }) => disconnect(page));

const say = (page: Page, set: Record<string, unknown>) =>
  page.evaluate((set) => {
    const r = (window as any).ferrite.radio;
    if (set.firmware) r.hello = { ...r.hello, firmware: set.firmware };
    if (set.kind) r.kind = set.kind;
  }, set);

/** A test picture made here: 600 x 500, sky over hills, a sun. */
const png = async (page: Page) =>
  Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      [c.width, c.height] = [600, 500];
      const g = c.getContext("2d")!;
      const sky = g.createLinearGradient(0, 0, 0, 500);
      for (const [at, k] of [[0, "#1b2a6b"], [0.55, "#e8743b"], [0.75, "#ffd27a"]] as const) sky.addColorStop(at, k);
      g.fillStyle = sky;
      g.fillRect(0, 0, 600, 500);
      g.fillStyle = "#fff3c4";
      g.beginPath();
      g.arc(330, 270, 40, 0, 7);
      g.fill();
      for (const [y, k, n] of [[330, "#5a3d6e", 90], [390, "#33254d", 60], [440, "#120f24", 130]] as const) {
        g.fillStyle = k;
        g.beginPath();
        g.moveTo(0, 500);
        for (let x = 0; x <= 600; x += 10) g.lineTo(x, y + 28 * Math.sin((x + n) / n));
        g.lineTo(600, 500);
        g.fill();
      }
      return c.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );

const shown = (page: Page, name: string) =>
  page.getByLabel(name).evaluate((c: HTMLCanvasElement) => [c.width, c.height, ...c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data].join());

test("boot picture: picked, cropped, written, read back and removed (BOOT-20.5)", async ({ page }) => {
  test.setTimeout(180_000);
  await openConsole(page, "settings-boot");
  await connect(page);
  await say(page, { firmware: "0.9.20" });
  const mine = page.getByRole("region", { name: "On the radio" });
  await page.getByRole("button", { name: "Read from radio" }).click();
  await expect(mine).toContainText("No picture");
  await expect(mine.getByRole("button", { name: "Remove" })).toBeDisabled();

  await page.getByLabel("Boot picture file").setInputFiles({ name: "sunset.png", mimeType: "image/png", buffer: await png(page) });
  const preview = page.getByLabel(/^Preview/);
  await expect(preview).toBeVisible();
  const centre = await shown(page, "Preview");
  await page.getByLabel("Zoom").fill("1.5");
  await expect.poll(() => shown(page, "Preview")).not.toBe(centre);
  const zoomed = await shown(page, "Preview");
  await preview.press("ArrowLeft");
  await expect.poll(() => shown(page, "Preview")).not.toBe(zoomed);
  const sent = await shown(page, "Preview");
  expect(sent.startsWith("240,320,")).toBe(true);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/console-boot-picked.png` });

  await page.getByRole("button", { name: "Write to radio" }).click();
  await expect(page.locator("[data-status]")).toContainText(/Writing the boot picture… \d+ %/);
  await expect(page.getByText("read back and checked")).toBeVisible({ timeout: 120_000 });
  expect(await shown(page, "Picture on the radio")).toBe(sent);

  await disconnect(page);
  await expect(mine).toContainText("Not read yet"); // another connection, maybe another radio
  await connect(page);
  await say(page, { firmware: "0.9.20" });
  await page.getByRole("button", { name: "Read from radio" }).click();
  await expect(page.getByLabel("Picture on the radio")).toBeVisible({ timeout: 60_000 });
  expect(await shown(page, "Picture on the radio")).toBe(sent);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/console-boot-stored.png` });

  await mine.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("The boot picture is off the radio.")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Read from radio" }).click();
  await expect(mine).toContainText("No picture");
});

test("boot picture: an older Ferrite and Bluetooth can't be written, and say why (BOOT-20.5)", async ({ page }) => {
  await openConsole(page, "settings-boot");
  await connect(page);
  await page.getByLabel("Boot picture file").setInputFiles({ name: "sunset.png", mimeType: "image/png", buffer: await png(page) });
  const write = page.getByRole("button", { name: "Write to radio" });
  await say(page, { firmware: "0.9.19" });
  await expect(page.locator('[data-k="needs-version"]')).toHaveText("A boot picture needs Ferrite 0.9.20 or newer.");
  await expect(write).toBeDisabled();
  await say(page, { firmware: "0.9.20" });
  await expect(write).toBeEnabled();
  await say(page, { kind: "bluetooth" });
  await expect(write).toBeDisabled();
  await expect(page.locator('[data-k="why"]')).toContainText("isn't written over Bluetooth");
  await say(page, { kind: "cable" });
});
