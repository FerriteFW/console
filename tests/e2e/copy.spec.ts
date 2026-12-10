// Copying channels (console#206): the row menu's Duplicate, and Ctrl/Cmd+C then Ctrl/Cmd+V on ticked channels. A copy
// goes at the next free number after its source, in the same zone, name unchanged; one undo. No radio needed: the
// table is filled from the page.
import { type Page } from "@playwright/test";
import { expect, openConsole, state, test } from "./helpers";

type T = { zones: { number: number; name: string }[]; channels: { number: number; name: string; rx: string; zone: number | null }[] };
const row = (p: Page, n: number) => p.locator(`table.grid tr[data-n="${n}"]`);
const table = (p: Page) => state(p, (f) => f.channels.table as T);
const toolbar = (p: Page) => p.getByRole("toolbar", { name: "Channels" });
const brief = (t: T) => t.channels.map((c) => [c.number, c.name, c.rx, c.zone]);

async function fill(p: Page) {
  await openConsole(p, "channels");
  // Shown once the core has loaded (the table's limits are the core's).
  await expect(p.getByRole("heading", { name: "No channels in the table yet" })).toBeVisible();
  await p.evaluate(() => {
    const c = (window as any).ferrite.channels;
    c.addZone("Club");
    for (const [at, name, rx] of [[1, "CLUB RPT", "146.94"], [2, "SIMPLEX", "146.52"], [5, "WX", "162.55"]] as const) {
      const n = c.addChannel();
      c.move(n, at);
      c.edit(at, "name", name);
      c.edit(at, "rx", rx);
    }
    c.edit(1, "zone", 0);
  });
  await expect(row(p, 5)).toBeVisible();
}

test("Duplicate from the row's menu: a copy at the next free number, same zone and name; Undo takes it back", async ({ browser }) => {
  const p = await browser.newPage();
  await fill(p);
  const before = await table(p);
  await row(p, 1).getByRole("button", { name: /^More for channel 1:/ }).click();
  await p.getByRole("menuitem", { name: /^Duplicate/ }).click();
  await expect(p.getByText("Copied as channel 3.")).toBeVisible();
  const t = await table(p);
  const src = t.channels.find((c) => c.number === 1)!;
  expect(t.channels.find((c) => c.number === 3)).toEqual({ ...src, number: 3 });
  expect(brief(t)).toEqual([...brief(before).slice(0, 2), [3, "CLUB RPT", "146.94000", 0], ...brief(before).slice(2)]);
  await toolbar(p).getByRole("button", { name: /Undo/ }).click();
  expect(brief(await table(p))).toEqual(brief(before));
  await p.close();
});

test("Ctrl/Cmd+C, Ctrl/Cmd+V: copies of the ticked channels, each after its source; one undo for all", async ({ browser }) => {
  const p = await browser.newPage();
  await fill(p);
  const before = await table(p);
  await row(p, 2).getByRole("checkbox", { name: "Select channel 2" }).check();
  await row(p, 5).getByRole("checkbox", { name: "Select channel 5" }).check();
  await p.locator("body").click({ position: { x: 2, y: 2 } }); // focus off the checkbox, as after a click elsewhere
  await p.keyboard.press("ControlOrMeta+c");
  await expect(p.getByText(/^2 channels copied: (Ctrl\+|⌘)V adds copies\.$/)).toBeVisible();
  await p.keyboard.press("ControlOrMeta+v");
  await expect(p.getByText("2 copies added: 3, 6.")).toBeVisible();
  const t = await table(p);
  expect(brief(t).filter(([n]) => n === 3 || n === 6)).toEqual([
    [3, "SIMPLEX", "146.52000", null],
    [6, "WX", "162.55000", null],
  ]);
  // The copies are ticked now.
  await expect(row(p, 3).getByRole("checkbox", { name: "Select channel 3" })).toBeChecked();
  await expect(row(p, 2).getByRole("checkbox", { name: "Select channel 2" })).not.toBeChecked();
  await p.keyboard.press("ControlOrMeta+z");
  expect(brief(await table(p))).toEqual(brief(before));
  await p.close();
});
