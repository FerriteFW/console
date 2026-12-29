// Decoders › ACARS (ferrite ACARS-13, LINK-77) through the bridge: the radio's ACARS list read over the link (the
// simulator's sample traffic, ACARS-8), newest first, as many rows as the header holds; "Only messages with text"
// (ACARS-4.2); a message picked shows its text and fields. Read only: nothing is written.
import { connect, disconnect, expect, noSaveDialog, onRadio, openConsole, shot, state, test } from "./helpers";

test.afterEach(async ({ page }) => disconnect(page));

const rows = (page: import("@playwright/test").Page) => page.getByRole("table", { name: "ACARS messages" }).locator("tbody tr[data-acars]");

test("decoders › acars: the list, only messages with text, a message picked", async ({ page }, info) => {
  await openConsole(page, "decoders-acars");
  await expect(page.getByRole("tab", { name: "ACARS", exact: true })).toHaveAttribute("aria-selected", "true");
  await connect(page);
  await expect.poll(() => state(page, (f) => (f as Record<string, any>).acarsList.supported as boolean | undefined), { timeout: 20_000 }).not.toBeUndefined();
  const supported = await state(page, (f) => (f as Record<string, any>).acarsList.supported as boolean);
  if (!supported) {
    // firmware before 0.9.15: a note, no error
    await expect(page.locator("[data-status]")).toContainText("needs Ferrite 0.9.15");
    await expect(page.locator(".pg-banner")).toHaveCount(0);
    return;
  }
  await expect.poll(() => state(page, (f) => (f as Record<string, any>).acarsList.readAt as number), { timeout: 20_000 }).toBeGreaterThan(0);
  const all = await state(page, (f) => (f as Record<string, any>).acarsList.rows as { key: string; at: number; text_len: number; data: boolean; flight: string; text: string }[]);
  const head = await state(page, (f) => (f as Record<string, any>).acarsList.head as { count: number; listening: boolean });
  expect(all.length).toBe(head.count);
  if (!onRadio()) expect(all.length, "the simulator's sample traffic").toBeGreaterThan(4);
  await page.getByLabel("Only messages with text").uncheck();
  await expect(rows(page)).toHaveCount(all.length);
  await expect(page.locator("[data-status]")).toContainText(head.listening ? "Listening on" : "Not listening");
  if (!head.listening) await expect(page.locator("[data-status]")).toContainText("MENU 0 3 8");
  // newest first
  const ats = all.map((r) => r.at);
  expect(ats).toEqual([...ats].sort((a, b) => b - a));
  await shot(page, info, "acars-01-all");

  // only messages with text: words, not acknowledgements, link tests or data
  const words = all.filter((r) => r.text_len > 0 && !r.data);
  await page.getByLabel("Only messages with text").check();
  await expect(rows(page)).toHaveCount(words.length);
  await shot(page, info, "acars-02-text-only");
  if (!words.length) return;

  // a message picked: its whole text and its fields
  await rows(page).first().click();
  const detail = page.getByRole("complementary", { name: "ACARS message" });
  await expect(detail).toBeVisible();
  await expect(detail.locator("[data-k=text]")).toHaveText(words[0].text);
  await expect(detail).toContainText("Frequency");
  await expect(detail).toContainText("CRC");
  await shot(page, info, "acars-03-message");
  await detail.getByRole("button", { name: "Close" }).click();
  await expect(detail).toHaveCount(0);
  await page.getByLabel("Only messages with text").uncheck();
});

test("decoders › acars on the demo radio: ferrite's sample traffic", async ({ page }, info) => {
  test.skip(onRadio(), "the demo radio, no radio needed");
  await noSaveDialog(page);
  await page.goto("/?demo#/decoders-acars");
  await expect.poll(() => state(page, (f) => (f as Record<string, any>).acarsList.readAt as number), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.getByLabel("Only messages with text").uncheck();
  await expect(rows(page).first()).toContainText("Link test"); // the newest: C-FJZS's Q0
  await expect(page.locator("[data-status]")).toContainText("MENU 0 3 8");
  await shot(page, info, "acars-demo");
});
