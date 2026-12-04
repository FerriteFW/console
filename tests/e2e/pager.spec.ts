// Decoders › Pager (DEC-22.1, decision 491) through the bridge: the event log's pages (DEC-22, LINK-42), newest first, one capcode's alone
// from the capcode list, the CSV, and the pager's settings (MENU 0 4 2) edited as Radio Settings' are.
import { readFileSync } from "node:fs";
import { connect, disconnect, expect, onRadio, openConsole, shot, state, test } from "./helpers";

test.afterEach(async ({ page }) => disconnect(page));

const pages = (page: import("@playwright/test").Page) => page.getByRole("table", { name: "Pages" }).locator("tbody tr[data-seq]");

test("decoders › pager: the pages, by capcode, to CSV, and the pager's settings", async ({ page }, info) => {
  await openConsole(page, "decoders-pager");
  await expect(page.getByRole("tab", { name: "Pager", exact: true })).toHaveAttribute("aria-selected", "true");
  await connect(page);
  await expect.poll(() => state(page, (f) => f.activity.readAt as number), { timeout: 20_000 }).toBeGreaterThan(0);
  const all = await state(page, (f) => f.activity.shown as { seq: number; source: string; id: number }[]); // DEC-4.5: long pages joined
  const pager = all.filter((r) => r.source === "Pager");
  await expect(pages(page)).toHaveCount(pager.length);
  if (!onRadio()) expect(pager.length, "the simulator's sample log has pages").toBeGreaterThan(0);
  if (!pager.length) return;
  // newest first
  const seqs = await pages(page).evaluateAll((trs) => trs.map((t) => Number(t.getAttribute("data-seq"))));
  expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
  await shot(page, info, "pager-01-all");

  // one capcode from the list: its pages only, as many as its count
  const caps = page.getByRole("navigation", { name: "Capcodes" });
  const capcode = pager[0].id;
  const n = pager.filter((r) => r.id === capcode).length;
  await expect(caps.locator(`[data-capcode="${capcode}"]`)).toContainText(String(n));
  await caps.locator(`[data-capcode="${capcode}"]`).click();
  await expect(pages(page)).toHaveCount(n);
  await shot(page, info, "pager-02-capcode");

  // CSV: the pages shown
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export CSV" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^ferrite-.*-pages\.csv$/);
  const csv = readFileSync(await dl.path(), "utf8").trim().split(/\r?\n/);
  expect(csv.length).toBe(n + 1);
  await caps.getByRole("button", { name: /All capcodes/ }).click();
  await expect(pages(page)).toHaveCount(pager.length);

  // the pager's settings, from the settings record: Speed changed here is a Radio Settings edit (not written)
  const settings = page.getByRole("region", { name: "Pager settings" });
  const speed = settings.getByLabel("0 4 2 5 Speed");
  await expect(speed).toBeVisible({ timeout: 20_000 });
  const was = await speed.inputValue();
  await speed.selectOption(was === "1200" ? "2400" : "1200");
  await expect(settings.getByText(/not written: 1 setting changed/)).toBeVisible();
  expect(await state(page, (f) => f.settings.dirty.size as number)).toBe(1);
  await settings.getByRole("button", { name: "Undo edits" }).click();
  await expect(speed).toHaveValue(was);
});

// DEC-24, LINK-75 (decision 514): a capcode heard named from the capcode list ("Name it…" opens Pager names on a
// free place with the capcode in it), written, shown beside the capcode and on its pages, then cleared again.
test("decoders › pager names: name a capcode heard, written, shown with its pages, cleared", async ({ page }, info) => {
  test.skip(onRadio(), "rewrites the radio's pager names: simulator only");
  await openConsole(page, "decoders-pager");
  await connect(page);
  await expect.poll(() => state(page, (f) => f.activity.readAt as number), { timeout: 20_000 }).toBeGreaterThan(0);
  await expect.poll(() => state(page, (f) => f.lists.pager.base !== null), { timeout: 20_000 }).toBe(true);
  const all = await state(page, (f) => f.activity.rows as { source: string; id: number }[]);
  const capcode = all.find((r) => r.source === "Pager")!.id;
  const caps = page.getByRole("navigation", { name: "Capcodes" });
  await caps.locator(`[data-capcode="${capcode}"]`).click();
  await expect(page.locator("[data-named]")).toContainText("has no name");
  await page.getByRole("button", { name: "Name it…" }).click();
  await expect(page.getByRole("tab", { name: "Pager names" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("textbox", { name: "Capcode", exact: true })).toHaveValue(String(capcode));
  await page.getByRole("textbox", { name: "Pager name", exact: true }).fill("E2E net");
  await page.getByRole("textbox", { name: "Pager name", exact: true }).press("Tab");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await shot(page, info, "pager-04-names");
  const dialog = page.getByRole("dialog");
  await page.getByRole("toolbar", { name: "Pager names" }).getByRole("button", { name: /^Write to radio/ }).click();
  await dialog.getByRole("button", { name: /^Write \d+ changes?$/ }).click({ timeout: 30_000 });
  await expect(dialog).toContainText("Read back: the radio holds these pager names.", { timeout: 30_000 });
  await dialog.getByRole("button", { name: "Close" }).click();
  const base = await state(page, (f) => f.lists.pager.base as ({ capcode: number; name: string } | null)[]);
  const at = base.findIndex((n) => n?.capcode === capcode);
  expect(base[at]).toEqual({ capcode, name: "E2E net" });
  // the Pager tab: the name beside the capcode and on its pages
  await page.getByRole("tab", { name: "Pager", exact: true }).click();
  await expect(caps.locator(`[data-capcode="${capcode}"]`)).toContainText("E2E net");
  await expect(page.getByRole("table", { name: "Pages" }).getByRole("button", { name: "E2E net" }).first()).toBeVisible();
  // cleared again
  await page.getByRole("tab", { name: "Pager names" }).click();
  await page.getByRole("listbox", { name: "Pager names" }).getByRole("option").nth(at).click();
  await page.getByRole("button", { name: `Clear name ${at + 1}` }).click();
  await page.getByRole("toolbar", { name: "Pager names" }).getByRole("button", { name: /^Write to radio/ }).click();
  await dialog.getByRole("button", { name: /^Write \d+ changes?$/ }).click({ timeout: 30_000 });
  await expect(dialog).toContainText("Read back", { timeout: 30_000 });
  await dialog.getByRole("button", { name: "Close" }).click();
  expect((await state(page, (f) => f.lists.pager.base as unknown[]))[at]).toBeNull();
});
