// The Install wizard (#install) and Firmware › Back to stock (#/restore) against the bridge's fakes (tools/fakeboot.py): the bootloader, the reader's console
// and its dump (the Rust reader's fdumpz with coded chunks, BACKUP-9.6; hwtest's fdump), and Ferrite's STOCK_RESTORE; the simulator answers HELLO. The backup, saving it, the SSB patch
// from a synthetic stock file, the install; back to stock; the refusals. Never on a radio: Alex runs the radio checks
// by hand (docs/TESTING.md).
import { crc32, createZip, readZip } from "../../src/lib/zip";
import { type Page, type Route } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { allowUnsigned, expect, noPick, onRadio, resetFake, shot, test } from "./helpers";
import { ferriteDir } from "./procs";

test.skip(onRadio(), "the fakes run on the simulator only");
test.setTimeout(150_000);

// A test can end with a fake holding the cable (the reader after a backup, the bootloader after a restore): the next
// test on this worker gets the simulator back.
test.afterEach(async ({ page }) => {
  await page.goto("about:blank");
  // The fake's mode back to plain: a later spec on this worker connects to the simulator as usual (a mode left with
  // no_hello or stock_ack would leave its HELLO unanswered).
  if (modeFile()) setMode({});
  await resetFake();
});

const modeFile = () => process.env.FERRITE_E2E_FAKEBOOT ?? "";
const dir = () => dirname(modeFile());
const results = () => JSON.parse(readFileSync(join(dir(), "mode.results.json"), "utf8"));
const dumpResult = () => JSON.parse(readFileSync(join(dir(), "mode.dump.json"), "utf8"));
const restoreResult = () => JSON.parse(readFileSync(join(dir(), "mode.restore.json"), "utf8"));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function setMode(m: Record<string, unknown>) {
  writeFileSync(modeFile(), JSON.stringify({ deaf_ms: 300, ...m }));
  for (const f of ["mode.result.json", "mode.results.json", "mode.restore.json", "mode.dump.json", "mode.stock.json"]) if (existsSync(join(dir(), f))) rmSync(join(dir(), f));
}

/** A chip: noise, a non-blank calibration sector, a stretch of text (fdumpz's DEFLATE chunks) and one erased
 * (fdumpz's erased chunks), the update area erased (or holding a pending update). 2 MB (the reader takes 2, 4 or 8)
 * keeps the tests light; a pending update needs the 4 MB one. */
function chip(pending = false, mb = pending ? 4 : 2): Buffer {
  const b = Buffer.alloc(mb << 20);
  let s = 0x2545f491;
  for (let i = 0; i < b.length; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    b[i] = s & 0xff;
  }
  b.write("CH 042 145.4950 FM 12.5k Ferrite ".repeat(4096), 0x100000, "latin1");
  b.fill(0xff, 0x1c0000, 0x1e0000);
  if (mb >= 4) b.fill(0xff, 0x300000);
  if (pending) b.writeUInt16BE(0x5aa5, 0x300000);
  return b;
}

/** Packed as tools/btf.py packs (zero key: the text stays plain): 1 KB key block after 0x400, 0xFF to whole blocks. */
function pack(img: Buffer): Buffer {
  const raw = Buffer.concat([img.subarray(0, 0x400), Buffer.alloc(0x400), img.subarray(0x400)]);
  return Buffer.concat([raw, Buffer.alloc((1024 - (raw.length % 1024)) % 1024, 0xff)]);
}

function image(len: number, mark: string, version = "v9.8.7"): Buffer {
  const img = Buffer.alloc(len);
  for (let i = 0; i < len; i++) img[i] = (i * 7 + 3) & 0xff;
  img.writeUInt32LE(0x20018000, 0);
  img.writeUInt32LE(0x08003201, 4);
  img.write("RT-950      ", 0x3e0, "latin1");
  img.write("RT-950      ", 0x7e0, "latin1");
  img.write(mark, 0x900, "latin1");
  img.write(`\0${version}\0`, 0xa00, "latin1");
  return img;
}

const ferriteBtf = pack(image(24 * 1024 - 1124, "Ferrite terminal"));
/** The Rust reader (ferrite decision 264): fdump and fdumpz in its help; hwtest's has fdump only. */
const readerBtf = pack(image(12 * 1024, "fdump <addr> <len> [baud]\r\nfdumpz <addr> <len> [baud]", "v0.0.1"));
const hwtestBtf = pack(image(12 * 1024, "fdump <addr> <len> [baud]", "v0.0.1"));
/** The restorer (BACKUP-13): its mark, as core's RESTORER_MARK and fakeboot's. */
const restorerBtf = pack(image(12 * 1024, "Ferrite restorer: BACK13", "v0.0.1"));
/** The synthetic stock image of core/tests/fixtures (a run of patch records, nothing of Radtel's). */
const stockBtf = pack(readFileSync(new URL("../../core/tests/fixtures/ssb-synthetic.bin", import.meta.url)));

/** The bundled release, served to the page (the real one comes from scripts/bundle-firmware.mjs). */
async function serveRelease(page: Page, badSum = false, reader = readerBtf) {
  const files: Record<string, Buffer> = { "ferrite-test.btf": ferriteBtf, "reader-test.btf": reader, "restorer-test.btf": restorerBtf };
  await page.route("**/firmware/**", (route: Route) => {
    const name = route.request().url().split("/firmware/")[1].split("?")[0];
    if (name === "manifest.json")
      return route.fulfill({
        json: {
          ferrite: { version: "v9.8.7", file: "ferrite-test.btf", sha256: badSum ? "00".repeat(32) : sha(ferriteBtf) },
          reader: { version: "reader", file: "reader-test.btf", sha256: sha(reader) },
          restorer: { version: "restorer", file: "restorer-test.btf", sha256: sha(restorerBtf) },
        },
      });
    const b = files[name];
    return b ? route.fulfill({ body: b, contentType: "application/octet-stream" }) : route.fulfill({ status: 404 });
  });
}

/** The simulator's radio ID (sim/src/fake.rs; fakeboot's START answer says the same) and another radio's. */
const HERE = "R28JM FRR1S 27V4T WPTH0";
const named = (uid: string) => `rt950pro-backup-${uid.replaceAll(" ", "")}-20261022.bin`;

/** `picker`: a stand-in for Chrome's save dialog that counts its writes; otherwise none (the download). `at`: the
 * Install wizard (#install) or the Back to stock page. */
async function open(page: Page, picker = false, at: "install" | "restore" = "install") {
  // An earlier spec on this worker (firmware.spec's update) may have left a REBOOT remembered: no_hello must hold.
  await resetFake();
  await page.addInitScript((fake) => {
    const w = window as unknown as Record<string, unknown>;
    if (!fake) {
      Object.defineProperty(window, "showSaveFilePicker", { value: undefined, configurable: true });
      return;
    }
    w.__writes = 0;
    Object.defineProperty(window, "showSaveFilePicker", {
      configurable: true,
      value: async (o: { suggestedName: string }) => {
        let data = new Blob();
        return {
          name: o.suggestedName,
          createWritable: async () => ({
            write: async (b: Blob) => {
              w.__writes = (w.__writes as number) + 1;
              data = b;
            },
            close: async () => {},
          }),
          getFile: async () => new File([data], o.suggestedName),
        };
      },
    });
  }, picker);
  if (at === "install") {
    // BACKUP-1.6: Install's radio doesn't answer as Ferrite (stock), unless the test says it does
    const m = existsSync(modeFile()) ? JSON.parse(readFileSync(modeFile(), "utf8")) : { deaf_ms: 300 };
    if (!("no_hello" in m)) writeFileSync(modeFile(), JSON.stringify({ ...m, no_hello: true }));
    await page.goto(`/?bridge=${encodeURIComponent(process.env.FERRITE_E2E_BRIDGE!)}#install`);
    await expect(wizard(page).getByRole("heading", { name: "Install Ferrite" })).toBeVisible();
    await wizard(page).getByRole("button", { name: "Bridge" }).click();
  } else {
    await page.goto(`/?bridge=${encodeURIComponent(process.env.FERRITE_E2E_BRIDGE!)}#/restore`);
    await page.getByRole("button", { name: "Look around without a radio" }).click();
    await card(page, "Back to stock").getByRole("button", { name: "Bridge" }).click();
  }
  await expect(page.locator('[data-k="port"]')).toContainText("Bridge");
  await allowUnsigned(page); // the e2e build's reader, restorer and test firmware are local and unsigned (UPD-27)
}

const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const wizard = (page: Page) => page.getByRole("dialog", { name: "Install Ferrite" });
/** The wizard's step on screen (Connect, Back up, Install, Done; no SSB step: decision 457). */
const step = (page: Page) => wizard(page).locator('[aria-current="step"]');

async function backUp(page: Page) {
  await wizard(page).getByRole("button", { name: "Back up the radio" }).click();
  await expect(wizard(page).getByRole("button", { name: "Save the backup…" })).toBeVisible({ timeout: 90_000 });
}

test("install: the backup finishes and its save step shows by itself; the radio pick never takes over mid-job", async ({ page }) => {
  // Alex, Dec 17, 2026 (a real RT-950 Pro): the save step stayed hidden behind the radio cards until he clicked the
  // RT-950 Pro again. Here no radio is kept (a link straight to #install), the radio drops into the bootloader for
  // the read, and nothing but the wizard's own buttons is clicked.
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath });
  await noPick(page);
  await serveRelease(page);
  await open(page);
  const cards = page.locator('[data-k="radio-pick"]');
  await expect(cards).toHaveCount(0);
  await wizard(page).getByRole("button", { name: "Back up the radio" }).click();
  await expect(cards).toHaveCount(0); // a job started: the RT-950 Pro is the radio
  await expect(page.locator('[data-k="radio-header"]')).toHaveAttribute("data-slug", "rt950");
  await expect(wizard(page).getByRole("button", { name: "Save the backup…" })).toBeVisible({ timeout: 90_000 });
  await expect(cards).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("ferrite-console-radio"))).toBe("rt950");
});

/** A REBOOT through the worker's bridge, as firmware.spec's update sends one (LINK-24); the bridge remembers it. */
async function rebootThroughBridge() {
  const body = [0x21, 1]; // REBOOT, seq 1
  let c = 0xffff; // CRC-16/CCITT-FALSE, the link's
  for (const x of body) {
    c ^= x << 8;
    for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  const raw = [...body, c & 0xff, c >> 8];
  const cobs: number[] = [];
  let block: number[] = [];
  for (const x of raw)
    if (x === 0) cobs.push(block.length + 1, ...block), (block = []);
    else block.push(x);
  cobs.push(block.length + 1, ...block, 0);
  await new Promise<void>((done, fail) => {
    const ws = new WebSocket(process.env.FERRITE_E2E_BRIDGE!);
    ws.onmessage = (m) => {
      if (typeof m.data !== "string" || !JSON.parse(m.data).bridge) return;
      ws.send(new Uint8Array(cobs));
      setTimeout(() => (ws.close(), done()), 1000);
    };
    ws.onerror = () => fail(new Error("the bridge refused the connection"));
  });
}

// An update earlier on this worker (firmware.spec) REBOOTed the simulator through the bridge; the bridge kept that
// REBOOT, so the next Install's radio answered HELLO as Ferrite despite no_hello and Back up stayed off (the
// 0.9.13 e2e runs: install tests timing out on "Back up the radio" behind "This radio runs Ferrite").
test("install: an update earlier on this worker doesn't make the next radio answer as Ferrite", async ({ page }) => {
  await rebootThroughBridge();
  await serveRelease(page);
  await open(page);
  await expect(wizard(page).getByText(/This radio runs Ferrite/)).toHaveCount(0);
  await expect(wizard(page).getByRole("button", { name: "Back up the radio" })).toBeEnabled({ timeout: 20_000 });
});

test("install: back up, save, install; no SSB file asked for", async ({ page }, info) => {
  const flash = chip();
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, flash);
  setMode({ flash: flashPath, corrupt_every: 37, cut_every: 53, marker: "55563835" + "FF".repeat(12) }); // stock's UV85 (BACKUP-12)
  await serveRelease(page);
  await open(page);
  await expect(page.locator('[data-k="release"]')).toContainText("Ferrite v9.8.7"); // the Install tab's Advanced
  await expect(step(page)).toHaveText("Back up");
  await shot(page, info, "70-install-start");

  await backUp(page);
  const b = wizard(page);
  await expect(b.locator('[data-k="uid"]')).not.toHaveText("not reported");
  await expect(b.locator('[data-k="verified"]')).toContainText("matches the radio's");
  await expect(b.locator('[data-k="marker"]')).toContainText("UV85"); // BACKUP-12.1: read with mdump
  // The Rust reader's fdumpz: every kind of chunk crossed (erased, DEFLATE inflated by the browser, raw).
  const dump = dumpResult();
  expect(dump.z).toBe(true);
  expect(dump.kinds["1"]).toBeGreaterThan(0);
  expect(dump.kinds["4"]).toBeGreaterThan(0);
  expect(dump.kinds["0"]).toBeGreaterThan(0);
  // Nothing else until the file is saved (BACKUP-2).
  await expect(step(page)).toHaveText("Back up");
  await expect(b.getByRole("button", { name: "Install Ferrite" })).toHaveCount(0);
  await shot(page, info, "71-install-backup");

  const [dl] = await Promise.all([page.waitForEvent("download"), b.getByRole("button", { name: "Save the backup…" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^rt950pro-backup-[0-9A-Z]{20}-\d{8}-\d{6}-UV85\.fbin$/); // the marker travels in the name
  // Decision 407: one zip, the SPI flash as spi.bin and a manifest (no icons.bin: the fake radio's area is erased).
  const z = await readZip(readFileSync(await dl.path()));
  const saved = Buffer.from(z.get("spi.bin")!);
  expect(saved.length).toBe(2 << 20);
  expect(sha(saved)).toBe(sha(flash));
  const mf = JSON.parse(new TextDecoder().decode(z.get("manifest.json")!));
  expect(mf).toMatchObject({ format: "ferrite-backup", version: 1, marker: "55563835" + "ff".repeat(12), icons: null });
  expect(mf.spi.sha256).toBe(sha(flash));
  expect(z.has("icons.bin")).toBe(false);
  await b.getByRole("button", { name: "I have saved it" }).click();
  await expect(b.locator('[data-k="saved"]')).toContainText("saved");
  // Decision 457: straight to Install; one line on SSB (none from this radio) and the way to add it later.
  await expect(step(page)).toHaveText("Install");
  await expect(b.locator('[data-k="ssb"]')).toContainText("Firmware › Add SSB");
  await expect(b.getByLabel("Stock firmware file")).toHaveCount(0);
  await expect(b.locator('[data-k="release"]')).toHaveText("Ferrite v9.8.7");
  await b.getByRole("button", { name: "Install Ferrite" }).click();
  await expect(page.getByRole("region", { name: "Installed" })).toContainText("The radio runs Ferrite v", { timeout: 60_000 });
  // Done updating: the cable is Console's usual connection again, not held by Install (Alex, Oct 22).
  await expect(page.getByRole("region", { name: "Installed" })).toContainText("connected to it as usual", { timeout: 20_000 });
  await shot(page, info, "72-install-done");

  const rs = results();
  expect(rs.length).toBe(2);
  expect(rs[0].reader).toBe(true);
  expect(rs[0].sha256).toBe(sha(readerBtf));
  expect(rs[0].errors).toEqual([]);
  expect(rs[1].reader).toBe(false);
  expect(rs[1].errors).toEqual([]);
  expect(rs[1].blocks).toBeLessThan(ferriteBtf.length / 1024 + 9); // no patch bundled (none from the radio)
});

/** An unsigned .ffw for the feed (firmware.spec's: ferrite's tools/ffw.py packs the image and a text part). */
function feedFfw(btf: Buffer): Buffer {
  const ferrite = ferriteDir;
  const d = mkdtempSync(join(tmpdir(), "ferrite-feed-"));
  const body = Buffer.from("\x01\x00\x00\x00\x08\x00\x00\x02hi", "latin1");
  const h = Buffer.alloc(32);
  h.write("FTXT", 0, "latin1");
  h.writeUInt16LE(1, 4);
  h.write("e2e0002", 8, "latin1");
  h.writeUInt32LE(body.length, 24);
  h.writeUInt32LE(crc32(body) >>> 0, 28);
  writeFileSync(join(d, "x.btf"), btf);
  writeFileSync(join(d, "text-en.bin"), Buffer.concat([h, body]));
  writeFileSync(join(d, "parts.json"), JSON.stringify([{ file: "text-en.bin", magic: "FTXT", addr: 0x090000, max: 0x10000 }]));
  const r = spawnSync("python3", [`${ferrite}/tools/ffw.py`, "pack", join(d, "x.ffw"), "--btf", join(d, "x.btf"), "--parts", d, "--kind", "tx", "--build", "e2e0002", "--version", "9.8.7"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffw.py: ${r.stderr}`);
  const b = readFileSync(join(d, "x.ffw"));
  rmSync(d, { recursive: true, force: true });
  return b;
}

/** INST-15 (ferrite#293): the website build carries no Ferrite release, so Install takes ferritefw.dev's feed's, as
 *  Update does: downloaded, its checksum checked, said to be from ferritefw.dev; offline, it says so. */
test("install: the website's release comes from the feed (ferrite#293)", async ({ page }) => {
  const ffw = feedFfw(ferriteBtf);
  await page.route("**/firmware/**", (route: Route) => {
    const name = route.request().url().split("/firmware/")[1].split("?")[0];
    if (name === "manifest.json") return route.fulfill({ json: { reader: { version: "reader", file: "reader-test.btf", sha256: sha(readerBtf) } } });
    return name === "reader-test.btf" ? route.fulfill({ body: readerBtf, contentType: "application/octet-stream" }) : route.fulfill({ status: 404 });
  });
  await page.route("https://ferritefw.dev/releases/latest.json*", (route: Route) =>
    route.fulfill({
      json: {
        format: "ferrite-feed-1",
        ferrite: { version: "v9.8.7", protocol: 1, file: "ferrite-9.8.7.ffw", url: "https://ferritefw.dev/releases/ferrite-9.8.7.ffw", sha256: sha(ffw) },
        console: { version: "0.0.1" },
      },
    }),
  );
  await page.route("https://ferritefw.dev/releases/ferrite-9.8.7.ffw*", (route: Route) => route.fulfill({ body: ffw, contentType: "application/octet-stream" }));
  await open(page);
  await allowUnsigned(page); // the test .ffw is a local build's
  await expect(page.locator('[data-k="release"]')).toContainText("Ferrite v9.8.7");
  await expect(page.locator('[data-k="release"]')).toContainText("from ferritefw.dev");
  await expect(page.getByText("No Ferrite image")).toHaveCount(0);
});

/** A file picked under Advanced while the website's release is still downloading stays the one Install sends: the
 *  release that lands after it doesn't replace it (a radio got ferritefw.dev's 0.9.10 instead of the picked test
 *  image, Dec 7, 2026). */
test("install: a file picked before the website's release lands stays picked", async ({ page }) => {
  const ffw = feedFfw(ferriteBtf);
  await page.route("**/firmware/**", (route: Route) => {
    const name = route.request().url().split("/firmware/")[1].split("?")[0];
    if (name === "manifest.json") return route.fulfill({ json: { reader: { version: "reader", file: "reader-test.btf", sha256: sha(readerBtf) } } });
    return name === "reader-test.btf" ? route.fulfill({ body: readerBtf, contentType: "application/octet-stream" }) : route.fulfill({ status: 404 });
  });
  await page.route("https://ferritefw.dev/releases/latest.json*", (route: Route) =>
    route.fulfill({
      json: {
        format: "ferrite-feed-1",
        ferrite: { version: "v9.8.7", protocol: 1, file: "ferrite-9.8.7.ffw", url: "https://ferritefw.dev/releases/ferrite-9.8.7.ffw", sha256: sha(ffw) },
        console: { version: "0.0.1" },
      },
    }),
  );
  let land!: () => void;
  const landed = new Promise<void>((ok) => (land = ok));
  await page.route("https://ferritefw.dev/releases/ferrite-9.8.7.ffw*", async (route: Route) => {
    await landed; // the download takes a while: the owner picks a file meanwhile
    await route.fulfill({ body: ffw, contentType: "application/octet-stream" });
  });
  await open(page);
  await allowUnsigned(page);
  await page.getByLabel("Ferrite file").setInputFiles({ name: "picked.btf", mimeType: "application/octet-stream", buffer: Buffer.from(ferriteBtf) });
  await expect(page.locator('p[data-k="release"]')).toContainText("picked.btf");
  land();
  await expect.poll(async () => (await page.evaluate(() => (window as any).ferrite.debugLines())).join("\n")).toContain("the release arrived after a picked file: the file stays");
  await expect(page.locator('p[data-k="release"]')).toContainText("picked.btf");
  await expect(page.locator('p[data-k="release"]')).not.toContainText("from ferritefw.dev");
});

test("install: no bundled release and the feed offline: said, a file still works (ferrite#293)", async ({ page }) => {
  // The reader served too: a reader that didn't load (the preview answers its index.html, whose checksum is wrong)
  // put its own error over the feed's in the one release message, a few milliseconds after the feed's, so this saw
  // the feed's only when it polled in between.
  await page.route("**/firmware/**", (route: Route) => {
    const name = route.request().url().split("/firmware/")[1].split("?")[0];
    if (name === "manifest.json") return route.fulfill({ json: { reader: { version: "reader", file: "reader-test.btf", sha256: sha(readerBtf) } } });
    return name === "reader-test.btf" ? route.fulfill({ body: readerBtf, contentType: "application/octet-stream" }) : route.fulfill({ status: 404 });
  });
  await page.route("https://ferritefw.dev/releases/**", (route: Route) => route.abort());
  await open(page);
  await expect(page.getByText("couldn't get the Ferrite release from ferritefw.dev").first()).toBeAttached();
});

test("install: UPD-37 the flavours as cards with their pictures, Standard chosen; picking another chooses it", async ({ page }) => {
  await page.route("**/firmware/**", (route: Route) => {
    const name = route.request().url().split("/firmware/")[1].split("?")[0];
    if (name === "manifest.json")
      return route.fulfill({
        json: {
          ferrite: { version: "v9.8.7", file: "ferrite-test.btf", sha256: sha(ferriteBtf), models: ["rt950", "rm08"] },
          flavours: { xl: { version: "v9.8.7", file: "xl-test.btf", sha256: sha(ferriteBtf), models: ["rt950"] } },
          reader: { version: "reader", file: "reader-test.btf", sha256: sha(readerBtf) },
        },
      });
    const b = ({ "ferrite-test.btf": ferriteBtf, "xl-test.btf": ferriteBtf, "reader-test.btf": readerBtf } as Record<string, Buffer>)[name];
    return b ? route.fulfill({ body: b, contentType: "application/octet-stream" }) : route.fulfill({ status: 404 });
  });
  await page.route("https://ferritefw.dev/releases/**", (route: Route) => route.abort());
  await page.goto(`/?bridge=${encodeURIComponent(process.env.FERRITE_E2E_BRIDGE!)}#/install`);
  await page.getByRole("button", { name: "Look around without a radio" }).click();
  const cards = page.locator('[data-k="flavour-card"]');
  await expect(cards.locator('[data-k="flavour-name"]')).toHaveText(["Standard", "Ferrite XL"]);
  await expect(cards.nth(1).locator('[data-k="flavour-text"]')).toContainText("16 px");
  // each card's three pictures load: the radio with its home screen in that flavour (src/assets/radios/), then its
  // home screen and a settings menu (240x320)
  for (const img of await cards.locator("img").all()) {
    await img.scrollIntoViewIfNeeded();
    const radio = await img.evaluate((i: HTMLImageElement) => i.classList.contains("radio"));
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(radio ? 352 : 240);
  }
  await expect(cards.locator("img.radio")).toHaveCount(2);
  await expect(cards.locator("img.screen")).toHaveCount(4);
  await expect(cards.nth(0).locator("input")).toBeChecked();
  await expect(page.getByRole("button", { name: "Start install (Standard)…" })).toBeVisible();
  await cards.nth(1).click();
  await expect(cards.nth(1).locator("input")).toBeChecked();
  await expect(cards.nth(1)).toContainText("Chosen");
  await expect(page.getByRole("button", { name: "Start install (Ferrite XL)…" })).toBeVisible();
  // one column on a narrow window
  await page.setViewportSize({ width: 400, height: 900 });
  const [a, b] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()];
  expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1);
});

test("install: a refused reader says why on Back up before it is pressed (console#102)", async ({ page }) => {
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath });
  await serveRelease(page);
  await open(page);
  await expect(step(page)).toHaveText("Back up");
  const go = wizard(page).getByRole("button", { name: "Back up the radio" });
  await expect(go).toBeEnabled();
  // Allow unsigned files off: the e2e build's unsigned reader is refused (UPD-27).
  await page.evaluate(async () => {
    const f = (window as any).ferrite;
    await f.firmware.setDevUnsigned(false);
    f.install.recheckFerrite();
  });
  await expect(wizard(page).locator('[data-k="reader-problem"]')).toContainText("Allow unsigned files");
  await expect(go).toBeDisabled();
  await allowUnsigned(page);
  await expect(wizard(page).locator('[data-k="reader-problem"]')).toHaveCount(0);
  await expect(go).toBeEnabled();
});

test("install: Chrome's save dialog saves the backup once and reads it back", async ({ page }) => {
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath, corrupt_every: 97 });
  await serveRelease(page, false, hwtestBtf); // hwtest's reader: plain fdump
  await open(page, true);
  await backUp(page);
  expect(dumpResult().z).toBe(false);
  const b = wizard(page);
  let downloads = 0;
  page.on("download", () => downloads++);
  await b.getByRole("button", { name: "Save the backup…" }).click();
  await expect(b.locator('[data-k="saved"]')).toContainText(/saved: rt950pro-backup-[0-9A-Z]{20}-\d{8}-\d{6}\.fbin/);
  expect(await page.evaluate(() => (window as unknown as { __writes: number }).__writes)).toBe(1);
  expect(downloads).toBe(0);
  await expect(step(page)).toHaveText("Install");
});

test("install: a copy that passes every chunk but not the radio's CRC is read again at 115200, and then kept", async ({ page }) => {
  // An Intel Mac's report (Nov 16, 2026): "SPI flash CRC" on the backup. The first read here differs by one byte.
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath, wrong_first_dump: true });
  await serveRelease(page);
  // BACKUP-9.6 (Nov 25, 2026): both reads at the cable's 115200, High speed or not: no rate switch.
  await page.addInitScript(() => localStorage.setItem("ferrite-console-cable-high-speed", "on"));
  await open(page);
  await backUp(page);
  const d = dumpResult() as { z: boolean; rates: number[] };
  expect(d.z).toBe(true);
  expect(d.rates).toEqual([115200, 115200]);
  await expect(wizard(page).getByText(/read twice/)).toHaveCount(0);
});

test("install: a reader that answers \"?\" to the icons and nothing to fdump: the debug log says what it heard", async ({ page }) => {
  // Two Windows debug logs (Nov 17, 2026): icons "not read" in 0.2 s, then "no answer to fdump"; the log couldn't tell
  // a "?" from silence. Now each failed step logs the radio's last words.
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath, garble_long: true });
  await serveRelease(page);
  await open(page);
  await wizard(page).getByRole("button", { name: "Back up the radio" }).click();
  await expect(wizard(page).getByText(/no answer to fdump/)).toBeVisible({ timeout: 90_000 });
  const log = (await page.evaluate(() => (window as any).ferrite.debugLines())).join("\n");
  expect(log).toMatch(/backup: icons reply ended, \d+ chars: first .*\?  \(help\)/);
  expect(log).toMatch(/backup: fdumpz at 115200: no answer; heard "/);
});

test("install: a pending phone update is refused after the backup; a bad checksum isn't used", async ({ page }) => {
  const flashPath = join(dir(), "flash-pending.bin");
  writeFileSync(flashPath, chip(true));
  setMode({ flash: flashPath, no_fdumpz: true }); // a reader that answers `?` to fdumpz: plain fdump instead
  await serveRelease(page, true);
  await open(page);
  const w = wizard(page);
  await expect(page.getByText("doesn't match its checksum").first()).toBeAttached();
  await backUp(page);
  await expect(w).toContainText("A stock phone or Bluetooth update is waiting");
  expect(dumpResult().z).toBe(false);
  const [dl] = await Promise.all([page.waitForEvent("download"), w.getByRole("button", { name: "Save the backup…" }).click()]);
  await dl.path();
  // Once: the button is gone, only "Download again" downloads again (a second file was finding 2 of Oct 22).
  await expect(w.getByRole("button", { name: "Save the backup…" })).toHaveCount(0);
  await expect(w.getByRole("button", { name: "Download again" })).toBeVisible();
  // Proving the save by picking the file again works too.
  await page.getByLabel("Saved backup").setInputFiles({ name: "saved.bin", mimeType: "application/octet-stream", buffer: chip(true) });
  await expect(w.locator('[data-k="saved"]')).toContainText("saved.bin");
  await expect(w.locator('[data-k="install-block"]')).toContainText("update is waiting");
  await expect(w.getByRole("button", { name: "Install Ferrite" })).toBeDisabled();
  expect(results().length).toBe(1); // the reader only
});

/** Ferrite's layout 3 header on `flash` (ferrite-store's: "FRRT", version, its CRC): a chip Ferrite has set up. */
function withFerriteHeader(flash: Buffer): Buffer {
  const out = Buffer.from(flash);
  const h = Buffer.alloc(20, 0xff);
  h.writeUInt32LE(0x54525246, 0);
  h.writeUInt16LE(3, 4);
  h.writeUInt32LE(crc32(h.subarray(0, 16)) >>> 0, 16);
  h.copy(out, 0);
  return out;
}

/** BACKUP-1.6: a radio that answers as Ferrite at connect goes to Update: nothing backed up, nothing written. */
test("install: a radio that answers as Ferrite goes to Update, nothing written", async ({ page }) => {
  const flashPath = join(dir(), "flash-ferrite.bin");
  writeFileSync(flashPath, withFerriteHeader(chip()));
  setMode({ flash: flashPath, no_hello: false });
  await serveRelease(page);
  await open(page);
  const w = wizard(page);
  const note = w.locator('[data-k="ferrite-answered"]');
  await expect(note).toContainText("This radio runs Ferrite");
  await expect(w.getByRole("button", { name: "Back up the radio" })).toHaveCount(0);
  await note.getByRole("button", { name: "Go to Update" }).click();
  await expect(w).toHaveCount(0);
  await expect(page).toHaveURL(/#\/firmware$/);
  expect(existsSync(join(dir(), "mode.results.json"))).toBe(false); // nothing flashed
  const log = (await page.evaluate(() => (window as any).ferrite.debugLines())).join("\n");
  expect(log).toContain("answered: Update");
});

/** console#158: a Radioddity Trivox on its own firmware (V1.00) ACKs the programming hello (PROGRAMBT9000U) and then
 *  ignores UPDATE, so it never restarts into its bootloader (the bridge's "stock_ack"). The backup must not hang: within
 *  its wait it asks for the bootloader by hand (the two lower side keys), then stops with the same advice. */
test("install: a radio that ACKs the programming hello but ignores UPDATE is asked to start its bootloader by hand", async ({ page }) => {
  test.setTimeout(150_000);
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath, no_hello: true, stock_ack: true });
  const seen = join(dir(), "mode.stock.json");
  await serveRelease(page);
  await open(page);
  const w = wizard(page);
  await w.getByRole("button", { name: "Back up the radio" }).click();
  await expect(w.locator("p.msg")).toContainText("Turn the radio off, then hold the two lower side keys and turn it on.", { timeout: 15_000 });
  // Console sent the hello, had its ACK, and asked for UPDATE (the radio just doesn't act on it).
  const got = JSON.parse(readFileSync(seen, "utf8"));
  expect(got.PROGRAMBT9000U).toBeGreaterThanOrEqual(1);
  expect(got.UPDATE).toBeGreaterThanOrEqual(1);
  // The wait (install.svelte.ts BOOT_WAIT_MS, 60 s) ends with the same advice, not a hang.
  await expect(w.getByRole("alert")).toContainText("hold the two lower side keys, turn it on, then start this step again", { timeout: 80_000 });
  expect(existsSync(join(dir(), "mode.results.json"))).toBe(false); // nothing flashed
});

/** BACKUP-1.6 (Alex, Dec 6): a radio started in update mode answers no HELLO whatever it runs: Install asks a Ferrite
 *  radio to be started normally first, and goes on only when told. */
test("install: a radio already in update mode is asked to start normally if it runs Ferrite", async ({ page }) => {
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath, update_mode: true });
  await serveRelease(page);
  await open(page);
  const w = wizard(page);
  const note = w.locator('[data-k="update-mode"]');
  await expect(note).toContainText("Your radio is in update mode. If it runs Ferrite, turn it off and on normally");
  await expect(w.getByRole("button", { name: "Back up the radio" })).toHaveCount(0);
  expect(existsSync(join(dir(), "mode.results.json"))).toBe(false); // nothing written: one probe only
  await note.getByRole("button", { name: "Go on" }).click();
  await expect(w.getByRole("button", { name: "Back up the radio" })).toBeVisible();
  const log = (await page.evaluate(() => (window as any).ferrite.debugLines())).join("\n");
  expect(log).toContain("the radio is in update mode already");
  expect(log).toContain("update mode: the owner goes on");
});

/** BACKUP-1.6 (ferrite#446): Ferrite's storage on a radio that didn't answer as Ferrite is old data nothing can vouch
 *  for (stock or another firmware may have written over it). Not a failure: the backup is saved as usual; Install
 *  then needs the erase ticked, erases Ferrite's ranges with the restorer (never calibration or the update area) and
 *  sends Ferrite in the bootloader's window after it, so Ferrite starts fresh. */
test("install: old Ferrite data on a radio not running Ferrite is erased, once ticked, before Ferrite goes on", async ({ page }) => {
  const flash = withFerriteHeader(chip());
  const flashPath = join(dir(), "flash-after-stock.bin");
  writeFileSync(flashPath, flash);
  setMode({ flash: flashPath });
  await serveRelease(page);
  await open(page);
  const w = wizard(page);
  await backUp(page);
  await expect(w.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expect(w.getByRole("alert").filter({ hasText: "radio running Ferrite" })).toHaveCount(0); // not an error
  await Promise.all([page.waitForEvent("download"), w.getByRole("button", { name: "Save the backup…" }).click()]);
  await w.getByRole("button", { name: "I have saved it" }).click();
  await expect(step(page)).toHaveText("Install");
  const left = w.locator('[data-k="leftover"]');
  await expect(left).toContainText("Old Ferrite data is on this radio's chip and will be erased");
  await expect(left).toContainText("If this radio runs Ferrite and works, stop here");
  // console#177: a header alone holds nothing to recover: said plainly, and the install goes on
  await expect(left.locator('[data-k="recovered-none"]')).toContainText("holds no channels, zones, settings or contacts Console can read. Ferrite installs as usual.");
  await expect(left.getByRole("button", { name: "Save as codeplug…" })).toHaveCount(0);
  const go = w.getByRole("button", { name: "Erase old data and install" });
  await expect(go).toBeDisabled(); // never the default
  await expect(w.locator('[data-k="install-block"]')).toContainText("Tick the box");
  await w.locator('[data-k="erase-ok"]').check();
  await go.click();
  await expect(page.getByRole("region", { name: "Installed" })).toContainText("The radio runs Ferrite v", { timeout: 90_000 });
  const rs = results();
  expect(rs.map((r: { reader: boolean; restorer: boolean }) => (r.reader ? "reader" : r.restorer ? "restorer" : "ferrite"))).toEqual(["reader", "restorer", "ferrite"]);
  for (const r of rs) expect(r.errors).toEqual([]);
  const rr = restoreResult();
  expect(rr.errors).toEqual([]);
  expect(rr.equal).toBe(true); // Ferrite's ranges erased, everything else as it was
  expect(rr.cal_untouched).toBe(true);
  const log = (await page.evaluate(() => (window as any).ferrite.debugLines())).join("\n");
  expect(log).toContain("install: clean start: Ferrite sent");
});

/** console#177: the old Ferrite data the clean install clears is read from the backup first (Ferrite's own record
 *  code, CRCs checked; a layout 2 chip through migration): one line of what was found, Save as codeplug (Console's
 *  usual .ferrite), and after the install the same offer with Put it back on the radio. */
test("install: old Ferrite data in the backup is recovered, saved as a codeplug and offered back after the install", async ({ page }) => {
  const flash = chip();
  readFileSync(new URL("./fixtures/layout2-chip.bin", import.meta.url)).copy(flash, 0x02c000); // layout 2's data, its header first
  const flashPath = join(dir(), "flash-recover.bin");
  writeFileSync(flashPath, flash);
  setMode({ flash: flashPath });
  await serveRelease(page);
  await open(page);
  const w = wizard(page);
  await backUp(page);
  await Promise.all([page.waitForEvent("download"), w.getByRole("button", { name: "Save the backup…" }).click()]);
  await w.getByRole("button", { name: "I have saved it" }).click();
  const rec = w.locator('[data-k="leftover"] [data-k="recovered"]');
  await expect(rec.locator('[data-k="recovered-found"]')).toHaveText(
    "Found in the backup: 1000 channels, 7 zones, the settings and 3 contacts. Console can put it back after the install.",
  );
  await expect(rec.locator('[data-k="recovered-notes"]')).toContainText("Zone 5 had no name (deleted on the radio): it's named Zone 5 now.");
  const [dl] = await Promise.all([page.waitForEvent("download"), rec.getByRole("button", { name: "Save as codeplug…" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^radio-recovered-\d{8}-\d{4}\.ferrite$/);
  const files = await readZip(new Uint8Array(readFileSync(await dl.path())));
  const m = JSON.parse(new TextDecoder().decode(files.get("manifest.json")!));
  expect(m.parts).toEqual(["channels", "settings", "contacts"]);
  const ch = JSON.parse(new TextDecoder().decode(files.get("channels.json")!));
  expect([ch.channels.length, ch.zones.length]).toEqual([1000, 7]);
  const ct = JSON.parse(new TextDecoder().decode(files.get("contacts.json")!));
  expect(ct.contacts.map((c: { call: string }) => c.call)).toEqual(["VA7XYZ-9", "VE7AAA", "VE7ABC"]);
  const st = JSON.parse(new TextDecoder().decode(files.get("settings.json")!));
  expect(st.format).toBe("ferrite-console-settings");
  await expect(rec.locator('[data-k="recovered-note"]')).toContainText("channels (1000) and zones (7), settings, contacts (3)");
  await w.locator('[data-k="erase-ok"]').check();
  await w.getByRole("button", { name: "Erase old data and install" }).click();
  await expect(page.getByRole("region", { name: "Installed" })).toContainText("The radio runs Ferrite v", { timeout: 90_000 });
  const done = w.locator('[data-k="recovered"]');
  await expect(done.locator('[data-k="recovered-found"]')).toHaveText("Found in the backup: 1000 channels, 7 zones, the settings and 3 contacts.");
  await expect(done.getByRole("button", { name: "Save as codeplug…" })).toBeVisible();
  const back = done.getByRole("button", { name: "Put it back on the radio" });
  await expect(back).toBeVisible();
  // Connected as usual after the install: Channels opens with the usual write (a fresh read, the changes, confirm)
  await expect(back).toBeEnabled({ timeout: 30_000 });
  await back.click();
  await expect(w).toHaveCount(0);
  await expect(page).toHaveURL(/#\/channels$/);
  await expect(page.getByRole("dialog")).toContainText("Backup kept in Console until it closes", { timeout: 30_000 });
  // The old data has no range presets part and Console never read the radio's: the write leaves the radio's
  // range presets alone (it planned deleting every one, and the worker's later presets tests found none).
  expect(await page.evaluate(() => (window as any).ferrite.channels.write?.presets ?? null)).toBeNull();
  await expect(page.getByRole("dialog")).not.toContainText(/preset/i);
  // The simulator holds channels of its own (a radio just installed has none), and this table wasn't read from it: the
  // dialog says what goes, and asks (console#254).
  await expect(page.getByRole("dialog").locator('[data-k="undo"]')).toContainText("This table wasn't read from this radio.");
  await page.getByRole("checkbox", { name: "Write anyway" }).check();
  await page.getByRole("dialog").getByRole("button", { name: /^Write \d+ changes?$/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Read back: the radio holds the table.", { timeout: 60_000 });
  const log = (await page.evaluate(() => (window as any).ferrite.debugLines())).join("\n");
  expect(log).toContain("backup: old Ferrite data: layout 2, 1000 channels, 7 zones, settings yes, 3 contacts");
  // The worker's simulator as it was (LINK-21.2's Put the radio back): later tests on this worker read its own
  // table, not the recovered one (reorder.spec found its free numbers taken).
  await page.getByRole("dialog").getByRole("button", { name: "Put the radio back" }).click();
  await expect(page.getByRole("dialog")).toContainText("Backup kept in Console until it closes", { timeout: 30_000 });
  await expect(page.getByRole("dialog")).not.toContainText(/preset/i);
  await page.getByRole("dialog").getByRole("button", { name: /^Write \d+ changes?$/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Read back: the radio holds the table.", { timeout: 60_000 });
});

/** BACKUP-2.3 (Alex, Dec 6): Start fresh on a radio that answers as Ferrite: behind a barrier (a codeplug offered
 *  first, a tick, "Erase everything and reinstall", never the default), then the clean install: backup and save as
 *  ever, Ferrite's data ranges erased by the restorer, Ferrite sent, the radio set up as new. */
test("install: Start fresh on a Ferrite radio waits for its tick, then erases Ferrite's data and reinstalls", async ({ page }) => {
  const flashPath = join(dir(), "flash-fresh.bin");
  writeFileSync(flashPath, withFerriteHeader(chip()));
  setMode({ flash: flashPath, no_hello: false });
  await serveRelease(page);
  await open(page);
  const w = wizard(page);
  const fresh = w.locator('[data-k="start-fresh"]');
  await fresh.locator("summary").click();
  await expect(fresh).toContainText("This erases every channel, zone, setting, contact and message on the radio");
  await expect(fresh.getByRole("button", { name: "Save a codeplug first" })).toBeVisible();
  const go = fresh.getByRole("button", { name: "Erase everything and reinstall" });
  await expect(go).toBeDisabled(); // the barrier
  expect(existsSync(join(dir(), "mode.results.json"))).toBe(false);
  await w.locator('[data-k="fresh-ok"]').check();
  await go.click();
  await backUp(page);
  await Promise.all([page.waitForEvent("download"), w.getByRole("button", { name: "Save the backup…" }).click()]);
  await w.getByRole("button", { name: "I have saved it" }).click();
  const left = w.locator('[data-k="leftover"]');
  await expect(left).toContainText("Start fresh: everything on the radio will be erased");
  await w.getByRole("button", { name: "Erase old data and install" }).click();
  await expect(page.getByRole("region", { name: "Installed" })).toContainText("The radio runs Ferrite v", { timeout: 90_000 });
  const rs = results();
  expect(rs.map((r: { reader: boolean; restorer: boolean }) => (r.reader ? "reader" : r.restorer ? "restorer" : "ferrite"))).toEqual(["reader", "restorer", "ferrite"]);
  const rr = restoreResult();
  expect(rr.errors).toEqual([]);
  expect(rr.cal_untouched).toBe(true);
  const log = (await page.evaluate(() => (window as any).ferrite.debugLines())).join("\n");
  expect(log).toContain("start fresh on Ferrite");
  expect(log).toContain("install: clean start: Ferrite sent");
});

test("back to stock: the backup into Ferrite's ranges, never calibration or the update area, then the stock file (a renamed backup needs the radio's ID typed)", async ({ page }, info) => {
  const flash = chip(false, 4); // 4 MB: the update area is there to be left alone
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, flash);
  setMode({ flash: flashPath });
  await serveRelease(page);
  await open(page, false, "restore");
  const back = card(page, "Back to stock");
  await expect(back.locator('[data-k="restore-block"]')).toHaveText("Drop in your backup.");
  await page.getByLabel("Backup file").setInputFiles({ name: "backup-BJ90.bin", mimeType: "application/octet-stream", buffer: flash });
  await page.getByLabel("Stock firmware for Back to stock").setInputFiles({ name: "stock.BTF", mimeType: "application/octet-stream", buffer: stockBtf });
  await expect(back.locator('[data-k="restore-block"]')).toHaveCount(0);
  await expect(back.locator('[data-k="restore-id"]')).toContainText("doesn't know which radio");
  await expect(back.locator('[data-k="restore-stock-version"]')).toContainText("doesn't say which stock version");
  await expect(back.locator('[data-k="restore-marker"]')).toContainText("BJ90 goes back"); // BACKUP-12: from the name
  // Decision 263: Console doesn't know this file's radio: refused before anything stops, until the ID is typed.
  await back.getByRole("button", { name: "Back to stock" }).click();
  await expect(back.getByRole("alert")).toContainText("can't tell which radio", { timeout: 20_000 });
  await expect(back.getByRole("alert")).toContainText("Nothing was written");
  expect(existsSync(join(dir(), "mode.restore.json"))).toBe(false); // START never went
  const confirm = back.getByRole("group", { name: "Confirm the radio" });
  await expect(confirm).toContainText(HERE);
  await confirm.getByLabel("This radio's ID").fill(HERE.toLowerCase().replaceAll(" ", ""));
  await shot(page, info, "73-restore-ready");
  await back.getByRole("button", { name: "Back to stock" }).click();
  await expect(page.getByRole("region", { name: "Back on stock" })).toBeVisible({ timeout: 120_000 });
  await shot(page, info, "74-restore-done");

  const r = restoreResult();
  expect(r.errors).toEqual([]);
  expect(r.equal).toBe(true);
  expect(r.cal_untouched).toBe(true);
  expect(r.update_untouched).toBe(true);
  expect(r.erased).toBe((0x76000 - 0x2c000 + 0x20000) / 4096);
  // BACKUP-12.2: the stock image padded with 0xFF through 0x080F07FF (image 0xED800), the saved marker at 0xED000.
  const padded = Buffer.alloc(0xed800, 0xff);
  readFileSync(new URL("../../core/tests/fixtures/ssb-synthetic.bin", import.meta.url)).copy(padded);
  padded.write("BJ90", 0xed000, "latin1");
  const rs = results();
  expect(rs[rs.length - 1].sha256).toBe(sha(pack(padded)));
  expect(rs[rs.length - 1].blocks).toBe(951);
});

/** Stock's menu tiles as a radio that never had Ferrite holds them (BACKUP-12.3): 24 of 58 x 58, a flat background. */
function tiles(): Buffer {
  const b = Buffer.alloc(161_472);
  for (let t = 0, o = 0; t < 24; t++)
    for (let y = 0; y < 58; y++)
      for (let x = 0; x < 58; x++, o += 2) b.writeUInt16LE(x >= 16 && x < 42 && y >= 16 && y < 42 ? 0xf800 ^ t : 0x0841, o);
  return b;
}

test("menu icons: the backup reads stock's tiles and keeps them for back to stock", async ({ page }) => {
  // BACKUP-12.3 (ferrite decision 406): stock draws its main menu's tiles from MCU 0x08080000, which every Ferrite
  // image writes over; a stock .BTF doesn't bring them back (black, Nov 16, 2026).
  const flash = chip(false, 4);
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, flash);
  const icons = tiles();
  const iconsPath = join(dir(), "icons.bin");
  writeFileSync(iconsPath, icons);
  setMode({ flash: flashPath, icons: iconsPath });
  await serveRelease(page);
  await open(page);
  await backUp(page);
  await expect(wizard(page).locator('[data-k="icons"]')).toContainText("stock's, kept with this backup");
  // Decision 407: the saved .fbin carries them.
  const [dl] = await Promise.all([page.waitForEvent("download"), wizard(page).getByRole("button", { name: "Save the backup…" }).click()]);
  const z = await readZip(readFileSync(await dl.path()));
  expect(sha(Buffer.from(z.get("icons.bin")!))).toBe(sha(icons));
  expect(JSON.parse(new TextDecoder().decode(z.get("manifest.json")!)).icons.sha256).toBe(sha(icons));

});

test("SSB from the radio: a run of patch records that isn't the known patch isn't taken; Install goes on without SSB, no file asked for", async ({ page }) => {
  // INST-10.1 (console#41): the backup reads stock's image window (mdump 0x08024000 98304) for the patch. The fake's
  // window holds synthetic records (never the real patch), so its hash isn't the known one: not taken, and said.
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  const win = Buffer.alloc(98_304);
  let s = 41;
  for (let i = 0; i < win.length; i++) win[i] = (s = (s * 1103515245 + 12345) >>> 0) >>> 24;
  for (let r = 0; r < 1200; r++) win[0x7ac4 + 8 * r] = r % 64 ? 0x16 : 0x15;
  win[0x7ac4 - 8] = 0;
  win[0x7ac4 + 8 * 1200] = 0;
  const winPath = join(dir(), "ssb-window.bin");
  writeFileSync(winPath, win);
  setMode({ flash: flashPath, ssb_window: winPath });
  await serveRelease(page);
  await open(page);
  await backUp(page);
  const b = wizard(page);
  const [dl] = await Promise.all([page.waitForEvent("download"), b.getByRole("button", { name: "Save the backup…" }).click()]);
  const z = await readZip(readFileSync(await dl.path()));
  expect(JSON.parse(new TextDecoder().decode(z.get("manifest.json")!)).ssb).toBeNull(); // only a known patch is noted
  await b.getByRole("button", { name: "I have saved it" }).click();
  await expect(step(page)).toHaveText("Install");
  await expect(b.locator('[data-k="ssb"]')).toContainText("No SSB patch found on the radio");
  await expect(b.locator('[data-k="ssb"]')).toContainText("Firmware › Add SSB");
  await expect(b.getByLabel("Stock firmware file")).toHaveCount(0); // decision 457: no file asked for
});

test("menu icons: the marker's `dump: end` in a later read doesn't end the icon read", async ({ page }) => {
  // Two Windows logs and a Linux one (Nov 17, 2026): icons "not read" in 0.2 s, then "no answer to fdump". The marker's
  // reply came in two reads; its late `dump: end` finished the icon read at once, while the radio was still sending
  // the icons (35 s) and couldn't hear fdumpz.
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip(false, 4));
  const icons = tiles();
  const iconsPath = join(dir(), "icons.bin");
  writeFileSync(iconsPath, icons);
  setMode({ flash: flashPath, icons: iconsPath, split_marker: true });
  await serveRelease(page);
  await open(page);
  await backUp(page);
  await expect(wizard(page).locator('[data-k="icons"]')).toContainText("stock's, kept with this backup");
});

test("menu icons: back to stock puts an icons file's tiles back at 0x08080000", async ({ page }) => {
  const flash = chip(false, 4);
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, flash);
  setMode({ flash: flashPath });
  await serveRelease(page);
  await open(page, false, "restore");
  const back = card(page, "Back to stock");
  const icons = tiles();
  await page.getByLabel("Backup file").setInputFiles({ name: "backup-BJ90.bin", mimeType: "application/octet-stream", buffer: flash });
  await page.getByLabel("Stock firmware for Back to stock").setInputFiles({ name: "stock.BTF", mimeType: "application/octet-stream", buffer: stockBtf });
  await page.getByLabel("Menu icons file").setInputFiles({ name: "rt950pro-menu-icons-X.bin", mimeType: "application/octet-stream", buffer: icons });
  await expect(back.locator('[data-k="restore-icons"]')).toHaveText("From the icons file: they go back too.");
  await back.getByRole("button", { name: "Back to stock" }).click();
  const confirm = back.getByRole("group", { name: "Confirm the radio" });
  await expect(confirm).toBeVisible({ timeout: 20_000 });
  await confirm.getByLabel("This radio's ID").fill(HERE);
  await back.getByRole("button", { name: "Back to stock" }).click();
  await expect(page.getByRole("region", { name: "Back on stock" })).toBeVisible({ timeout: 120_000 });
  // The stock image padded through 0x080F07FF: the marker, and the tiles at image offset 0x7D000.
  const padded = Buffer.alloc(0xed800, 0xff);
  readFileSync(new URL("../../core/tests/fixtures/ssb-synthetic.bin", import.meta.url)).copy(padded);
  icons.copy(padded, 0x7d000);
  padded.write("BJ90", 0xed000, "latin1");
  const rs = results();
  expect(rs[rs.length - 1].sha256).toBe(sha(pack(padded)));
});

test("back to stock from one .fbin: the backup, the radio's ID and the menu icons from the file", async ({ page }) => {
  // Decision 407: no ID to type (the manifest's), the tiles back at 0x7D000, the marker from the manifest.
  const flash = chip(false, 4);
  const icons = tiles();
  const manifest = {
    format: "ferrite-backup",
    version: 1,
    radio_id: HERE,
    saved: "2026-11-16T20:00:00Z",
    console: "0.9.3",
    chip: "Zbit 5E4016, 4096 KB",
    spi: { file: "spi.bin", bytes: flash.length, sha256: sha(flash), crc32: "0" },
    marker: "55563835" + "ff".repeat(12),
    icons: { file: "icons.bin", bytes: icons.length, sha256: sha(icons) },
    ssb: { addr: "0x0802E64C", bytes: 15832, sha256: "0" }, // BACKUP-17: where stock V0.30 keeps it
  };
  const file = Buffer.from(
    await (
      await createZip([
        { name: "manifest.json", data: new TextEncoder().encode(JSON.stringify(manifest)) },
        { name: "spi.bin", data: flash },
        { name: "icons.bin", data: icons },
      ])
    ).arrayBuffer(),
  );
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, flash);
  setMode({ flash: flashPath });
  await serveRelease(page);
  await open(page, false, "restore");
  const back = card(page, "Back to stock");
  await expect(back.locator('[data-k="restore-stock-version"]')).toHaveCount(0);
  await page.getByLabel("Backup file").setInputFiles({ name: "rt950pro-backup-X-20261116.fbin", mimeType: "application/zip", buffer: file });
  // BACKUP-17: the stock version the backup is from, named before the stock file is picked, and another one flagged
  await expect(back.locator('[data-k="restore-stock-version"]')).toContainText("on stock V0.30");
  await expect(back).toContainText("Choose V0.30, from the radio maker's website");
  await page.getByLabel("Stock firmware for Back to stock").setInputFiles({ name: "stock.BTF", mimeType: "application/octet-stream", buffer: stockBtf });
  await expect(back.locator('[data-k="restore-icons"]')).toHaveText("Kept with this backup: they go back too.");
  await expect(back.locator('[data-k="restore-marker"]')).toContainText("UV85 goes back");
  await back.getByRole("button", { name: "Back to stock" }).click();
  await expect(page.getByRole("region", { name: "Back on stock" })).toBeVisible({ timeout: 120_000 });
  const padded = Buffer.alloc(0xed800, 0xff);
  readFileSync(new URL("../../core/tests/fixtures/ssb-synthetic.bin", import.meta.url)).copy(padded);
  icons.copy(padded, 0x7d000);
  padded.write("UV85", 0xed000, "latin1");
  const rs = results();
  expect(rs[rs.length - 1].sha256).toBe(sha(pack(padded)));
  // A damaged one is refused before anything: its spi.bin isn't the manifest's.
  const bad = Buffer.from(await (await createZip([{ name: "manifest.json", data: new TextEncoder().encode(JSON.stringify(manifest)) }, { name: "spi.bin", data: chip(false, 2) }])).arrayBuffer());
  await page.getByLabel("Backup file").setInputFiles({ name: "bad.fbin", mimeType: "application/zip", buffer: bad });
  await expect(back.locator('[data-k="restore-block"]')).toContainText("doesn't match its manifest");
});

test("menu icons: a file of them is taken for back to stock; a file that isn't them is refused", async ({ page }) => {
  setMode({ flash: join(dir(), "none.bin") });
  await serveRelease(page);
  await open(page, false, "restore");
  const back = card(page, "Back to stock");
  await expect(back.locator('[data-k="restore-icons"]')).toContainText("the tiles stay blank on stock");
  await expect(back.locator('[data-k="restore-icons-v030"]')).toContainText("RT_950Pro_ICON_V0.30_261117.BTF"); // Radtel's file carries them
  await page.getByLabel("Menu icons file").setInputFiles({ name: "code.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(161_472, 0x5a).map((x, i) => (x + i * 7) & 0xff) });
  await expect(back).toContainText("code.bin isn't stock's menu icons");
  await page.getByLabel("Menu icons file").setInputFiles({ name: "rt950pro-menu-icons-X.bin", mimeType: "application/octet-stream", buffer: tiles() });
  await expect(back.locator('[data-k="restore-icons"]')).toHaveText("From the icons file: they go back too.");
});

test("back to stock: another radio's backup is refused though its calibration is the same", async ({ page }) => {
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath });
  await serveRelease(page);
  await open(page, false, "restore");
  // Byte-identical calibration (as on Alex's two radios, Oct 22): only the ID tells them apart (decision 263).
  await page.getByLabel("Backup file").setInputFiles({ name: named("248H2 49248 H24CS K6CSG"), mimeType: "application/octet-stream", buffer: chip() });
  await expect(card(page, "Back to stock").locator('[data-k="restore-id"]')).toContainText("248H2 49248 H24CS K6CSG");
  await page.getByLabel("Stock firmware for Back to stock").setInputFiles({ name: "stock.BTF", mimeType: "application/octet-stream", buffer: stockBtf });
  await card(page, "Back to stock").getByRole("button", { name: "Back to stock" }).click();
  await expect(card(page, "Back to stock").getByRole("alert")).toContainText("from another radio (ID 248H2", { timeout: 20_000 });
  await expect(card(page, "Back to stock").getByRole("alert")).toContainText("Nothing was written");
  await expect(card(page, "Back to stock").getByRole("group", { name: "Confirm the radio" })).toHaveCount(0);
  expect(existsSync(join(dir(), "mode.restore.json"))).toBe(false); // START never went
});

test("back to stock: a damaged backup (calibration differs) is refused before anything is written", async ({ page }) => {
  const flashPath = join(dir(), "flash.bin");
  writeFileSync(flashPath, chip());
  setMode({ flash: flashPath });
  await serveRelease(page);
  await open(page, false, "restore");
  const other = chip();
  other.fill(0x11, 0xf000, 0x10000);
  await page.getByLabel("Backup file").setInputFiles({ name: named(HERE), mimeType: "application/octet-stream", buffer: other });
  await page.getByLabel("Stock firmware for Back to stock").setInputFiles({ name: "stock.BTF", mimeType: "application/octet-stream", buffer: stockBtf });
  await card(page, "Back to stock").getByRole("button", { name: "Back to stock" }).click();
  await expect(card(page, "Back to stock").getByRole("alert")).toContainText("calibration sector doesn't match", { timeout: 20_000 });
  await expect(card(page, "Back to stock").getByRole("alert")).toContainText("Nothing was written");
  const r = restoreResult();
  expect(r.erased + r.programmed).toBe(0);
});
