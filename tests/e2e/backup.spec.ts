// Back up everything (console#253): every part the radio gives, in one .ferrite, which opens with every part the same;
// a part the radio doesn't give is named; when each radio was last backed up. And a pager write's Put the radio back.
// Simulator only: it writes contacts, pager names and satellites.
import { type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { connect, disconnect, expect, onRadio, openConsole, saveKept, shot, state, test } from "./helpers";
import { DATA, blockTiles } from "./sitedata";
import { readZip } from "../../src/lib/zip";

test.skip(onRadio(), "writes contacts, pager names and satellites: simulator only");
test.afterEach(async ({ page }) => disconnect(page));

const SATS = readFileSync(new URL("./fixtures/satellites/sats.json", import.meta.url), "utf8");
const long = { timeout: 30_000 };
const toast = (page: Page) => page.locator(".toast:not([data-sat-toast])");

/** A TLE line with its checksum. */
const sum = (l: string) => l + ([...l].reduce((a, c) => a + (c === "-" ? 1 : /\d/.test(c) ? +c : 0), 0) % 10);
const TLE = [
  "MYSAT 1",
  sum("1 99900U 02058C   26304.82911449  .00000904  00000+0  12403-3 0  999"),
  sum("2 99900  64.5527  66.1378 0068979 237.1936 122.2515 14.8329683828472"),
].join("\n");

async function serveSats(page: Page) {
  await blockTiles(page);
  await page.route(`${DATA}/**`, (r) => {
    const headers = { "Access-Control-Allow-Origin": "*" };
    return new URL(r.request().url()).pathname === "/satellites/sats.json"
      ? r.fulfill({ body: SATS, contentType: "application/json", headers })
      : r.fulfill({ status: 404, body: "Not Found", headers });
  });
}

/** Back up everything from the File menu: the notice, and the file's bytes and parts. */
async function backUpAll(page: Page) {
  await page.getByRole("toolbar", { name: "Channels" }).getByRole("button", { name: /^File/ }).click();
  const dl = page.waitForEvent("download", long);
  await page.getByRole("menuitem", { name: /^Back up everything/ }).click();
  const d = await dl;
  const bytes = readFileSync(await d.path());
  const zip = await readZip(bytes);
  const part = (n: string) => (zip.has(`${n}.json`) ? JSON.parse(new TextDecoder().decode(zip.get(`${n}.json`))) : null);
  return { name: d.suggestedFilename(), bytes, part };
}

/** Every write over with the page idle. */
const idle = (page: Page) => expect.poll(() => state(page, (f) => `${f.radio.busy}${(f as any).satellites.busy}${(f as any).contacts.busy}`), long).toBe("");

test("contacts, pager names and satellites are in it, and open the same", async ({ page }, info) => {
  await serveSats(page);
  await openConsole(page, "channels");
  await connect(page);
  await expect.poll(() => state(page, (f) => !!f.channels.base && !!(f as any).satellites.file), long).toBe(true);
  await idle(page);
  await page.evaluate(async (tle) => {
    const f = (window as any).ferrite;
    await f.contacts.write([{ call: "VE9TST-5", name: "Bench" }]);
    const l = f.lists.pager;
    l.edit(2, { capcode: 1234567, name: "Fire hall 3" });
    await l.startWrite();
    await l.commitWrite();
    l.closeWrite();
    await f.satellites.saveCustom({ tle, short: "MYSAT", tps: [{ desc: "", mode: "FM", down: "435.300", up: "", tone: "" }] });
    f.satellites.pick(26931, false);
    await f.satellites.write();
  }, TLE);
  const held = () => state(page, (f) => ((f as any).satellites.held as { id: number; short: string; record: number[] }[]).map((s) => `${s.id} ${s.short} ${s.record}`).sort());
  const was = await held();
  expect(was.some((s) => s.startsWith("99900 MYSAT"))).toBe(true);

  const { name, bytes, part } = await backUpAll(page);
  await expect(toast(page)).toContainText(/contacts \(\d+\).*pager names \(1\), satellites \(\d+\)/);
  await expect(toast(page)).not.toContainText("didn't give");
  await shot(page, info, "backup-01-everything");
  expect(part("contacts").contacts).toContainEqual({ call: "VE9TST-5", name: "Bench" });
  expect(part("pager").names).toEqual([{ number: 3, capcode: 1234567, name: "Fire hall 3" }]);
  expect(part("satellites").satellites).toHaveLength(was.length);
  expect(part("satellites").own).toHaveLength(1);

  // The radio loses them, and so does this Console (another computer).
  await page.evaluate(async () => {
    const f = (window as any).ferrite;
    await f.contacts.write([], ["VE9TST-5"]);
    f.lists.pager.clear(2);
    await f.lists.pager.startWrite();
    await f.lists.pager.commitWrite();
    f.lists.pager.closeWrite();
    await f.radio.connectedLink.writeRecords(12, [{ index: 0xffff, record: new Uint8Array() }]);
    for (const k of ["satsPicks", "satsCustom", "satsOpened", "satsAutoSync"]) localStorage.removeItem(k);
    localStorage.setItem("satsAutoSync", "off");
  });
  await disconnect(page);
  await page.goto("about:blank");
  await openConsole(page, "channels");
  await connect(page);
  await expect.poll(() => state(page, (f) => !!f.channels.base), long).toBe(true);
  await idle(page);
  await page.locator('input[type=file][accept^=".json"]').setInputFiles({ name, mimeType: "application/zip", buffer: bytes });
  await expect(toast(page)).toContainText(/Loaded .*contacts \(\d+\).*pager names \(1\), satellites \(\d+\)/);
  const nav = page.getByRole("navigation", { name: "Sections" });
  await expect(nav.getByRole("link", { name: /^Satellites/ })).toContainText(`${was.length} unwritten`);
  await expect(nav.getByRole("link", { name: /^Decoders/ })).toContainText("1 unwritten");
  expect(await state(page, (f) => (f as any).lists.pager.items[2])).toEqual({ capcode: 1234567, name: "Fire hall 3" });
  expect(await state(page, (f) => (f as any).contacts.pending.list)).toContainEqual({ call: "VE9TST-5", name: "Bench" });

  // Satellites: offered, then used, then written: the same records, and yours is yours again.
  await nav.getByRole("link", { name: /^Satellites/ }).click();
  await expect(page.locator('[data-k="sats-opened"]')).toContainText(`${was.length} satellites from ${name}, not used yet`);
  await shot(page, info, "backup-02-satellites-opened");
  await page.getByRole("button", { name: "Use them" }).click();
  await expect(page.locator('[data-k="sats-opened"]')).toHaveCount(0);
  await expect(page.getByRole("table", { name: "Satellites" }).locator("tr").filter({ hasText: "MYSAT" })).toContainText("yours");
  await expect(page.getByRole("checkbox", { name: "Pick NO-44", exact: true })).not.toBeChecked();
  await page.getByRole("toolbar", { name: "Satellites" }).getByRole("button", { name: "Write to radio" }).click();
  await expect(page.locator(".pg-banner.ok")).toContainText(`Wrote ${was.length} satellites`, long);
  expect(await held()).toEqual(was);
});

test("a part the radio doesn't give is named, and the last backup shows it", async ({ page }) => {
  await serveSats(page);
  await openConsole(page, "channels");
  await connect(page);
  await expect.poll(() => state(page, (f) => !!f.channels.base), long).toBe(true);
  await idle(page);
  const file = page.getByRole("toolbar", { name: "Channels" }).getByRole("button", { name: /^File/ });
  const item = page.getByRole("menuitem", { name: /^Back up everything/ });
  await file.click();
  await expect(item).toContainText("Last: never on this computer");
  await file.click();
  // The pager names (what 17) refused, as firmware without them does.
  await page.evaluate(() => {
    const link = (window as any).ferrite.radio.connectedLink;
    const readMany = link.readMany.bind(link);
    link.readMany = (what: number, ...a: unknown[]) => (what === 17 ? Promise.reject(new Error("unknown record")) : readMany(what, ...a));
  });
  const { part } = await backUpAll(page);
  await expect(toast(page)).toContainText("Not in it, the radio didn't give: pager names (unknown record).");
  expect(part("pager")).toBeNull();
  expect(part("channels")).not.toBeNull();
  await file.click();
  await expect(item).toContainText(/Last: \w+\.? \d+, \d{4}, \d\d:\d\d, not all of it$/);
});

test("pager names: Back up radio… saves them, and Put the radio back brings the old ones back", async ({ page }, info) => {
  await openConsole(page, "decoders-pager-names");
  await connect(page);
  await expect.poll(() => state(page, (f) => (f as any).lists.pager.base !== null), long).toBe(true);
  const bar = page.getByRole("toolbar", { name: "Pager names" });
  const dialog = page.getByRole("dialog");
  const name = page.getByRole("textbox", { name: "Pager name", exact: true });
  const names = () => state(page, (f) => (f as any).lists.pager.base.filter(Boolean).map((n: any) => `${n.capcode} ${n.name}`));
  const go = async () => {
    await dialog.getByRole("button", { name: /^Write \d+ changes?$/ }).click(long);
    await expect(dialog).toContainText("Read back: the radio holds these pager names.", long);
  };
  await page.evaluate(() => {
    const l = (window as any).ferrite.lists.pager;
    l.items = l.empty();
    l.edit(0, { capcode: 765432, name: "Old name" });
  });
  if (await state(page, (f) => (f as any).lists.pager.pending)) {
    await bar.getByRole("button", { name: /^Write to radio/ }).click();
    await go();
    await dialog.getByRole("button", { name: "Close" }).click();
  }
  await bar.getByRole("button", { name: /^File/ }).click();
  const dl = page.waitForEvent("download", long);
  await page.getByRole("menuitem", { name: /^Back up radio/ }).click();
  const zip = await readZip(readFileSync(await (await dl).path()));
  expect.soft([...zip.keys()]).toEqual(["manifest.json", "pager.json"]);

  await page.getByRole("listbox", { name: "Pager names" }).getByRole("option").first().click();
  await name.fill("New name");
  await name.press("Tab");
  await bar.getByRole("button", { name: /^Write to radio/ }).click();
  const kept = await saveKept(page, dialog, "pager-kept.ferrite", "pager").catch(() => null);
  expect.soft(kept?.file?.names).toEqual([{ number: 1, capcode: 765432, name: "Old name" }]);
  await go();
  expect(await names()).toEqual(["765432 New name"]);
  await dialog.getByRole("button", { name: "Put the radio back" }).click();
  await go();
  await shot(page, info, "backup-03-pager-put-back");
  await dialog.getByRole("button", { name: "Close" }).click();
  expect(await names()).toEqual(["765432 Old name"]);
});

test("Save as…: the pager names once read; before that, the notice says they aren't in it", async ({ page }) => {
  await serveSats(page);
  await openConsole(page, "channels");
  await connect(page);
  await expect.poll(() => state(page, (f) => !!f.channels.base), long).toBe(true);
  await idle(page);
  const save = async () => {
    await page.getByRole("toolbar", { name: "Channels" }).getByRole("button", { name: /^File/ }).click();
    const dl = page.waitForEvent("download", long);
    await page.getByRole("menuitem", { name: /^Save as/ }).click();
    return readZip(readFileSync(await (await dl).path()));
  };
  expect((await save()).has("pager.json")).toBe(false);
  await expect(toast(page)).toContainText(/Not in it, not read from the radio yet: .*pager names.*Back up everything/);
  await page.evaluate(async () => {
    const l = (window as any).ferrite.lists.pager;
    await l.read();
    l.edit(4, { capcode: 7654, name: "Neighbours" });
  });
  const zip = await save();
  expect(JSON.parse(new TextDecoder().decode(zip.get("pager.json"))).names).toContainEqual({ number: 5, capcode: 7654, name: "Neighbours" });
  await expect(toast(page)).toContainText(/Not in it, not read from the radio yet: (?!.*pager names)/);
});
