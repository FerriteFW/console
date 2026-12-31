// A whole setup moved between the two radios Ferrite runs on, on their simulators: Back up everything on one, Open…
// the file on the other, Write each page. Both ways. Before Console 0.9.21 the settings write was refused whole
// (0 7 7 3 Auto below is a percentage on the RT-950 Pro and volts on the RM-08), and nothing said the file was
// another radio's. The RM-08 needs its own simulator (procs.ts rm08SimExe).
import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { connect, disconnect, expect, onRadio, openConsole, shot, test } from "./helpers";
import { rm08SimExe, startBridge, startRm08Bridge, type Bridges } from "./procs";

test.skip(onRadio(), "writes everything: simulators only");
test.skip(!/rm08/.test(rm08SimExe()), "needs the RM-08's simulator");

// Both simulators each test's own: they are written, and the worker's radio is the next spec's too.
let own: Bridges[] = [];
const both = async () => {
  own = [await startBridge()];
  own.push(await startRm08Bridge());
  return { rt950: own[0].url, rm08: own[1].url };
};
test.afterEach(async ({ page }) => {
  page.on("dialog", (d) => void d.accept().catch(() => {}));
  await disconnect(page).catch(() => {});
  for (const x of own) x.stop();
  own = [];
});

const long = { timeout: 40_000 };
const f = <T>(page: Page, run: (a: any) => T | Promise<T>, arg?: unknown) => page.evaluate(run as never, arg) as Promise<T>;
const values = (page: Page) =>
  f(page, () => Object.fromEntries((window as any).ferrite.settings.view.groups.flatMap((g: any) => g.items.map((i: any) => [`${i.path || i.id} ${i.name}`, i.value])))) as Promise<Record<string, string>>;
const dialog = (page: Page) => page.getByRole("dialog");
const idle = (page: Page) => expect.poll(() => f(page, () => !(window as any).ferrite.radio.busy && !(window as any).ferrite.satellites.busy), long).toBe(true);

/** Console on the radio behind `url`, at Radio Settings, read. */
async function on(page: Page, url: string) {
  await openConsole(page, "settings", url);
  await connect(page);
  await expect.poll(() => f(page, () => !!(window as any).ferrite.settings.record), long).toBe(true);
  await idle(page);
}

/** Settings changed and written, as the pages' Write does. */
async function set(page: Page, want: Record<string, string>) {
  const r = await f(
    page,
    async (w) => {
      const s = (window as any).ferrite.settings;
      for (const [k, v] of Object.entries(w)) s.change(k, v);
      const refused = { ...s.refused };
      await s.startWrite();
      await s.commitWrite();
      const ok = s.write?.verified;
      s.closeWrite();
      return { refused, ok };
    },
    want,
  );
  expect(r).toEqual({ refused: {}, ok: true });
}

/** The channels, presets and APRS settings changed too: another name, a new channel on 1.25 m, a preset, the beacon. */
async function setRest(page: Page) {
  const r = await f(page, async () => {
    const { channels: c, aprsSettings: a } = (window as any).ferrite;
    await c.read();
    c.table.channels[0].name = "MOVED";
    c.table.channels.push({ ...c.table.channels[0], number: 700, name: "ONE25", rx: "223.50000", duplex: "", offset: "", tx_tone: "off", rx_tone: "off" });
    c.presets = c.presets.slice(0, 2);
    await c.startWrite();
    c.agree(true);
    await c.commitWrite();
    const first = c.write?.verified ? "" : c.write?.error || "channels";
    c.closeWrite();
    await a.read();
    const item = a.view.items.find((i: any) => i.kind === "pick" && i.choices.length > 2);
    a.change(item.id, item.choices.find((x: string) => x !== item.value));
    await a.startWrite();
    await a.commitWrite();
    const second = a.write?.verified ? "" : a.write?.error || "aprs";
    a.closeWrite();
    return first || second;
  });
  expect(r).toBe("");
}

const held = (page: Page) =>
  f(page, async () => {
    const { channels: c, aprsSettings: a, lists, satellites } = (window as any).ferrite;
    const { set, home, presets } = await c.readRadio();
    const aprs = await a.readRadio();
    const list: Record<string, unknown> = {};
    for (const k of ["quick", "waypoints", "dtmf", "pager"]) list[k] = JSON.parse(lists[k].fileText(await lists[k].readRadio(), "", {}))[k === "quick" ? "messages" : k === "dtmf" ? "memories" : k === "pager" ? "names" : k];
    // (the APRS page's own values: Battery Save and Watch, read with them, are Radio Settings')
    return JSON.parse(JSON.stringify({ set, home, presets: presets.map(({ origin, ...p }: any) => p), aprs: Array.from(aprs.record), list, sats: JSON.parse(await satellites.backup("", {})).satellites.length }));
  });

async function backUp(page: Page) {
  const dl = page.waitForEvent("download", long);
  await page.getByRole("button", { name: "Back up everything" }).click();
  const d = await dl;
  return { name: d.suggestedFilename(), mimeType: "application/zip", buffer: readFileSync((await d.path())!) };
}

/** `section`'s Write, its review checked, then written and read back. */
async function write(page: Page, section: string, review: (d: Locator) => Promise<void>, done: RegExp) {
  await f(page, (s) => void (location.hash = `#/${s}`), section);
  await page.getByRole("button", { name: /^Write to radio/ }).click();
  const go = dialog(page).getByRole("button", { name: /^Write \d+ changes?$/ });
  await expect(go).toBeVisible(long);
  await review(dialog(page));
  const anyway = dialog(page).getByRole("checkbox", { name: "Write anyway" });
  if (await anyway.count()) await anyway.check();
  await expect(go).toBeEnabled();
  await go.click();
  await expect(dialog(page)).toContainText(done, long);
  await dialog(page).getByRole("button", { name: "Close" }).click();
}

const SHARED = { "0 7 1 1": "Daylight", "0 8 3 1": "10", "0 1 1": "A+B", "0 7 6": "Off", "0 8 1": "300 s", "0 9 1 4": "Off" };
const RT950 = { "0 7 4 2": "4", "0 7 4 5": "Always", "0 7 7 1": "Level 2", "0 7 7 2": "Off", "0 7 7 3": "30 %" };
const NAMES = ["0 7 4 2 Brightness", "0 7 4 5 Key light", "0 7 4 6 Dim", "0 7 4 7 Dark after", "0 7 7 1 Battery Save", "0 7 7 2 Low Power Mode", "0 7 7 3 Auto below"];
const BT = ["0 3 9 3 Devices", "0 3 9 5 BT volume", "0 3 9 6 BT mic gain", "0 3 9 7 Use for", "0 3 9 8 Headset PTT"];

for (const [from, to] of [["RT-950 Pro", "RM-08"], ["RM-08", "RT-950 Pro"]] as const)
  test(`a setup moves from an ${from} to an ${to}, and what doesn't carry over is named first`, async ({ page }, info) => {
    test.setTimeout(240_000);
    const toRm08 = to === "RM-08";
    const url = await both();
    const [a, z] = toRm08 ? [url.rt950, url.rm08] : [url.rm08, url.rt950];

    await on(page, a);
    // the levels that aren't settings on an RM-08 set on the RT-950 Pro only, whichever end it is
    await set(page, toRm08 ? { ...SHARED, ...RT950, "xb.power": "Mid" } : SHARED);
    await setRest(page);
    const file = await values(page);
    const sent = await held(page);
    const saved = await backUp(page);

    await on(page, z);
    if (!toRm08) await set(page, RT950);
    const was = await values(page);
    await page.locator('input[type=file][accept^=".json"]').first().setInputFiles(saved);
    const left = toRm08 ? [...NAMES, "Crossband repeater power (Low: this radio repeats on Low only)"] : [...BT, ...NAMES];
    const note = `This file is from an ${from}. Not carried over: ${left.join(", ")}. This ${to} keeps its own for these; the rest carries over.`;
    await expect(page.locator(".banner.ok")).toContainText(note, long); // on opening
    await write(
      page,
      "settings",
      async (d) => {
        await expect(d.locator('[data-k="moved"]')).toHaveText(note); // and before anything is written
        await expect(d.locator(".problems")).toHaveCount(0);
        await expect(d).not.toContainText("Other settings");
        await shot(page, info, `moved-settings-${toRm08 ? "rm08" : "rt950"}`);
      },
      /Read back: the radio holds these settings/,
    );
    await write(
      page,
      "channels",
      async (d) => {
        const carries = `This table is from an ${from}. All of it carries over to this ${to}.`;
        await expect(d.locator('[data-k="moved"]')).toHaveText(toRm08 ? `${carries} An RM-08 may refuse to transmit on 1.25 m: Ch 700 ONE25.` : carries);
        await shot(page, info, `moved-channels-${toRm08 ? "rm08" : "rt950"}`);
      },
      /Read back: the radio holds the table/,
    );
    await write(page, "aprs-settings", (d) => expect(d.locator('[data-k="moved"]')).toHaveText(`This file is from an ${from}. All of it carries over to this ${to}.`), /Read back: the radio holds these APRS settings/);

    // What the radio holds now: the file's, but for what was named, which is as it was.
    await f(page, () => (window as any).ferrite.settings.read());
    const now = await values(page);
    const differs = Object.keys(file).filter((k) => k in now && file[k] !== now[k]);
    for (const k of differs) expect([...NAMES, "xb.power Power"], `${k}: ${file[k]} in the file, ${now[k]} now`).toContain(k);
    for (const k of NAMES) expect(now[k], k).toBe(was[k]);
    expect(now["xb.power Power"]).toBe("Low");
    if (!toRm08) expect(now["0 7 7 1 Battery Save"]).toBe("Level 2");
    expect(await held(page)).toEqual(sent);
  });

test("edits made on an RT-950 Pro's settings, written to an RM-08: only those that carry over, the other named", async ({ page }) => {
  test.setTimeout(120_000);
  const url = await both();
  await on(page, url.rt950);
  await f(page, () => {
    const s = (window as any).ferrite.settings;
    s.change("0 7 1 1", "Daylight");
    s.change("0 7 7 1", "Level 3");
  });
  await page.waitForTimeout(600); // kept for the next visit (keptEdits.svelte.ts)
  page.once("dialog", (d) => void d.accept());
  await on(page, url.rm08);
  await write(
    page,
    "settings",
    async (d) => {
      await expect(d.locator('[data-k="moved"]')).toHaveText("What you edited is from an RT-950 Pro. Not carried over: 0 7 7 1 Battery Save. This RM-08 keeps its own for these; the rest carries over.");
      await expect(d.getByRole("button", { name: "Write 1 change" })).toBeVisible();
    },
    /Read back: the radio holds these settings/,
  );
  expect((await values(page))["0 7 1 1 Theme"]).toBe("Daylight");
});

test("an RM-08's settings opened with no radio, then written to an RT-950 Pro: it keeps its own Battery Save", async ({ page }) => {
  test.setTimeout(120_000);
  const url = await both();
  await on(page, url.rm08);
  await set(page, { "0 7 1 1": "Daylight" });
  const dl = page.waitForEvent("download", long);
  await page.getByRole("button", { name: "Back up settings" }).click();
  const d = await dl;
  const saved = { name: d.suggestedFilename(), mimeType: "application/zip", buffer: readFileSync((await d.path())!) };
  await openConsole(page, "settings", url.rt950);
  await page.locator('input[type=file][accept^=".json"]').first().setInputFiles(saved);
  await expect.poll(() => f(page, () => !!(window as any).ferrite.settings.record), long).toBe(true);
  await connect(page);
  await idle(page);
  await write(page, "settings", (w) => expect(w.locator('[data-k="moved"]')).toContainText(`This file is from an RM-08. Not carried over: ${BT.join(", ")}, ${NAMES.join(", ")}.`), /Read back: the radio holds these settings/);
  const now = await values(page);
  expect([now["0 7 1 1 Theme"], now["0 7 7 1 Battery Save"] === "Off", now["0 7 7 3 Auto below"]]).toEqual(["Daylight", false, expect.stringMatching(/%$/)]);
});
