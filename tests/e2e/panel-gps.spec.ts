// console#281: Live View's side panel said GPS off (and battery 0 %, Bluetooth off) on an RM-08 with its GPS on. The
// RM-08 sends its screen as pixels and answers the readback with no lines (LINK-80); an empty readback was taken for
// "off". The simulator's radio here answers it that way: the panel shows what the radio's state says (LINK-67).
import { connect, disconnect, expect, onRadio, openConsole, state, test } from "./helpers";

test.skip(onRadio(), "a stand-in for the RM-08's readback: simulator only");

test("a radio with an empty readback: the panel's GPS and battery come from its state", async ({ page }) => {
  await openConsole(page, "live");
  await connect(page);
  await expect.poll(() => state(page, (f) => f.radio.now?.gps ?? null)).toBe("fix"); // the simulator's GPS has a fix
  const pct = await state(page, (f) => f.radio.now.battery_pct as number);
  await page.evaluate(() => {
    (window as any).ferrite.radio.link.uiText = async () => "";
  });
  await expect.poll(() => state(page, (f) => f.radio.ui?.lines.length ?? -1)).toBe(0);
  const line = (name: string) => page.locator("[data-live-panel] dt", { hasText: name }).locator("xpath=following-sibling::dd[1]");
  await expect(line("GPS")).toHaveText("fix");
  await expect(line("Battery")).toHaveText(`${pct}%`);
  await expect(page.locator("[data-live-panel] dt", { hasText: "Bluetooth" })).toHaveCount(0); // the state doesn't say
  await disconnect(page);
});
