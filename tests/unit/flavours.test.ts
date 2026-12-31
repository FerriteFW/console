// src/lib/flavours.ts: UPD-37's flavours (Ferrite XL first), by slug: the releases per flavour from the bundled
// manifest and the feed, which a radio is offered, and the line before a switch.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flavourStage,
  flavourTag,
  feedReleases,
  flavourName,
  flavourProblem,
  flavourText,
  FLAVOURS,
  flavoursFor,
  isFlavourSlug,
  manifestReleases,
  mergeReleases,
  releaseFor,
  switchLine,
  versionsLine,
} from "../../src/lib/flavours.ts";
import type { Feed } from "../../src/lib/feed.ts";

const sha = (c: string) => c.repeat(64);
const manifest = {
  ferrite: { version: "v0.9.15", file: "ferrite-all-tx.ffw", sha256: sha("a"), bytes: 1, models: ["rt950", "rm08"] },
  flavours: { xl: { version: "v0.9.15", file: "ferrite-xl-tx.ffw", sha256: sha("b"), bytes: 1, models: ["rt950"] } },
  reader: { version: "x", file: "r.btf", sha256: sha("c") },
};
const feed = (version: string, flavours?: unknown, consoleVersion = version): Feed => ({
  format: "ferrite-feed-1",
  ferrite: { version, protocol: 2, file: `ferrite-${version}.ffw`, url: `https://ferritefw.dev/releases/ferrite-${version}.ffw`, sha256: sha("d"), flavours },
  console: { version: consoleVersion },
});

test("flavours: names by slug; an unknown slug shows as itself; slugs as UPD-37 checks them", () => {
  assert.equal(flavourName(""), "Standard");
  assert.equal(flavourName("xl"), "Ferrite XL");
  assert.equal(flavourName("big"), "big");
  for (const s of ["xl", "x2", "abcdefghijklmnop"]) assert.ok(isFlavourSlug(s), s);
  for (const s of ["", "XL", "2x", "x-l", "abcdefghijklmnopq", 3]) assert.ok(!isFlavourSlug(s), String(s));
});

test("flavours: the bundled manifest's standard release and its flavours map; an older manifest has the standard alone", () => {
  const r = manifestReleases(manifest);
  assert.deepEqual(Object.keys(r).sort(), ["", "xl"]);
  assert.equal(r.xl.file, "ferrite-xl-tx.ffw");
  assert.deepEqual(r.xl.models, ["rt950"]);
  const old = manifestReleases({ ferrite: { version: "v0.9.14", file: "ferrite-all-tx.ffw", sha256: sha("a") } });
  assert.deepEqual(Object.keys(old), [""]);
  assert.deepEqual(flavoursFor(old, "rt950"), [""], "a standard release without models: every radio's");
  assert.deepEqual(manifestReleases(null), {});
  // a bad slug or entry is left out, the rest kept
  const bad = manifestReleases({ ...manifest, flavours: { XL: manifest.flavours.xl, big: { file: "b.ffw" }, xl: manifest.flavours.xl } });
  assert.deepEqual(Object.keys(bad).sort(), ["", "xl"]);
});

test("flavours: which a radio is offered: the standard first; XL for the RT-950 Pro only; unknown ones by their models", () => {
  const r = { ...manifestReleases(manifest), big: { version: "v0.9.15", file: "b.ffw", sha256: sha("e"), models: ["rt950"] }, odd: { version: "v0.9.15", file: "o.ffw", sha256: sha("f") } };
  assert.deepEqual(flavoursFor(r, "rt950"), ["", "xl", "big"], "odd names no radio: not offered");
  assert.deepEqual(flavoursFor(r, "rm08"), [""]);
  assert.equal(releaseFor(r, "rt950", "xl")?.file, "ferrite-xl-tx.ffw");
  assert.equal(releaseFor(r, "rm08", "xl"), null);
  // XL known to be the RT-950 Pro's even when its release doesn't say
  const { models: _m, ...xl } = r.xl;
  assert.deepEqual(flavoursFor({ "": r[""], xl }, "rt950"), ["", "xl"]);
  assert.deepEqual(flavoursFor({ "": r[""], xl }, "rm08"), [""]);
});

test("flavours: the feed's flavours; a bad entry (http, not .ffw, bad slug) is left out, never the feed", () => {
  const f = feed("0.9.16", {
    xl: { file: "ferrite-xl-0.9.16.ffw", url: "https://ferritefw.dev/releases/ferrite-xl-0.9.16.ffw", sha256: sha("1"), models: ["rt950"] },
    plain: { file: "p.ffw", url: "http://x/p.ffw", sha256: sha("2") },
    btf: { file: "p.btf", url: "https://x/p.btf", sha256: sha("3") },
    short: { file: "s.ffw", url: "https://x/s.ffw", sha256: "00" },
    "No": { file: "n.ffw", url: "https://x/n.ffw", sha256: sha("4") },
  });
  const r = feedReleases(f);
  assert.deepEqual(Object.keys(r).sort(), ["", "xl"]);
  assert.equal(r.xl.version, "0.9.16", "the top-level version when the entry has none");
  assert.equal(r.xl.url, "https://ferritefw.dev/releases/ferrite-xl-0.9.16.ffw");
  assert.deepEqual(Object.keys(feedReleases(feed("0.9.16"))), [""], "a feed without flavours");
});

test("flavours: each flavour takes the feed's release only when newer; a newer Console holds them all (UPD-30.1)", () => {
  const bundled = manifestReleases(manifest);
  const xl = { file: "ferrite-xl-0.9.16.ffw", url: "https://ferritefw.dev/releases/ferrite-xl-0.9.16.ffw", sha256: sha("1") };
  const m = mergeReleases(bundled, feed("0.9.16", { xl }), "0.9.16");
  assert.equal(m.needsConsole, "");
  assert.equal(m.releases[""].url, "https://ferritefw.dev/releases/ferrite-0.9.16.ffw");
  assert.equal(m.releases.xl.file, "ferrite-xl-0.9.16.ffw");
  // the feed without XL: the bundled XL stays
  const m2 = mergeReleases(bundled, feed("0.9.16"), "0.9.16");
  assert.equal(m2.releases.xl.file, "ferrite-xl-tx.ffw");
  // not newer: the bundled ones
  assert.equal(mergeReleases(bundled, feed("0.9.15", { xl }), "0.9.15").releases.xl.file, "ferrite-xl-tx.ffw");
  // a newer Console out: nothing from the feed, and the standard release says so
  const held = mergeReleases(bundled, feed("0.9.16", { xl }, "0.9.17"), "0.9.15");
  assert.deepEqual([held.needsConsole, held.console, held.releases.xl.file], ["0.9.16", "0.9.17", "ferrite-xl-tx.ffw"]);
  // Install on the website build: no bundle, everything from the feed
  assert.deepEqual(Object.keys(mergeReleases({}, feed("0.9.16", { xl }), "0.9.16").releases).sort(), ["", "xl"]);
  assert.deepEqual(mergeReleases(bundled, null, "0.9.16").releases, bundled);
});

test("flavours: the switch line, and a release that isn't the flavour it was offered as", () => {
  assert.equal(switchLine("", "xl"), "This switches your radio to Ferrite XL. Your channels and settings stay.");
  assert.equal(switchLine("xl", ""), "This switches your radio to standard Ferrite. Your channels and settings stay.");
  assert.equal(switchLine("xl", "xl"), "");
  assert.equal(switchLine("", "big"), "This switches your radio to big. Your channels and settings stay.");
  assert.equal(flavourProblem("xl", "xl"), "");
  assert.match(flavourProblem("", "xl"), /Standard, not the Ferrite XL release/);
});

test("UPD-37: the flavour's mark beside the version", () => {
  assert.equal(flavourTag(""), "");
  assert.equal(flavourTag("xl"), "XL");
  assert.equal(flavourTag("big"), "BIG", "an unknown slug in capitals");
});

test("flavours: each known flavour has its card text; an unknown one falls back to nothing", () => {
  for (const [slug, f] of Object.entries(FLAVOURS)) {
    assert.ok(f.text.length > f.about.length, `${slug || "standard"}: a longer text than its line`);
    assert.equal(flavourText(slug), f.text);
  }
  assert.match(flavourText("xl"), /16 px/);
  assert.equal(flavourText("zz"), "");
});

test("flavours: the update's summary names a kept flavour once in front, each side's on a switch", () => {
  assert.deepEqual(versionsLine("xl", "xl", "0.9.15", "0.9.16"), { lead: "Ferrite XL", now: "0.9.15", next: "0.9.16" });
  assert.deepEqual(versionsLine("", "", "0.9.15", "0.9.16"), { lead: "", now: "0.9.15", next: "0.9.16" });
  assert.deepEqual(versionsLine("", "xl", "0.9.15", "0.9.16"), { lead: "", now: "0.9.15 Standard", next: "0.9.16 Ferrite XL" });
  assert.deepEqual(versionsLine("xl", "", "0.9.15", "0.9.16"), { lead: "", now: "0.9.15 Ferrite XL", next: "0.9.16 Standard" });
  // the file's flavour not known yet (a bare .btf being read): the radio's side alone
  assert.deepEqual(versionsLine("xl", null, "0.9.15", "0.9.16"), { lead: "", now: "0.9.15 Ferrite XL", next: "0.9.16" });
  assert.deepEqual(versionsLine("", null, "0.9.15", "0.9.16"), { lead: "", now: "0.9.15", next: "0.9.16" });
});

test("UPD-37: no flavour has a stage tag since 0.9.21 (Ferrite XL was Early access)", () => {
  assert.equal(flavourStage("xl"), "");
  assert.equal(flavourStage(""), "");
  assert.equal(flavourStage("big"), "");
});
