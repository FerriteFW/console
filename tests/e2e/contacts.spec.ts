// APRS contacts through the bridge (APRS-42, record 6): read in callsign order, one added, renamed and deleted,
// each written at once and read back; a full book or a bad callsign is refused before anything is sent. On a
// radio the test contact is deleted again whatever happens.
import { type Page } from "@playwright/test";
import { connect, disconnect, expect, onRadio, openConsole, state, test } from "./helpers";

test.describe.configure({ mode: "serial" });

const long = () => (onRadio() ? 60_000 : 20_000);
const CALL = "VE9TST-5";
let page: Page;
const names = () => state(page, (f) => f.contacts.list.map((c: any) => `${c.call}=${c.name}`).join(" "));

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await openConsole(page, "aprs-contacts");
  await connect(page);
});

test.afterAll(async () => {
  try {
    await page.evaluate((c) => (window as any).ferrite.contacts.write([], [c]), CALL);
  } catch {
    /* not there */
  }
  await disconnect(page);
  await page.close();
});

test("read, add, rename, delete", async () => {
  await expect.poll(() => state(page, (f) => f.contacts.loaded), { timeout: long() }).toBe(true);
  await page.getByLabel("Callsign").fill("v9");
  await expect(page.getByRole("button", { name: "Add or rename" })).toBeDisabled();
  await page.getByLabel("Callsign").fill(CALL.toLowerCase());
  await page.getByLabel("Name", { exact: true }).fill("Bench");
  await page.getByRole("button", { name: "Add or rename" }).click();
  await expect.poll(names, { timeout: long() }).toContain(`${CALL}=Bench`);
  const row = page.getByLabel(`Name of ${CALL}`);
  await row.fill("Bench two");
  await row.press("Enter");
  await row.blur();
  await expect.poll(names, { timeout: long() }).toContain(`${CALL}=Bench two`);
  await page.getByRole("row", { name: new RegExp(CALL) }).getByRole("button", { name: "Delete" }).click();
  await expect.poll(names, { timeout: long() }).not.toContain(CALL);
});

test("a deleted contact comes back with Undo (console#261)", async () => {
  await page.getByLabel("Callsign").fill(CALL);
  await page.getByLabel("Name", { exact: true }).fill("Undo me");
  await page.getByRole("button", { name: "Add or rename" }).click();
  await expect.poll(names, { timeout: long() }).toContain(`${CALL}=Undo me`);
  const row = page.getByRole("row", { name: new RegExp(CALL) });
  await row.getByRole("button", { name: "Delete" }).click();
  await expect.poll(names, { timeout: long() }).not.toContain(CALL);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(names, { timeout: long() }).toContain(`${CALL}=Undo me`);
  await row.getByRole("button", { name: "Delete" }).click();
  await expect.poll(names, { timeout: long() }).not.toContain(CALL);
});

test("console#251: a refused write keeps its error and the opened contacts; too many never goes out", async () => {
  test.skip(onRadio(), "the refusal is a stand-in");
  await page.evaluate((c) => {
    const f = (window as any).ferrite;
    const link = f.radio.connectedLink;
    (window as any).sent = 0;
    link.writeContacts = async () => {
      (window as any).sent++;
      throw new Error("refused");
    };
    f.contacts.offer([{ call: c, name: "From a file" }], "test.ferrite");
  }, CALL);
  const write = page.getByRole("button", { name: "Write to radio" });
  await write.click();
  await expect(page.locator(".pg-banner")).toContainText("The radio refused it: refused", { timeout: long() });
  await expect(page.locator(".pending")).toContainText("1 contact from test.ferrite, not written yet.");
  // more than the radio keeps: counted with what is on it, said before anything is sent
  await page.evaluate(() => {
    (window as any).sent = 0;
    const many = Array.from({ length: 1017 }, (_, i) => ({ call: `T${String(i).padStart(4, "0")}`, name: "" }));
    (window as any).ferrite.contacts.offer(many, "big.ferrite");
  });
  await write.click();
  await expect(page.locator(".pg-banner")).toContainText("1016 contacts at most");
  await expect(page.locator(".pending")).toContainText("1017 contacts from big.ferrite");
  expect(await page.evaluate(() => (window as any).sent)).toBe(0);
  await page.evaluate(() => {
    const f = (window as any).ferrite;
    delete f.radio.connectedLink.writeContacts;
    f.contacts.pending = null;
    f.contacts.error = "";
  });
});
