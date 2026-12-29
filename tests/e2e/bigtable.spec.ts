// console#252: a codeplug at the radio's limits (4,000 channels in 512 zones) crashed the tab: every row was drawn,
// each with every zone in its dropdown. The page opens and takes edits, and what works on a short table works on the
// rows drawn as they come near the screen: scrolling, the zone list, Find, ticks, ↑ ↓, Tab, dragging, a new channel.
// No radio: the table is put straight in.
import type { Page } from "@playwright/test";
import { closeWelcome, expect, noSaveDialog, onRadio, test } from "./helpers";

test.skip(onRadio(), "no radio needed");

const COUNT = 4000;
const row = (p: Page, n: number) => p.locator(`table.grid tr[data-n="${n}"]`);
const names = (p: Page) => p.evaluate(() => (window as any).ferrite.channels.table.channels.map((c: any) => c.name) as string[]);
const scrollTo = (p: Page, part: number) => p.locator(".scroll:has(> table.grid)").evaluate((el, part) => void (el.scrollTop = el.scrollHeight * part), part);
const inView = (p: Page, n: number) =>
  row(p, n).evaluate((el) => {
    const [r, b] = [el.getBoundingClientRect(), el.closest(".scroll")!.getBoundingClientRect()];
    return r.bottom > b.top && r.top < b.bottom;
  });

/** Channels & Zones open on `count` channels in 512 zones, as read from a radio; how long the page took. */
async function big(p: Page, count = COUNT) {
  await noSaveDialog(p);
  await p.goto("/#/live");
  await closeWelcome(p);
  await p.waitForFunction(() => (window as any).ferrite.channels.ready);
  await p.evaluate((count) => {
    const ch = (window as any).ferrite.channels;
    const copy = (x: unknown) => JSON.parse(JSON.stringify(x));
    ch.addZone();
    ch.addChannel();
    const [z, c] = [copy(ch.table.zones[0]), copy(ch.table.channels[0])];
    const table = {
      zones: Array.from({ length: 512 }, (_, i) => ({ ...z, number: i + 1, name: `Zone ${i + 1}` })),
      channels: Array.from({ length: count }, (_, i) => ({ ...c, number: i + 1, name: `CH ${i + 1}`, zone: i % 512 })),
    };
    ch.base = copy(table);
    ch.table = table;
    ch.history = [];
  }, count);
  const at = Date.now();
  await p.evaluate(() => void (location.hash = "#/channels"));
  await expect(row(p, 1)).toBeVisible({ timeout: 15_000 });
  return Date.now() - at;
}

test("4,000 channels in 512 zones: the page opens and takes an edit in time", async ({ page: p }) => {
  expect(await big(p), "opening the page, ms").toBeLessThan(5_000);
  await expect(p.locator(".tabs")).toContainText(String(COUNT));
  const at = Date.now();
  await row(p, 1).getByLabel("Name").fill("FIRST");
  await row(p, 1).getByLabel("Name").press("Tab");
  await expect(row(p, 1)).toHaveClass(/changed/);
  expect(Date.now() - at, "an edit, ms").toBeLessThan(5_000);
  expect((await names(p))[0]).toBe("FIRST");
  // Only what's near the screen is there
  expect(await p.locator("table.grid tr[data-n]").count()).toBeLessThan(400);
  expect(await p.locator("table.grid option").count()).toBeLessThan(5_000);
});

test("the zone list is filled when it's pressed or focused, and sets the zone", async ({ page: p }) => {
  await big(p);
  const zone = row(p, 3).getByRole("combobox", { name: "Zone", exact: true });
  await expect(zone.locator("option")).toHaveText(["none", "3 Zone 3"]);
  await expect(zone).toHaveValue("2");
  // By keyboard
  await zone.focus();
  await expect(zone.locator("option")).toHaveCount(513);
  await expect(zone).toHaveValue("2");
  await zone.selectOption({ label: "500 Zone 500" });
  await row(p, 3).getByLabel("Name").focus();
  await expect(zone.locator("option")).toHaveText(["none", "500 Zone 500"]);
  await expect(zone).toHaveValue("499");
  // By mouse: there as the button goes down, before the list opens
  const other = row(p, 4).getByRole("combobox", { name: "Zone", exact: true });
  await other.dispatchEvent("pointerdown");
  await expect(other.locator("option")).toHaveCount(513);
});

test("rows far down: scrolled to, edited, found, ticked", async ({ page: p }) => {
  await big(p);
  await scrollTo(p, 1);
  await expect(row(p, COUNT)).toBeVisible();
  expect(await inView(p, COUNT)).toBe(true);
  await expect(row(p, 1)).toHaveCount(0);
  await row(p, COUNT).getByLabel("Name").fill("LAST");
  // A field with the cursor in it stays while the table is scrolled, and what was typed is kept
  await scrollTo(p, 0);
  await expect(row(p, 1)).toBeVisible();
  await expect(row(p, COUNT).getByLabel("Name")).toBeFocused();
  await p.keyboard.press("Tab");
  expect((await names(p))[COUNT - 1]).toBe("LAST");
  // Find over every channel, drawn or not
  await p.getByLabel("Find a channel").fill("CH 2345");
  await expect(p.locator("table.grid tr[data-n]")).toHaveCount(1);
  await expect(row(p, 2345)).toBeVisible();
  await p.getByLabel("Find a channel").fill("");
  // Ticks: a range from the top to the bottom, and all
  await row(p, 1).getByRole("checkbox", { name: "Select channel 1" }).check();
  await scrollTo(p, 1);
  await row(p, COUNT).getByRole("checkbox", { name: `Select channel ${COUNT}` }).click({ modifiers: ["Shift"] });
  await expect(p.locator(".bulk")).toContainText(`${COUNT} selected`);
});

test("keys and dragging across what isn't drawn", async ({ page: p }) => {
  await big(p, 3000);
  // ↑ ↓ on a handle, past the end of a block (50): the handle keeps the focus
  await row(p, 49).locator("button.grip").focus();
  for (const n of [50, 51, 52]) {
    await p.keyboard.press("ArrowDown");
    await expect(row(p, n).locator("button.grip")).toBeFocused();
  }
  expect((await names(p)).slice(48, 52)).toEqual(["CH 50", "CH 51", "CH 52", "CH 49"]);
  // Tab from a row's last button to the next block's first
  await row(p, 100).locator("button.more").focus();
  await p.keyboard.press("Tab");
  await expect(row(p, 101).getByRole("checkbox", { name: "Select channel 101" })).toBeFocused();
  // A new channel goes in far below: its row comes into view with the cursor in its name
  await scrollTo(p, 0);
  await p.getByRole("button", { name: "+ Add channel" }).click();
  await expect(row(p, 3001).getByLabel("Name")).toBeFocused();
  expect(await inView(p, 3001)).toBe(true);
  // Dragged from the top to a row that wasn't drawn when the drag began
  await p.keyboard.press("Escape");
  await p.getByRole("checkbox", { name: "Select every channel shown" }).focus();
  await scrollTo(p, 0);
  const grip = (await row(p, 2).locator("button.grip").boundingBox())!;
  await p.mouse.move(grip.x + 4, grip.y + 6);
  await p.mouse.down();
  await p.mouse.move(grip.x + 10, grip.y + 30, { steps: 4 });
  await scrollTo(p, 0.5);
  await expect(row(p, 1500)).toBeVisible();
  await expect(row(p, 2)).toHaveCount(1);
  const to = await p.locator("table.grid tr[data-n]").evaluateAll((rs) => {
    const b = rs[0].closest(".scroll")!.getBoundingClientRect();
    const r = rs.find((r) => r.getBoundingClientRect().top > b.top + 100)!;
    return { n: Number((r as HTMLElement).dataset.n), y: r.getBoundingClientRect().top + 10 };
  });
  await p.mouse.move(grip.x + 60, to.y, { steps: 4 });
  await p.mouse.up();
  await expect.poll(async () => (await names(p))[to.n - 1]).toBe("CH 2");
});
