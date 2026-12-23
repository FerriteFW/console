// Satellites (SAT-2, SAT-3, SAT-13, SAT-15, SAT-18, SAT-21, SAT-26, SAT-27; LINK-63 – LINK-65) through the bridge: the
// list from data.ferritefw.dev (tests/e2e/fixtures/satellites/sats.json: six satellites, one with only a 10 m
// transmitter the radio can't use), picks, your own satellite from a pasted TLE, a write (clock, picks, info with the
// declination) read back from the radio, and the update on connect when the list is newer, at most once a day: fresh
// elements for the satellites the radio holds, none added or removed (console#259). Simulator only: a
// test shouldn't rewrite a radio's satellites.
import { type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { connect, disconnect, expect, onRadio, openConsole, shot, state, test } from "./helpers";
import { DATA, blockTiles } from "./sitedata";

test.skip(onRadio(), "rewrites the radio's satellites: simulator only");
test.afterEach(async ({ page }) => disconnect(page));

const long = 30_000;
const FIX = readFileSync(new URL("./fixtures/satellites/sats.json", import.meta.url), "utf8");
const day = 86_400;
const utc = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;

/** The fixture built on `built`, every element epoch `shift` days later. */
function file(built: string, shift = 0): string {
  const f = JSON.parse(FIX);
  f.built = built;
  for (const s of f.satellites) s.elements.epoch = new Date(Date.parse(`${s.elements.epoch}Z`) + shift * day * 1000).toISOString().replace("Z", "");
  return JSON.stringify(f);
}

/** data.ferritefw.dev's satellites/sats.json from `body()` (asked again on every fetch); anything else 404. */
async function serveSats(page: Page, body: () => string): Promise<string[]> {
  const asked: string[] = [];
  await blockTiles(page);
  await page.route(`${DATA}/**`, async (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    asked.push(path);
    const headers = { "Access-Control-Allow-Origin": "*" };
    if (path === "satellites/sats.json") return route.fulfill({ body: body(), contentType: "application/json", headers });
    return route.fulfill({ status: 404, body: "Not Found", headers });
  });
  return asked;
}

type Held = { id: number; short: string; epoch: number }[];
const held = (page: Page) => state(page, (f: any) => (f.satellites.held as Held | null)?.map((s) => ({ id: s.id, short: s.short, epoch: s.epoch })) ?? null);
const info = (page: Page) => state(page, (f: any) => f.satellites.info as { decl: number | null; stamp: number; written: number } | null);
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Satellites" });
// one table (Alex, Nov 14, 2026): the list, sorted by next pass; "On the radio" says which the radio holds
const listRows = (page: Page) => page.getByRole("table", { name: "Satellites" }).locator("tbody tr");
const radioRows = (page: Page) => listRows(page).filter({ has: page.locator("td.onradio.yes") });

/** Connected on the Satellites page with the radio's satellites read. */
async function ready(page: Page) {
  await connect(page);
  await expect.poll(() => held(page), { timeout: long, message: "the radio's satellites read" }).not.toBeNull();
  await expect.poll(() => state(page, (f: any) => f.satellites.busy as string), { timeout: long }).toBe("");
}

/** A radio with no satellites: the simulator starts with some of its own, which a Write now leaves on it. */
async function empty(page: Page) {
  await page.evaluate(async () => {
    const f = (window as any).ferrite;
    await f.radio.connectedLink.writeRecords(12, [{ index: 0xffff, record: new Uint8Array() }]);
    await f.satellites.readRadio();
  });
}

/** Write with the toolbar; the page's note says how many. */
async function write(page: Page, n: number) {
  await toolbar(page).getByRole("button", { name: "Write to radio" }).click();
  await expect(page.locator(".pg-banner.ok")).toContainText(`Wrote ${n} satellites and set the radio's clock`, { timeout: long });
}

test("the list: only what an FM handheld can work, all written, with the clock and declination, read back", async ({ page }, info_) => {
  await serveSats(page, () => file("2026-10-31"));
  await openConsole(page, "satellites");
  await page.evaluate(() => ((window as any).ferrite.library.placeText = "49.2827, -123.1207"));
  await expect(listRows(page)).toHaveCount(5);
  await expect(page.getByRole("table", { name: "Satellites" })).not.toContainText("TEVEL2-8");
  await expect(page.locator("[data-status]")).toContainText("List of 2026-10-31: 5 satellites an FM handheld can work.");
  // SAT-27: every one picked to start (all two-way)
  await expect(page.getByRole("checkbox", { name: /^Pick / })).toHaveCount(5);
  await expect(page.locator('[data-k="picks"]')).toContainText("Picked for the radio: 5 of 32");
  await expect(listRows(page).filter({ hasText: "SO-50" })).toContainText("tone 67.0 (arm 74.4)");
  await ready(page);
  await empty(page);
  await shot(page, info_, "satellites-01-list");
  const before = Math.floor(Date.now() / 1000);
  await write(page, 5);
  await expect(page.locator(".pg-banner.ok")).toContainText(/declination \d+\.\d° [EW] at /);
  await expect(radioRows(page)).toHaveCount(5);
  const listed = await state(page, (f: any) => f.satellites.file.sats.map((s: { id: number }) => s.id) as number[]);
  expect((await held(page))!.map((s) => s.id)).toEqual(listed); // the whole list, in its order
  await expect(page.locator('[data-k="radio-state"]')).toContainText("The radio has your picks (5 satellites).");
  // sorted by next pass: up now first, then the soonest
  const order = await listRows(page).locator("td.pass").allTextContents();
  const up = order.filter((t) => t.startsWith("Up now")).length;
  expect(order.slice(0, up).every((t) => t.startsWith("Up now"))).toBe(true);
  await expect(radioRows(page).filter({ hasText: "SO-50" })).toContainText("arm 74.4");
  const i = (await info(page))!;
  expect(i.stamp).toBe(utc("2026-10-31"));
  expect(i.written).toBeGreaterThanOrEqual(before);
  expect(i.decl).not.toBeNull();
  const clock = await state(page, (f: any) => f.satellites.clock as { now: number; source: string });
  expect(Math.abs(clock.now - before)).toBeLessThan(120);
  await expect(page.locator("[data-radio-info]")).toContainText("5 of 32 satellites · declination");
  await shot(page, info_, "satellites-02-written");
});

test("SAT-21: a connect gives the radio's satellites fresh elements when the list is newer, once a day; a radio with none gets the picks", async ({ page }) => {
  let body = file("2026-10-30");
  await serveSats(page, () => body);
  await openConsole(page, "satellites");
  await expect(listRows(page)).toHaveCount(5);
  await ready(page);
  await empty(page);
  await write(page, 5);
  const was = (await held(page))!;
  expect(was.length).toBe(5);
  expect((await info(page))!.stamp).toBe(utc("2026-10-30"));
  await disconnect(page);

  // Two days on, a newer list (every epoch a day later): the connect writes it, no prompt.
  body = file("2026-11-01", 1);
  await page.clock.setSystemTime(Date.now() + 2 * day * 1000);
  await page.goto("about:blank"); // a new visit: nothing kept in memory
  await openConsole(page, "live");
  await ready(page);
  const toast = page.locator("[data-sat-toast]");
  await expect(toast).toContainText("Updated 5 of the radio's 5 satellites with fresh elements (data of 2026-11-01).", { timeout: long });
  await expect.poll(async () => (await info(page))?.stamp, { timeout: long }).toBe(utc("2026-11-01"));
  const now = (await held(page))!;
  expect(now.map((s) => s.id)).toEqual(was.map((s) => s.id));
  expect(now.map((s) => s.epoch - was.find((w) => w.id === s.id)!.epoch)).toEqual([day, day, day, day, day]);
  const written = (await info(page))!.written;
  await toast.getByRole("button", { name: "Dismiss" }).click();
  await disconnect(page);

  // An even newer list at once: written under a day ago, so no second write.
  body = file("2026-11-02", 2);
  await ready(page);
  await page.waitForTimeout(3000);
  await expect(toast).toHaveCount(0);
  expect((await info(page))!.written).toBe(written);

  // A radio holding none, with Keep satellites up to date off: nothing is put on it; the page says what Write does.
  const clear = () => page.evaluate(() => (window as any).ferrite.radio.connectedLink.writeRecords(12, [{ index: 0xffff, record: new Uint8Array() }]));
  const auto = (on: boolean) => page.evaluate((v) => ((window as any).ferrite.satellites.auto = v), on);
  await clear();
  await disconnect(page);
  await openConsole(page, "satellites");
  await expect(listRows(page)).toHaveCount(5);
  await page.getByRole("checkbox", { name: /^Pick / }).first().uncheck();
  await auto(false);
  await ready(page);
  await page.waitForTimeout(1000);
  await expect(toast).toHaveCount(0);
  expect(await held(page)).toEqual([]);
  await expect(page.locator('[data-k="radio-state"]')).toContainText("The radio holds no satellites yet: Write puts your picks on it.");
  await disconnect(page);

  // With it on, a connect puts the picks on it: the four still ticked, not the whole list.
  await auto(true);
  const picks = await state(page, (f: any) => f.satellites.pickedIds as number[]);
  expect(picks.length).toBe(4);
  await connect(page);
  await expect(toast).toContainText("The radio held no satellites: put your 4 picks on it (data of 2026-11-02).", { timeout: long });
  expect((await held(page))!.map((s) => s.id)).toEqual(picks);
});

test("SAT-23: one list sorted by next pass; the map shows the satellite picked in its menu or a row clicked", async ({ page }) => {
  await serveSats(page, () => file("2026-10-31"));
  await openConsole(page, "satellites");
  await page.evaluate(() => ((window as any).ferrite.library.placeText = "49.2827, -123.1207"));
  await expect(listRows(page)).toHaveCount(5);
  await ready(page);
  const menu = page.getByRole("combobox", { name: "Satellite on the map" });
  const caption = page.locator('[data-k="satmap"]');
  await expect(menu).toBeVisible();
  // SAT-23: each satellite's next pass over the place, and the map's passes
  await expect(page.getByRole("table", { name: "Satellites" }).locator("td.pass").first()).toHaveText(/(Up now until|Today|Tomorrow|[A-Z][a-z]{2}) .*\d+°|none in 2 days/);
  await expect(page.locator('[data-k="pass"]')).toContainText(/Next over you|Over you now|No pass/);
  // the menu
  await menu.selectOption({ label: "SO-50" });
  await expect(menu.locator("option:checked")).toHaveText("SO-50");
  await expect(caption).toContainText("km up");
  // a row in the list
  await listRows(page).filter({ hasText: "AO-27" }).locator("td.pass").click();
  await expect(menu.locator("option:checked")).toHaveText("AO-27");
  // one table, no second list of the radio's
  await expect(page.getByRole("table")).toHaveCount(1);
  // sorted by next pass: the passes' times never go backwards (no-pass rows last)
  const keys = await listRows(page).evaluateAll((trs) => trs.map((tr) => tr.querySelector("td.pass")?.textContent ?? ""));
  const firstNone = keys.findIndex((k) => k.startsWith("none") || k === "–");
  if (firstNone >= 0) expect(keys.slice(firstNone).every((k) => k.startsWith("none") || k === "–")).toBe(true);
});

/** A TLE line with its checksum (SAT-26: digits added, a minus as 1, modulo 10). */
const sum = (l: string) => l + ([...l].reduce((a, c) => a + (c === "-" ? 1 : /\d/.test(c) ? +c : 0), 0) % 10);
/** SO-50's element set under another catalogue number, checksums right. */
const tleFor = (name: string, id: number) =>
  [
    name,
    sum(`1 ${id}U 02058C   26304.82911449  .00000904  00000+0  12403-3 0  999`),
    sum(`2 ${id}  64.5527  66.1378 0068979 237.1936 122.2515 14.8329683828472`),
  ].join("\n");

/** The fixture with a receive-only satellite (an SSTV downlink, no uplink) at the end. */
function withListenOnly(built: string): string {
  const f = JSON.parse(file(built));
  const so50 = f.satellites.find((s: { id: number }) => s.id === 27607);
  f.satellites.push({
    ...so50,
    id: 99001,
    name: "LISTEN-1",
    short: "LISTEN-1",
    transmitters: [{ desc: "SSTV", mode: "FM", up: null, down: [435000000, 435000000], tone: null }],
  });
  return JSON.stringify(f);
}

test("SAT-26, SAT-27: your own satellite from a TLE, picks kept, and Write puts the picked set on the radio", async ({ page }, info_) => {
  let body = withListenOnly("2026-10-31");
  await serveSats(page, () => body);
  await openConsole(page, "satellites");
  await expect(listRows(page)).toHaveCount(6);
  const pick = (name: string) => page.getByRole("checkbox", { name: `Pick ${name}`, exact: true });
  const picks = page.locator('[data-k="picks"]');
  // two-way picked to start, receive only off
  await expect(listRows(page).filter({ hasText: "LISTEN-1" })).toContainText("receive only");
  await expect(pick("LISTEN-1")).not.toBeChecked();
  await expect(pick("SO-50")).toBeChecked();
  await expect(picks).toContainText("5 of 32");

  // your own: the checksum checked, then the band, then added and picked
  await page.getByRole("button", { name: "Add your own satellite" }).click();
  const form = page.getByRole("region", { name: "Your satellite" });
  const good = tleFor("MYSAT 1", 99900);
  await form.getByLabel("TLE").fill(good.replace("64.5527", "64.5528"));
  await form.getByLabel("Downlink 1").fill("29.400");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form.locator('[data-k="custom-error"]')).toContainText("Line 2's checksum doesn't match");
  await form.getByLabel("TLE").fill(good);
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form.locator('[data-k="custom-error"]')).toContainText("the downlink 29.400 MHz is outside what the radio receives for a satellite (64-630 and 756-1300 MHz)");
  // SAT-28: off 2 m and 70 cm only receive only: with an uplink, refused
  await form.getByLabel("Downlink 1").fill("401.500");
  await form.getByLabel("Uplink 1").fill("145.850");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form.locator('[data-k="custom-error"]')).toContainText("leave the uplink empty to listen only");
  await form.getByLabel("Uplink 1").fill("");
  await shot(page, info_, "satellites-03-own-form");
  await form.getByLabel("Downlink 1").fill("435.300");
  await form.getByLabel("Name on the radio").fill("MYSAT");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator('[data-k="custom-note"]')).toContainText("Added your satellite.");
  const mine = listRows(page).filter({ hasText: "MYSAT" });
  await expect(mine).toContainText("yours");
  await expect(mine).toContainText("Beacon ↓435.300 (receive only)");
  await expect(mine.locator("td").nth(4)).toContainText(/day|today/); // its data age, like the others
  await expect(pick("MYSAT")).toBeChecked();
  await expect(picks).toContainText("6 of 32");

  // one with the number of a satellite on the list takes its place
  await page.getByRole("button", { name: "Add your own satellite" }).click();
  await form.getByLabel("TLE").fill(tleFor("SAUDISAT 1C (SO-50)", 27607));
  await form.getByLabel("Name on the radio").fill("MY SO-50");
  await form.getByLabel("Downlink 1").fill("436.795");
  await form.getByLabel("Uplink 1").fill("145.850");
  await form.getByLabel("Tone 1").fill("67.0");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator('[data-k="custom-note"]')).toContainText("SO-50 (catalogue number 27607) is on the list too: yours takes its place");
  await expect(listRows(page)).toHaveCount(7);
  await expect(pick("MY SO-50")).toBeChecked();

  // the picks changed: one off, the receive-only one on
  await pick("AO-27").uncheck();
  await pick("LISTEN-1").check();
  await expect(picks).toContainText("6 of 32 (your picks)");

  await shot(page, info_, "satellites-04-picks");
  // Write puts the picked set on the radio, yours as typed
  await ready(page);
  await empty(page);
  await write(page, 6);
  const want = [25544, 26931, 27607, 61781, 99001, 99900];
  expect((await held(page))!.map((s) => s.id).sort((a, b) => a - b)).toEqual(want);
  expect((await held(page))!.find((s) => s.id === 27607)!.short).toBe("MY SO-50");
  expect((await held(page))!.find((s) => s.id === 99900)!.short).toBe("MYSAT");
  await expect(page.locator('[data-k="radio-state"]')).toContainText("The radio has your picks (6 satellites).");
  await disconnect(page);

  // kept with Console's settings: a new visit has them; yours removed, a Write two days later puts the rest on
  await page.goto("about:blank");
  await openConsole(page, "satellites");
  await expect(listRows(page)).toHaveCount(7);
  await expect(pick("AO-27")).not.toBeChecked();
  await expect(pick("LISTEN-1")).toBeChecked();
  await expect(pick("MYSAT")).toBeChecked();
  await mine.getByRole("button", { name: "Remove" }).click();
  await expect(listRows(page)).toHaveCount(6);
  await expect(picks).toContainText("5 of 32");
  // a satellite gone from the file drops out of the picks quietly
  body = file("2026-11-01");
  await page.getByRole("button", { name: "Reload list" }).click();
  await expect(listRows(page)).toHaveCount(5);
  await expect(picks).toContainText("4 of 32");
  await page.clock.setSystemTime(Date.now() + 2 * day * 1000);
  await openConsole(page, "satellites");
  await ready(page);
  // the connect took nothing off; the line says what Write does: LISTEN-1, gone from the list, stays until unticked
  expect((await held(page))!.length).toBe(6);
  await expect(page.locator('[data-k="radio-state"]')).toContainText("The radio holds 6 satellites, not your picks: Write takes off MYSAT.");
  await write(page, 5);
  expect((await held(page))!.map((s) => s.id).sort((a, b) => a - b)).toEqual([25544, 26931, 27607, 61781, 99001]);
  expect((await held(page))!.find((s) => s.id === 27607)!.short).toBe("MY SO-50");
});

test("console#259: a radio's satellites this computer doesn't know stay on it, and the ones it knows get fresh elements", async ({ page }, info_) => {
  let body = file("2026-10-30");
  await serveSats(page, () => body);
  await openConsole(page, "satellites");
  await expect(listRows(page)).toHaveCount(5);
  await page.evaluate((tle) => (window as any).ferrite.satellites.saveCustom({ tle, short: "MYSAT", tps: [{ desc: "", mode: "FM", down: "435.300", up: "", tone: "" }] }), tleFor("MYSAT 1", 99900));
  await page.getByRole("checkbox", { name: "Pick AO-27", exact: true }).uncheck();
  await ready(page);
  await empty(page);
  await write(page, 5);
  const record = (id: number) => page.evaluate((i) => [...((window as any).ferrite.satellites.held.find((s: { id: number }) => s.id === i)?.record ?? [])] as number[], id);
  const was = (await held(page))!;
  const mine = await record(99900);
  await disconnect(page);

  // Another computer: none of the picks or own satellites, two days on, with a newer list.
  body = file("2026-11-01", 1);
  await page.clock.setSystemTime(Date.now() + 2 * day * 1000);
  await page.evaluate(() => ["satsPicks", "satsCustom", "satsOpened", "satsDropped"].forEach((k) => localStorage.removeItem(k)));
  await page.goto("about:blank");
  await openConsole(page, "satellites");
  await ready(page);
  await expect(page.locator("[data-sat-toast]")).toBeVisible({ timeout: long });
  const now = (await held(page))!;
  expect(now.map((s) => s.id)).toEqual(was.map((s) => s.id)); // none added or removed, each in its place
  expect(await record(99900)).toEqual(mine);
  expect(now.filter((s) => s.id !== 99900).map((s) => s.epoch - was.find((w) => w.id === s.id)!.epoch)).toEqual([day, day, day, day]);
  await expect(page.locator("[data-sat-toast]")).toContainText("Updated 4 of the radio's 5 satellites with fresh elements (data of 2026-11-01).");

  // The page says how this computer's picks differ, and either way is one press.
  const line = page.locator('[data-k="radio-state"]');
  await expect(line).toContainText("The radio holds 5 satellites, not your picks: Write adds AO-27.");
  const own = page.getByRole("checkbox", { name: "Pick MYSAT", exact: true });
  await expect(own).toBeChecked();
  await shot(page, info_, "satellites-05-differs");
  await line.getByRole("button", { name: "Use the radio's instead" }).click();
  await expect(line).toContainText("The radio has your picks (5 satellites).");
  await expect(page.getByRole("checkbox", { name: "Pick AO-27", exact: true })).not.toBeChecked();

  // A Write leaves it there too, until it is unticked.
  await page.getByRole("checkbox", { name: "Pick AO-27", exact: true }).check();
  await write(page, 6);
  expect(await record(99900)).toEqual(mine);
  await own.uncheck();
  await expect(line).toContainText("Write takes off MYSAT.");
  await write(page, 5);
  expect(await record(99900)).toEqual([]);
});

test("SAT-26, SAT-14.1 (console#241): a custom transmitter marked SSTV writes its SSTV bit, also over one the radio holds", async ({ page }) => {
  await serveSats(page, () => file("2026-10-31"));
  await openConsole(page, "satellites");
  await expect(listRows(page)).toHaveCount(5);
  // the held record's flags byte (the link record's byte 1)
  const flags = () =>
    state(page, (f: any) => (f.satellites.held as { id: number; record: number[] }[] | null)?.find((s) => s.id === 99901)?.record[1] ?? null);
  // added as a plain receive-only FM transmitter and written: no SSTV bit
  await page.getByRole("button", { name: "Add your own satellite" }).click();
  const form = page.getByRole("region", { name: "Your satellite" });
  await form.getByLabel("TLE").fill(tleFor("SSTVSAT", 99901));
  await form.getByLabel("Downlink 1").fill("437.100");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator('[data-k="custom-note"]')).toContainText("Added your satellite.");
  await ready(page);
  await empty(page);
  await write(page, 6);
  await expect.poll(() => flags(), { timeout: long }).toBe(0);
  // Edit: SSTV refuses an uplink, then the mode alone sets the bit, though the radio holds the old flags byte
  const mine = listRows(page).filter({ hasText: "SSTVSAT" });
  await mine.getByRole("button", { name: "Edit" }).click();
  await form.getByLabel("Mode 1").selectOption("SSTV");
  await form.getByLabel("Uplink 1").fill("145.850");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.locator('[data-k="custom-error"]')).toContainText("SSTV is receive only");
  await form.getByLabel("Uplink 1").fill("");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  await write(page, 6);
  await expect.poll(() => flags(), { timeout: long }).toBe(0x04);
});
