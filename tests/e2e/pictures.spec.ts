// SSTV pictures (SSTV-4): console#135, two pictures to send. Slot 1 became the second slot to send in Ferrite 0.9.12
// (decision 558); an older Ferrite receives into it and erases it ahead of the next picture, so Console offers a
// picture for slot 1 only to 0.9.12 or newer (pictures.svelte.ts canWriteSlot). Never writes to the radio.
import { connect, disconnect, expect, openConsole, test } from "./helpers";

test.afterEach(async ({ page }) => disconnect(page));

/** The connected radio's firmware as its HELLO said it (the simulator's own build otherwise). */
const sayFirmware = (page: import("@playwright/test").Page, v: string) =>
  page.evaluate((v) => {
    const r = (window as any).ferrite.radio;
    r.hello = { ...r.hello, firmware: v };
  }, v);

test("console#135: two pictures to send; the second offered only to Ferrite 0.9.12 or newer", async ({ page }) => {
  await openConsole(page, "sstv");
  await connect(page);
  const slot = (k: number) => page.getByRole("region", { name: "Pictures to send" }).locator(`[data-slot="${k}"]`);
  await expect(slot(0)).toContainText("To send 1");
  await expect(slot(1)).toContainText("To send 2");

  await sayFirmware(page, "0.9.11");
  await expect(slot(0).getByLabel("Picture to send 1")).toHaveCount(1);
  await expect(slot(1).locator('[data-k="needs-version-slot"]')).toHaveText("Needs Ferrite 0.9.12 or newer.");
  await expect(slot(1).getByLabel("Picture to send 2")).toHaveCount(0);
  await expect(slot(0).locator('[data-k="needs-version-slot"]')).toHaveCount(0);

  await sayFirmware(page, "0.9.12");
  await expect(slot(1).locator('[data-k="needs-version-slot"]')).toHaveCount(0);
  await expect(slot(1).getByLabel("Picture to send 2")).toHaveCount(1);
});
