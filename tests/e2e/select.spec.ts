// The channel list's selection, brought over from NeonPlug: Shift-click a row for a range, Ctrl/Cmd-click to tick
// or untick one, Ctrl/Cmd+A for every row shown, Escape to clear, Delete to delete the ticked ones (undoable), the
// Find box's filters, and the bulk bar's Simplex. No radio needed: the table is filled from the page.
import { type Page } from "@playwright/test";
import { expect, openConsole, state, test } from "./helpers";

type T = { channels: { number: number; name: string; rx: string; duplex: string; offset: string; mode: string }[] };
const row = (p: Page, n: number) => p.locator(`table.grid tr[data-n="${n}"]`);
const table = (p: Page) => state(p, (f) => f.channels.table as T);
const ticked = (p: Page) => p.locator("table.grid tr.sel").evaluateAll((rs) => rs.map((r) => Number((r as HTMLElement).dataset.n)));
const mod = process.platform === "darwin" ? "Meta" : "Control";

async function fill(p: Page) {
  await openConsole(p, "channels");
  await expect(p.getByRole("heading", { name: "No channels in the table yet" })).toBeVisible();
  await p.evaluate(() => {
    const c = (window as any).ferrite.channels;
    for (const [at, name, rx] of [[1, "CLUB RPT", "146.94"], [2, "SIMPLEX", "146.52"], [3, "TOWER", "119.10"], [4, "GMRS 1", "462.5625"]] as const) {
      const n = c.addChannel();
      c.move(n, at);
      c.edit(at, "name", name);
      c.edit(at, "rx", rx);
    }
    c.edit(3, "mode", "AM");
    c.editTx(1, "shift", "-0.6");
  });
  await expect(row(p, 4)).toBeVisible();
}

/** A click on a row's own cell (its number column's padding), not on one of its fields. */
const clickRow = (p: Page, n: number, modifiers: ("Shift" | "Meta" | "Control")[] = []) =>
  row(p, n).locator("td").first().click({ modifiers, position: { x: 2, y: 2 } });

test("Shift-click and Ctrl/Cmd-click on rows tick them without opening; Escape clears; Ctrl/Cmd+A ticks all shown", async ({ browser }) => {
  const p = await browser.newPage();
  await fill(p);
  await row(p, 1).getByRole("checkbox", { name: "Select channel 1" }).check();
  await clickRow(p, 3, ["Shift"]);
  expect(await ticked(p)).toEqual([1, 2, 3]);
  await clickRow(p, 2, [mod]);
  expect(await ticked(p)).toEqual([1, 3]);
  await expect(p.getByRole("complementary", { name: /Channel/ })).toHaveCount(0); // no side panel opened
  await p.locator("body").click({ position: { x: 2, y: 2 } });
  await p.keyboard.press("Escape");
  expect(await ticked(p)).toEqual([]);
  await p.getByRole("searchbox", { name: "Find a channel" }).fill("band:vhf");
  await p.locator("body").click({ position: { x: 2, y: 2 } });
  await p.keyboard.press("ControlOrMeta+a");
  expect(await ticked(p)).toEqual([1, 2]);
  await p.close();
});

test("Delete deletes the ticked channels; Undo brings them back", async ({ browser }) => {
  const p = await browser.newPage();
  await fill(p);
  const before = await table(p);
  await row(p, 2).getByRole("checkbox", { name: "Select channel 2" }).check();
  await row(p, 4).getByRole("checkbox", { name: "Select channel 4" }).check();
  await p.locator("body").click({ position: { x: 2, y: 2 } });
  await p.keyboard.press("Delete");
  await expect(p.getByText("Deleted 2 channels.")).toBeVisible();
  expect((await table(p)).channels.map((c) => c.number)).toEqual([1, 3]);
  await p.keyboard.press("ControlOrMeta+z");
  expect((await table(p)).channels.map((c) => c.number)).toEqual(before.channels.map((c) => c.number));
  await p.close();
});

test("the Find box's filters choose the rows shown; Simplex clears the ticked rows' shift", async ({ browser }) => {
  const p = await browser.newPage();
  await fill(p);
  const find = p.getByRole("searchbox", { name: "Find a channel" });
  const shownRows = () => p.locator("table.grid tr[data-n]").evaluateAll((rs) => rs.map((r) => Number((r as HTMLElement).dataset.n)));
  await find.fill("mode:am");
  expect(await shownRows()).toEqual([3]);
  await find.fill("#4");
  expect(await shownRows()).toEqual([4]);
  await find.fill("");
  expect((await table(p)).channels.find((c) => c.number === 1)!.duplex).toBe("-");
  await row(p, 1).getByRole("checkbox", { name: "Select channel 1" }).check();
  await p.getByRole("region", { name: "Selected channels" }).getByRole("button", { name: "Simplex" }).click();
  const c1 = (await table(p)).channels.find((c) => c.number === 1)!;
  expect([c1.duplex, c1.offset]).toEqual(["", ""]);
  await p.close();
});

test("console#261: Delete names the ticked rows a filter hides, and asks first", async ({ browser }) => {
  const p = await browser.newPage();
  await fill(p);
  for (const n of [1, 2, 3]) await row(p, n).getByRole("checkbox", { name: `Select channel ${n}` }).check();
  await p.getByPlaceholder(/^Find/).first().fill("TOWER");
  await expect(row(p, 1)).toHaveCount(0);
  const ask = p.getByRole("dialog", { name: "Delete 3 channels? 2 are hidden by the filter." });
  await p.getByRole("button", { name: "Delete 3" }).click();
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect((await table(p)).channels.length).toBe(4);
  // the key asks too; Esc there closes the question and keeps the ticks
  await p.locator("body").click({ position: { x: 2, y: 2 } });
  await p.keyboard.press("Delete");
  await expect(ask).toBeVisible();
  await p.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await p.getByRole("button", { name: "Delete 3" }).click();
  await ask.getByRole("button", { name: "Delete", exact: true }).click();
  expect((await table(p)).channels.map((c) => c.number)).toEqual([4]);
  await p.close();
});
