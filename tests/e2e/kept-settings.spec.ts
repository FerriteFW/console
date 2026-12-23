// Radio Settings' and APRS settings' unwritten edits (console#255): a page closed or reloaded with them asks first,
// and they're offered again on the next visit; a file opened before any read is unwritten too (the badge, and Read
// asks); the sidebar counts APRS settings and opened contacts.
import { type Dialog, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { closeWelcome, connect, disconnect, expect, onRadio, openConsole, shot, state, test } from "./helpers";

test.skip(onRadio(), "writes a setting: simulator only");
test.afterEach(async ({ page }) => {
  page.on("dialog", (d) => void d.accept().catch(() => {}));
  await disconnect(page);
});

const long = { timeout: 30_000 };
const BEEP = "0 7 5 1 Key beep";
const nav = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name });
const has = (page: Page, store: "settings" | "aprsSettings") => expect.poll(() => state(page, new Function("f", `return !!f.${store}.view && !f.${store}.busy`) as any), long).toBe(true);

/** What is kept for `key`, once Console has put it there. */
const kept = (page: Page, key: string) =>
  page.evaluate(
    (k) =>
      new Promise<any>((ok) => {
        const r = indexedDB.open("ferrite-console-settings", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("kv");
        r.onsuccess = () => {
          const g = r.result.transaction("kv").objectStore("kv").get(k);
          g.onsuccess = () => {
            const v = g.result;
            r.result.close();
            ok(v ? { ...v, base: [...v.base], record: [...v.record] } : null);
          };
        };
        r.onerror = () => ok(null);
      }),
    key,
  );

/** The page reloaded, saying yes to leaving: what it asked. */
async function reload(page: Page): Promise<string[]> {
  const asked: string[] = [];
  const yes = (d: Dialog) => {
    asked.push(d.type());
    void d.accept();
  };
  page.on("dialog", yes);
  await page.reload();
  await closeWelcome(page);
  page.off("dialog", yes);
  return asked;
}

test("a Radio Settings edit: closing asks, the next visit offers it, and Write puts it on the radio", async ({ page }, info) => {
  await openConsole(page, "settings");
  await connect(page);
  await has(page, "settings");
  const beep = page.getByLabel(BEEP, { exact: true });
  const was = await beep.inputValue();
  const now = (await beep.locator("option").allTextContents()).find((o) => o !== was)!;
  await beep.selectOption(now);
  await expect(nav(page, /^Radio Settings/)).toContainText("1 unwritten");
  await page.waitForTimeout(600);
  await disconnect(page);
  expect.soft(await reload(page)).toEqual(["beforeunload"]);

  const line = page.locator('[data-k="restored"]');
  await expect(line).toContainText("Restored 1 unwritten change from your last visit.");
  await expect(beep).toHaveValue(now);
  await expect(nav(page, /^Radio Settings/)).toContainText("1 unwritten");
  await shot(page, info, "kept-01-settings-restored");

  // Connecting doesn't read over them, and Write puts them on the radio.
  await connect(page);
  await page.waitForTimeout(500);
  await expect(beep).toHaveValue(now);
  const write = async (l: import("@playwright/test").Locator) => {
    await l.click();
    await page.getByRole("dialog").getByRole("button", { name: "Write 1 change" }).click(long);
    await expect(page.getByRole("dialog")).toContainText("Read back: the radio holds these settings.", long);
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  };
  await write(line.getByRole("button", { name: "Write" }));
  await expect(line).toHaveCount(0);
  await expect(beep).toHaveValue(now);
  await expect.poll(() => kept(page, "settings"), long).toBeNull();
  // Back as it was.
  await beep.selectOption(was);
  await write(page.getByRole("button", { name: "Write to radio…" }));
  await disconnect(page);
  expect(await reload(page)).toEqual([]);
  await expect(line).toHaveCount(0);
});

test("an APRS settings edit: counted in the sidebar, asked about, offered again, and Discard lets it go", async ({ page }, info) => {
  await openConsole(page, "aprs-settings");
  await connect(page);
  await has(page, "aprsSettings");
  const tele = page.getByLabel("0 5 6 4 Telemetry", { exact: true });
  const was = await tele.inputValue();
  const now = was === "On" ? "Off" : "On";
  await tele.selectOption(now);
  await expect.soft(nav(page, /^APRS/)).toContainText("1 unwritten");
  await page.waitForTimeout(600);
  await disconnect(page);
  expect.soft(await reload(page)).toEqual(["beforeunload"]);
  const line = page.locator('[data-k="restored"]');
  await expect(line).toContainText("Restored 1 unwritten change");
  await expect(tele).toHaveValue(now);
  await shot(page, info, "kept-02-aprs-restored");
  await line.getByRole("button", { name: "Discard" }).click();
  await expect(line).toHaveCount(0);
  await expect(tele).toHaveValue(was);
  await page.waitForTimeout(600);
  expect(await reload(page)).toEqual([]);
  await expect(line).toHaveCount(0);
});

test("a settings file opened with no radio is unwritten: the badge, and Read asks before it goes", async ({ page }, info) => {
  await openConsole(page, "settings");
  await connect(page);
  await has(page, "settings");
  const dl = page.waitForEvent("download", long);
  await page.getByRole("button", { name: "Back up settings" }).click();
  const d = await dl;
  const file = { name: d.suggestedFilename(), mimeType: "application/zip", buffer: readFileSync(await d.path()) };
  await disconnect(page);
  await page.reload();
  await closeWelcome(page);
  await page.locator('input[type=file][accept^=".json"]').setInputFiles(file);
  await expect(page.getByText(`Loaded ${file.name}`).first()).toBeVisible();
  await expect.soft(nav(page, /^Radio Settings/)).toContainText("1 unwritten");
  await shot(page, info, "kept-03-file-unwritten");
  await connect(page);
  const read = page.getByRole("button", { name: "Read from radio" });
  await expect(read).toBeEnabled(long);
  const asked: string[] = [];
  const no = (x: Dialog) => {
    asked.push(x.message());
    void x.dismiss();
  };
  page.on("dialog", no);
  await read.click();
  await page.waitForTimeout(300);
  page.off("dialog", no);
  expect(asked).toEqual(["Read from the radio and drop the unwritten edits?"]);
  expect(await state(page, (f) => (f as any).settings.source)).toContain(`Loaded ${file.name}`);
  // Undo edits lets the file go, and the page reads the radio.
  await page.getByRole("button", { name: "Undo edits" }).click();
  await expect.poll(() => state(page, (f) => (f as any).settings.baseFromRadio && (f as any).settings.pending), long).toBe(0);
});

test("contacts opened from a file count in the sidebar, and closing asks", async ({ page }) => {
  await openConsole(page, "aprs-contacts");
  await page.evaluate(() => (window as any).ferrite.contacts.offer([{ call: "VE9TST", name: "Bench" }], "x.ferrite"));
  await expect(nav(page, /^APRS/)).toContainText("1 unwritten");
  await page.locator("h1, h2, body").first().click(); // a page only asks once it has been used
  expect(await reload(page)).toEqual(["beforeunload"]);
});
