// ACARS-6.1 (ferrite decision 495): Radio Settings' ACARS group shows the radio's airline table beside
// data.ferritefw.dev's latest list (served here from ferrite's fixture list, no network). The simulator starts with
// the fixture's ten airlines: the same list leaves the button off; a longer one turns it on, and writing it over the
// cable's raw writes (the radio restarts) leaves the radio with the new table.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Page } from "@playwright/test";
import { connect, expect, onRadio, openConsole, test } from "./helpers";
import { DATA } from "./sitedata";

const fixture = readFileSync(fileURLToPath(new URL("../../../ferrite/tools/mkairlines-fixture.csv", import.meta.url)), "utf8");

async function serveList(page: Page, csv: string) {
  await page.route(`${DATA}/airlines/airlines.csv`, (r) => r.fulfill({ body: csv, contentType: "text/csv", headers: { "Access-Control-Allow-Origin": "*" } }));
}

const row = (page: Page) => page.locator('[data-k="airline-table"]');
const button = (page: Page) => row(page).getByRole("button", { name: "Update airline table" });

test("airlines: the radio's table beside the latest list; the same list needs no update (ACARS-6.1)", async ({ page }) => {
  test.skip(onRadio(), "the simulator's fixture table");
  await serveList(page, fixture);
  await openConsole(page, "settings");
  await connect(page);
  await expect(row(page).locator('[data-k="airline-radio"]')).toHaveText("10 airlines", { timeout: 20_000 });
  await expect(row(page).locator('[data-k="airline-latest"]')).toHaveText("10 airlines");
  await expect(button(page)).toBeDisabled();
  await expect(row(page)).toContainText("The radio has the latest list.");
});

test("airlines: a newer list is written over the cable and the radio restarts with it (ACARS-6.1)", async ({ page }) => {
  test.skip(onRadio(), "writes the simulator's table");
  test.setTimeout(90_000); // the write and the restart
  await serveList(page, fixture.trimEnd() + "\nBA,BAW,British Airways,GB\nLH,DLH,Lufthansa,DE\n");
  await openConsole(page, "settings");
  await connect(page);
  await expect(row(page).locator('[data-k="airline-radio"]')).toHaveText("10 airlines", { timeout: 20_000 });
  await expect(row(page).locator('[data-k="airline-latest"]')).toHaveText("12 airlines");
  await expect(button(page)).toBeEnabled();
  await button(page).click();
  await expect(row(page).locator('[data-k="airline-radio"]')).toHaveText("12 airlines", { timeout: 60_000 });
  await expect(button(page)).toBeDisabled();
  await expect(page.getByRole("status")).toContainText("Connected: Bridge");
});
