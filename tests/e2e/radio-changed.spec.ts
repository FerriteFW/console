// The radio changed since the table was read (console#254): the write keeps the radio's own changes beside the table's
// edits, asks where both changed the same channel, and names what it would undo when the two can't be told apart
// (another radio, a whole file). The page says so before a write. The change on the radio is made over the link, as
// Ferrite Pocket makes one, and Console's table put back as it was read. Simulator only: it changes channels.
import { type Page } from "@playwright/test";
import { connect, disconnect, expect, onRadio, openConsole, shot, state, test } from "./helpers";

test.skip(onRadio(), "changes channels: simulator only");
test.afterEach(async ({ page }) => {
  page.on("dialog", (d) => void d.accept().catch(() => {}));
  await disconnect(page);
});

const long = { timeout: 30_000 };
type Ch = { number: number; name: string; zone: number | null };
const dialog = (page: Page) => page.getByRole("dialog");
const names = (page: Page) => state(page, (f) => Object.fromEntries((f.channels.base.channels as Ch[]).map((c) => [c.number, c.name]))) as Promise<Record<number, string>>;

async function ready(page: Page) {
  await openConsole(page, "channels");
  await connect(page);
  await expect.poll(() => state(page, (f) => !!f.channels.base && !f.radio.busy && !(f as any).satellites.busy), long).toBe(true);
}

/** `edit` (on the table's channels) written to the radio by someone else: Console's own read and table are as before. */
async function onTheRadio(page: Page, edit: string) {
  await page.evaluate(async (src) => {
    const c = (window as any).ferrite.channels;
    const copy = (v: unknown) => JSON.parse(JSON.stringify(v));
    const was = { base: copy(c.base), table: copy(c.table), home: c.home, baseHome: c.baseHome, lists: c.lists };
    c.table = copy(c.base);
    c.table.channels = new Function("l", src)(copy(c.base.channels));
    await c.startWrite();
    await c.commitWrite();
    if (!c.write.verified) throw new Error(`the radio's own change didn't go: ${c.write.error}`);
    c.closeWrite();
    Object.assign(c, was);
    c.history = [];
  }, edit);
}

/** A new channel, a copy of channel `of`, under a free number. */
const add = (number: number, name: string) => `l.push({ ...l[0], number: ${number}, name: "${name}" }); return l;`;
const rename = (page: Page, at: number, name: string) =>
  page.evaluate(([i, n]) => ((window as any).ferrite.channels.table.channels[i as number].name = n), [at, name] as const);
const write = (page: Page) => page.getByRole("toolbar", { name: "Channels" }).getByRole("button", { name: /^Write to radio/ }).click();
const free = (page: Page) => state(page, (f) => Math.max(...(f.channels.base.channels as Ch[]).map((c) => c.number)) + 40);

test("a channel added on the radio since the read survives an unrelated edit, and the page says it changed", async ({ page }, info) => {
  await ready(page);
  const n = await free(page);
  await onTheRadio(page, add(n, "ON RADIO"));
  await expect.soft(page.locator('[data-k="stale"]')).toContainText("Changed on the radio since this read: read again.");
  await rename(page, 1, "MY EDIT");
  const mine = await state(page, (f) => f.channels.table.channels[1].number as number);
  await expect.soft(page.locator('[data-k="stale"]')).toContainText("Write keeps both, or read again.");
  await shot(page, info, "changed-01-notice");
  await write(page);
  await expect(dialog(page).getByRole("button", { name: /^Write \d+ changes?$/ })).toBeEnabled(long);
  await expect.soft(dialog(page).locator('[data-k="kept-theirs"]')).toContainText(`left as it is there: Ch ${n} ON RADIO (added).`);
  await shot(page, info, "changed-02-kept");
  await dialog(page).getByRole("button", { name: /^Write \d+ changes?$/ }).click();
  await expect(dialog(page)).toContainText("Read back: the radio holds the table.", long);
  await dialog(page).getByRole("button", { name: "Close" }).click();
  const now = await names(page);
  expect(now[n]).toBe("ON RADIO");
  expect(now[mine]).toBe("MY EDIT");
  // Written and read back: no notice from Console's own write.
  await page.waitForTimeout(2000);
  await expect(page.locator('[data-k="stale"]')).toHaveCount(0);
});

test("a channel changed on both sides: the write asks which, and either way does it", async ({ page }, info) => {
  await ready(page);
  const n = await state(page, (f) => f.channels.table.channels[2].number as number);
  await onTheRadio(page, `l[2].name = "THEIRS"; return l;`);
  await rename(page, 2, "MINE");
  await write(page);
  const block = dialog(page).locator('[data-k="conflicts"]');
  await expect(block).toContainText(`Changed both here and on the radio: Ch ${n} MINE (changed here, changed on the radio).`, long);
  const go = dialog(page).getByRole("button", { name: /^Write \d+ changes?$/ });
  await expect(go).toBeDisabled();
  await shot(page, info, "changed-03-both");
  await block.getByRole("radio", { name: "Keep the radio's" }).check();
  await expect(dialog(page)).toContainText("Nothing to write");
  await block.getByRole("radio", { name: "Write mine" }).check();
  await expect(go).toBeEnabled();
  await go.click();
  await expect(dialog(page)).toContainText("Read back: the radio holds the table.", long);
  await dialog(page).getByRole("button", { name: "Close" }).click();
  expect((await names(page))[n]).toBe("MINE");
});

test("another radio than the one the table was read from: said, its channels named, and written only on an OK", async ({ page }, info) => {
  await ready(page);
  const n = await free(page);
  await onTheRadio(page, add(n, "ITS OWN"));
  await rename(page, 1, "FROM THE FIRST");
  // The radio connected now is another one, as its ID says.
  await page.evaluate(() => {
    const r = (window as any).ferrite.radio;
    r.info = { ...r.info, uid: r.info.uid.map((x: number) => x ^ 0x5a), callsign: "VE9NEW" };
  });
  await write(page);
  const go = dialog(page).getByRole("button", { name: /^Write \d+ changes?$/ });
  await expect(go).toBeVisible(long);
  const block = dialog(page).locator('[data-k="undo"]');
  await expect(block).toContainText("This is a different radio: the table was read from VA7FER.");
  await expect(block).toContainText(`Ch ${n} ITS OWN (deleted)`);
  await expect(block).toContainText(/Ch 2 (?!FROM THE FIRST)/); // by the name the radio has
  await expect(dialog(page).locator("details.diff")).toHaveAttribute("open", "");
  await expect(go).toBeDisabled();
  await shot(page, info, "changed-04-other-radio");
  await block.getByRole("checkbox", { name: "Write anyway" }).check();
  await expect(go).toBeEnabled();
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
});

test("a whole file over a radio that changed since the read: the channel it would delete is named, and asked about", async ({ page }) => {
  await ready(page);
  const n = await free(page);
  await onTheRadio(page, add(n, "NEW THERE"));
  await page.evaluate(() => {
    const c = (window as any).ferrite.channels;
    c.loadFile(c.fileText("2026-12-23T00:00:00Z", {}), "old.ferrite");
    c.table.channels[1].name = "IN THE FILE";
  });
  await write(page);
  const block = dialog(page).locator('[data-k="undo"]');
  await expect(block).toContainText("The radio changed since the table was read.", long);
  await expect(block).toContainText(`Writing the table replaces or deletes on the radio: Ch ${n} NEW THERE (deleted).`);
  const go = dialog(page).getByRole("button", { name: /^Write \d+ changes?$/ });
  await expect(go).toBeDisabled();
  await block.getByRole("checkbox", { name: "Write anyway" }).check();
  await go.click();
  await expect(dialog(page)).toContainText("Read back: the radio holds the table.", long);
  await dialog(page).getByRole("button", { name: "Close" }).click();
  expect((await names(page))[n]).toBeUndefined();
});
