// The callsign follows the radio while connected (console#281): Console read it once, on connect, so a new one showed
// only after a reconnect. Written from Radio Settings, then changed on the radio's own keys. Simulator only: it changes
// the callsign.
import { connect, disconnect, expect, onRadio, openConsole, state, test } from "./helpers";

test.skip(onRadio(), "changes the callsign: simulator only");

test("a new callsign shows in Live View without a reconnect", async ({ page }) => {
  const long = { timeout: 30_000 };
  const shown = () => state(page, (f) => f.radio.info?.callsign ?? null);
  const session = () => state(page, (f) => (f.radio as any).generation as number);
  const dialog = page.getByRole("dialog");
  const field = page.getByLabel("0 8 6 1 Callsign", { exact: true });
  const write = async (call: string) => {
    await field.fill(call);
    await field.press("Tab");
    await page.getByRole("button", { name: "Write to radio…" }).click();
    await dialog.getByRole("button", { name: /^Write \d+ changes?$/ }).click(long);
    await expect(dialog).toContainText("Read back: the radio holds these settings.", long);
    await dialog.getByRole("button", { name: "Close" }).click();
  };
  await openConsole(page, "settings");
  await connect(page);
  const was = (await shown()) ?? "";
  const at = await session();
  await page.getByRole("button", { name: "Read from radio" }).click();
  await expect(field).toHaveValue(was, long);
  // From Console: known as soon as the write is done.
  await write("VE9TST");
  expect(await shown()).toBe("VE9TST");
  // On the radio: its callsign page, the last letter deleted.
  await page.evaluate(() => void (location.hash = "#/live"));
  const caption = page.locator("aside dl dd", { hasText: /^VE9TS?T?$/ });
  await expect(caption).toHaveText("VE9TST", long);
  for (const k of ["MENU", "0", "8", "6", "1", "LEFT", "MENU", "BACK", "BACK", "BACK"]) expect(await page.evaluate((k) => (window as any).ferrite.radio.press(k), k), k).toBe(true);
  await expect(caption).toHaveText("VE9TS", long);
  expect(await session(), "the same connection throughout").toBe(at);
  // Back as it was.
  await page.evaluate(() => void (location.hash = "#/settings"));
  await page.getByRole("button", { name: "Read from radio" }).click();
  await expect(field).toHaveValue("VE9TS", long);
  await write(was);
  expect(await shown()).toBe(was);
  await disconnect(page);
});
