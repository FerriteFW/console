// The keyboard in Console's dialogs (console#262), and closing Console while a radio's flash is written (console#256).
// Never writes to a radio.
import { type Page } from "@playwright/test";
import { connect, disconnect, expect, openConsole, test } from "./helpers";

test.afterEach(async ({ page }) => disconnect(page));

const focusIn = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"], [role="alertdialog"]'));

/** Tab and Shift+Tab, more times than there are buttons, never leave the dialog. */
async function trapped(page: Page) {
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    expect(await focusIn(page)).toBe(true);
  }
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await focusIn(page)).toBe(true);
  }
}

for (const [page_, open] of [
  ["channels", "Write to radio"],
  ["settings", "Write to radio"],
  ["aprs-settings", "Write to radio"],
  ["aprs-waypoints", "Write to radio"],
] as const)
  test(`the write dialog on ${page_} takes the keyboard, keeps Tab, closes on Esc and gives the focus back`, async ({ page }) => {
    await openConsole(page, page_);
    await connect(page);
    await page.evaluate(async (id) => {
      const f = (window as any).ferrite;
      if (id === "channels") {
        await f.channels.read();
        f.channels.addChannel();
      } else if (id === "aprs-waypoints") {
        await f.lists.waypoints.read();
        f.lists.waypoints.add("Dialog test", [45, -75]);
      }
    }, page_);
    const button = page.getByRole("button", { name: open }).first();
    if (page_.endsWith("settings")) {
      const read = page.getByRole("button", { name: "Read from radio" }).first();
      if (await read.isEnabled()) await read.click();
      await expect(read).toBeEnabled({ timeout: 30_000 });
      const box = page.locator("main select:enabled").first();
      const values = await box.locator("option").evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
      const now = await box.inputValue();
      await box.selectOption(values.find((v) => v !== now)!);
    }
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await button.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible({ timeout: 30_000 });
    expect(await focusIn(page)).toBe(true);
    await trapped(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
  });

const stage = (page: Page, s: string) => page.evaluate((s) => ((window as any).ferrite.firmware.stage = s), s);

test("console#256: leaving the page during an update asks; before and after it doesn't", async ({ page }) => {
  let asked: string[] = [];
  page.on("dialog", (d) => {
    asked.push(d.type());
    void d.accept();
  });
  for (const [s, asks] of [["ready", 0], ["sending", 1], ["done", 0], ["failed", 0]] as const) {
    await openConsole(page, "about");
    await page.locator("main").click({ position: { x: 4, y: 4 } }); // a page never touched may go without asking
    await stage(page, s);
    asked = [];
    await page.reload();
    expect(asked, s).toEqual(Array(asks).fill("beforeunload"));
  }
});

test("console#256: the desktop app's close during an update asks, and goes away when it ends", async ({ browser }) => {
  const page = await browser.newPage();
  // Tauri's side, as the page calls it: the calls noted, "close-asked" sent by hand
  await page.addInitScript(() => {
    const w = window as any;
    w.calls = [];
    let n = 0;
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      transformCallback: (f: unknown) => ((w[`_cb${++n}`] = f), n),
      unregisterCallback: () => {},
      invoke: async (cmd: string, args: any) => {
        w.calls.push([cmd, args]);
        if (cmd === "plugin:event|listen" && args.event === "close-asked") w.closeAsked = () => w[`_cb${args.handler}`]({ event: "close-asked", id: 1, payload: null });
        return null;
      },
    };
  });
  await openConsole(page, "about");
  await expect.poll(() => page.evaluate(() => typeof (window as any).closeAsked)).toBe("function");
  const guard = () => page.evaluate(() => (window as any).calls.filter((c: any) => c[0] === "close_guard").at(-1)?.[1].on);
  await stage(page, "sending");
  await expect.poll(guard).toBe(true);
  await page.evaluate(() => (window as any).closeAsked());
  const ask = page.getByRole("alertdialog", { name: "Console is still updating the radio" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Keep going" }).click();
  await expect(ask).toHaveCount(0);
  await page.evaluate(() => (window as any).closeAsked());
  await expect(ask).toBeVisible();
  await stage(page, "done");
  await expect(ask).toHaveCount(0);
  await expect.poll(guard).toBe(false);
  await page.evaluate(() => (window as any).closeAsked());
  await stage(page, "sending");
  await page.evaluate(() => (window as any).closeAsked());
  await ask.getByRole("button", { name: "Close anyway" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).calls.some((c: any) => c[0] === "close_now"))).toBe(true);
  await page.close();
});
