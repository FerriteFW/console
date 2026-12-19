// HTCommander's "all regions" file (htcommander-regions) through the CHIRP import's file picker: a new zone per
// region, at free numbers, the regions' names kept. On the simulator (export: core/src/htcommander.rs's tests).
import { disconnect, expect, onRadio, openConsole, state, test } from "./helpers";
import { startBridge, type Bridges } from "./procs";

test.skip(onRadio(), "the simulator only");
test.setTimeout(90_000);

let b: Bridges;
test.beforeEach(async () => {
  b = await startBridge();
});
test.afterEach(async ({ page }) => {
  await page.keyboard.press("Escape");
  await disconnect(page);
  b?.stop();
});

const ch = (id: number, name: string, hz: number, extra = {}) => ({ channelId: id, name, rxFreq: hz, txFreq: hz, txSubAudio: 0, rxSubAudio: 0, scan: true, bandwidth: 1, ...extra });
const file = {
  format: "htcommander-regions",
  version: 1,
  regionCount: 2,
  channelCount: 30,
  regions: [
    { index: 0, name: "HTC Test A", channels: [ch(0, "GMRS-01", 462562500, { txSubAudio: 8850 }), ch(1, "", 0)] },
    { index: 1, name: "HTC Test B", channels: [ch(0, "MAR-16", 156800000), ch(1, "AIR", 168625000, { txDisable: true, bandwidth: 0 })] },
  ],
};

test("an HTCommander file imports as a new zone per region", async ({ page }) => {
  await openConsole(page, "channels", b.url);
  await page.getByRole("button", { name: "Bridge", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Connected: Bridge", { timeout: 20_000 });
  const toolbar = page.getByRole("toolbar", { name: "Channels" });
  await expect(toolbar.getByRole("button", { name: "Read from radio" })).toBeEnabled({ timeout: 30_000 });
  const before = await state(page, (f) => f.channels.table.zones.length as number);

  await page.locator('input[type=file][accept^=".csv"]').setInputFiles({ name: "uv-pro.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  const imp = page.getByRole("dialog", { name: "Import HTCommander regions" });
  await imp.getByRole("radio", { name: "Add as new channels in a new zone per region" }).check();
  await expect(imp).toContainText("in 2 new zones: HTC Test A, HTC Test B");
  await imp.getByRole("button", { name: "Import 3" }).click();

  const t = await state(page, (f) => f.channels.table as { zones: { name: string }[]; channels: { name: string; zone: number | null; tx_tone: string; rx_only: boolean; mode: string }[] });
  expect(t.zones.slice(before).map((z) => z.name)).toEqual(["HTC Test A", "HTC Test B"]);
  const got = (n: string) => t.channels.find((c) => c.name === n)!;
  expect(got("GMRS-01")).toMatchObject({ zone: before, tx_tone: "88.5", mode: "FM" });
  expect(got("AIR")).toMatchObject({ zone: before + 1, rx_only: true, mode: "NFM" });

});
