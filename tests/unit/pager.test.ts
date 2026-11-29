// src/lib/pager.ts: Decoders › Pager's pages from the event log (DEC-22), counted and filtered by capcode, and the
// pager's settings (MENU 0 4 2) out of Radio Settings' view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { capcodeCounts, filterPages, pagerGroups, pagesOf, type PageRow } from "../../src/lib/pager.ts";
import type { SettingItem, SettingsGroup } from "../../src/lib/core.ts";

let seq = 100;
const row = (source: string, id: number, text: string, x = 1200, y = 3): PageRow => ({ seq: seq--, source, id, x, y, text, name: "", mhz: "439.98750" });

const log = [
  row("Pager", 1234570, "FIRE CALL 12 MAIN ST"),
  row("APRS", 0, "VA7XYZ>APRS"),
  row("Pager", 200, "Test page", 2400, 0),
  row("Pager", 1234570, "second"),
  row("SAME", 0, "RWT"),
  row("Pager", 200, "again"),
  row("Pager", 99, "lone"),
];

test("pages: only the pager's records, in the log's order", () => {
  const p = pagesOf(log);
  assert.equal(p.length, 5);
  assert.ok(p.every((r) => r.source === "Pager"));
  assert.deepEqual(p.map((r) => r.seq), [...p.map((r) => r.seq)].sort((a, b) => b - a));
});

test("capcodes: a count each, the busiest first, ties by capcode", () => {
  assert.deepEqual(capcodeCounts(pagesOf(log)), [
    { capcode: 200, count: 2 },
    { capcode: 1234570, count: 2 },
    { capcode: 99, count: 1 },
  ]);
  assert.deepEqual(capcodeCounts([]), []);
});

test("filter: by capcode, by search (any case; capcode, text, baud), both", () => {
  const p = pagesOf(log);
  assert.deepEqual(filterPages(p, null, "").length, 5);
  assert.deepEqual(filterPages(p, 1234570, "").map((r) => r.text), ["FIRE CALL 12 MAIN ST", "second"]);
  assert.deepEqual(filterPages(p, null, "  fire ").map((r) => r.id), [1234570]);
  assert.deepEqual(filterPages(p, null, "2400").map((r) => r.text), ["Test page"]);
  assert.deepEqual(filterPages(p, null, "99").map((r) => r.text), ["lone"]);
  assert.deepEqual(filterPages(p, 200, "again").map((r) => r.text), ["again"]);
  assert.deepEqual(filterPages(p, 200, "fire"), []);
  assert.deepEqual(filterPages(p, 5, ""), []);
});

const item = (path: string, name: string, sub = ""): SettingItem => ({
  id: path,
  path,
  name,
  sub,
  help: "",
  value: "x",
  changed: false,
  kind: "pick",
  choices: [],
  hint: "",
  note: "",
});

test("settings: MENU 0 4 2's items as one group, nothing else", () => {
  const groups: SettingsGroup[] = [
    { path: "0 4", name: "Decoders", note: "", items: [item("0 4 1 1", "Log", "Event log"), item("0 4 2 2", "Decode", "POCSAG"), item("0 4 2 3", "Frequency", "POCSAG")] },
    { path: "0 5", name: "APRS", note: "", items: [item("0 5 3", "APRS mode"), item("0 4 2 5", "Speed", "POCSAG")] },
    { path: "0 4 20", name: "Not it", note: "", items: [item("0 4 20 1", "Other")] },
  ];
  const g = pagerGroups(groups);
  assert.equal(g.length, 1);
  assert.equal(g[0].path, "0 4 2");
  assert.deepEqual(g[0].items.map((i) => i.id), ["0 4 2 2", "0 4 2 3", "0 4 2 5"]);
  assert.ok(g[0].items.every((i) => i.sub === ""), "one group: no sub-headings");
  assert.deepEqual(pagerGroups([groups[2]]), []);
});
