// Print (console#243, #49): the Channels page's Print… opens the print view: zones picked (all to start), the page's
// tables per zone, the pocket card, then window.print() (stubbed here: it counts calls). In print media only the
// sheet shows. No radio needed: the table is filled from the page.
import { type Page } from "@playwright/test";
import { join } from "node:path";
import { expect, openConsole, shotsDir, test } from "./helpers";

const dialog = (p: Page) => p.getByRole("dialog", { name: "Print channels" });
const preview = (p: Page) => dialog(p).getByLabel("Print preview");

async function fill(p: Page) {
  await p.addInitScript(() => {
    (window as any).__printed = 0;
    window.print = () => void (window as any).__printed++;
  });
  await openConsole(p, "channels");
  await expect(p.getByRole("heading", { name: "No channels in the table yet" })).toBeVisible();
  await p.evaluate(() => {
    const c = (window as any).ferrite.channels;
    c.addZone("Repeaters");
    c.addZone("Air");
    const rows = [
      [1, "CLUB RPT", "146.94", 0],
      [2, "SIMPLEX", "146.52", null],
      [3, "TOWER", "119.10", 1],
      [4, "LINK", "443.00", 0],
    ] as const;
    for (const [at, name, rx, zone] of rows) {
      const n = c.addChannel();
      c.move(n, at);
      c.edit(at, "name", name);
      c.edit(at, "rx", rx);
      c.edit(at, "zone", zone);
    }
    c.edit(3, "mode", "AM");
    c.editTx(1, "shift", "-0.6");
    c.edit(1, "tx_tone", "100.0");
    c.edit(1, "rx_tone", "100.0");
    c.editTx(4, "shift", "+5");
    c.edit(4, "tx_tone", "123.0");
  });
  await expect(p.locator('table.grid tr[data-n="4"]')).toBeVisible();
}

/** Each zone's heading and its rows' cells, as the preview shows them. */
const sheet = (p: Page) =>
  preview(p)
    .locator("section")
    .evaluateAll((ss) =>
      ss.map((s) => ({
        zone: s.querySelector("h2")!.textContent,
        head: [...s.querySelectorAll("th")].map((th) => th.textContent),
        rows: [...s.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent)),
      })),
    );

test("Print… shows the channels by zone, picks zones, the pocket card, and opens the print dialog", async ({ browser }) => {
  const p = await browser.newPage();
  await fill(p);
  await p.getByRole("toolbar", { name: "Channels" }).getByRole("button", { name: "Print…" }).click();
  await expect(dialog(p)).toBeVisible();
  // Every zone with channels picked to start with, No zone last.
  const zones = dialog(p).getByRole("list", { name: "Zones to print" });
  await expect(zones.getByRole("checkbox")).toHaveCount(3);
  await expect(zones.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await expect(preview(p).locator("header")).toContainText("4 channels in 3 zones");
  expect(await sheet(p)).toEqual([
    {
      zone: "1 Repeaters",
      head: ["Ch", "Name", "RX MHz", "Offset / TX", "Tone", "Mode"],
      rows: [
        ["1", "CLUB RPT", "146.940", "\u2212600 kHz", "100.0", "NFM"],
        ["4", "LINK", "443.000", "+5 MHz", "123.0 TX", "NFM"],
      ],
    },
    { zone: "2 Air", head: ["Ch", "Name", "RX MHz", "Offset / TX", "Tone", "Mode"], rows: [["3", "TOWER", "119.100", "", "", "AM"]] },
    { zone: "No zone", head: ["Ch", "Name", "RX MHz", "Offset / TX", "Tone", "Mode"], rows: [["2", "SIMPLEX", "146.520", "", "", "NFM"]] },
  ]);
  await p.screenshot({ path: join(shotsDir(), "print-view.png") });

  // Only Repeaters, with the power column.
  await zones.getByRole("checkbox", { name: /Air/ }).uncheck();
  await zones.getByRole("checkbox", { name: /No zone/ }).uncheck();
  await dialog(p).getByRole("checkbox", { name: "Power column" }).check();
  let s = await sheet(p);
  expect(s.map((x) => x.zone)).toEqual(["1 Repeaters"]);
  expect(s[0].head.at(-1)).toBe("Power");
  await expect(preview(p).locator("header")).toContainText("2 channels");
  // On paper no header is cut short ("Power" was cut to "Po…" in the Mode column's width).
  await p.emulateMedia({ media: "print" });
  const cut = await p.locator(".sheet th").evaluateAll((ths) => ths.filter((th) => th.scrollWidth > th.clientWidth).map((th) => th.textContent));
  expect(cut).toEqual([]);
  await p.emulateMedia({ media: "screen" });

  // The pocket card: no mode or power.
  await dialog(p).getByRole("checkbox", { name: /Pocket card/ }).check();
  s = await sheet(p);
  expect(s[0].head).toEqual(["Ch", "Name", "RX MHz", "Shift / TX", "Tone"]);

  // None picked: nothing to print.
  await dialog(p).getByRole("button", { name: "None" }).click();
  await expect(dialog(p).getByRole("button", { name: "Print…" })).toBeDisabled();
  await dialog(p).getByRole("button", { name: "All" }).click();

  // The title goes on the page; Print… calls window.print().
  await dialog(p).getByLabel("Title").fill("Go-bag card");
  await expect(preview(p).locator("h1")).toHaveText("Go-bag card");
  await dialog(p).getByRole("button", { name: "Print…" }).click();
  expect(await p.evaluate(() => (window as any).__printed)).toBe(1);

  // In print media only the sheet shows: the app and the dialog are hidden.
  await p.emulateMedia({ media: "print" });
  await expect(p.locator("#app")).toBeHidden();
  await expect(p.locator("body > .print-out")).toBeVisible();
  await expect(p.locator("body > .print-out h1")).toHaveText("Go-bag card");
  await p.screenshot({ path: join(shotsDir(), "print-media.png"), fullPage: true });
  await p.emulateMedia({ media: "screen" });

  // Escape closes it, and the sheet goes with it.
  await p.keyboard.press("Escape");
  await expect(dialog(p)).toHaveCount(0);
  await expect(p.locator("body > .print-out")).toHaveCount(0);
  await p.close();
});
