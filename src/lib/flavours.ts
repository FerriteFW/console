// UPD-37, LINK-35.3: flavours, other UIs for the same radio (Ferrite XL, the RT-950 Pro in 16 px text, is the first;
// more will follow). Each flavour is its own update file whose entries say `"ui": "<slug>"`; the radio names the one
// it runs in HELLO (`Hello.flavour`). Everything here goes by slug ("" the standard flavour): a new flavour needs a
// row in FLAVOURS for its name, and nothing else; an unknown slug shows as itself. Pure, for the tests.
import { olderThan } from "./version.ts";
import type { Feed } from "./feed.ts";

export type FlavourInfo = {
  /** Its name in a list ("Ferrite XL"). */
  name: string;
  /** One line under the name. */
  about: string;
  /** UPD-37: a few sentences on its card beside its pictures (Install, Change flavour): who it is for, what changes. */
  text: string;
  /** The radios it is built for (model slugs, core/src/model.rs), when a release file doesn't say. */
  models: string[];
  /** Beside the version at the top ("0.9.15 XL"); none for the standard flavour. */
  tag?: string;
  /** How settled it is, shown as a tag on its card and beside its name ("Early access", as Ferrite XL had until
   *  0.9.21); none for a settled flavour. */
  stage?: string;
  /** Its name inside a sentence, when that differs ("This switches your radio to standard Ferrite."). */
  inText?: string;
  /** How its screen differs from the radio's standard one where Live View draws the readback (ReadbackScreen):
   *  the text fonts' sizes in px by the readback's font id (LINK-19.5: 0 BODY, 1 BODY_B, 2 TITLE; then the size for
   *  15, a font the readback doesn't name, such as MENU), and the status and hint bars' heights. None: the
   *  standard screen's. */
  screen?: { fonts: [number, number, number, number]; bar: number; hints: number };
};

/** The flavours Console knows, by slug, in the order a picker lists them. */
export const FLAVOURS: Record<string, FlavourInfo> = {
  "": {
    name: "Standard",
    about: "Ferrite as it comes",
    text: "Ferrite as it comes, for most owners. Its smaller text fits the most on each screen: more rows in a menu, more on each home card, a setting's help in a line or two. Your channels and settings are the same in every flavour.",
    models: ["rt950", "rm08"],
    inText: "standard Ferrite",
  },
  // ferrite-ui fonts.rs `ui-rt950xl`: BODY UI_16, BODY_B UI_16B, TITLE UI_20B, MENU UI_18B; SBAR_H 23, HINT_H 24
  xl: {
    name: "Ferrite XL",
    tag: "XL",
    about: "Larger 16 px text, for easier reading",
    text: "For eyes that find the standard text small. The text is larger (16 px, titles 20 px), so a menu shows seven or eight rows and scrolls with a mark at the right, a setting's help takes four lines and the # help turns pages, and a few short labels are left off where they don't fit. Your channels, settings and keys are the same as standard Ferrite.",
    models: ["rt950"],
    screen: { fonts: [16, 16, 20, 18], bar: 23, hints: 24 },
  },
};

/** UPD-37: a flavour's slug (as ffw.py and core/src/ffw.rs check it); "" (standard) is never one. */
export const isFlavourSlug = (s: unknown): s is string => typeof s === "string" && /^[a-z][a-z0-9]{0,15}$/.test(s);

export const flavourName = (slug: string): string => FLAVOURS[slug]?.name ?? slug;
/** UPD-37: the flavour's stage tag, or "" when it's settled or unknown. */
export const flavourStage = (slug: string): string => FLAVOURS[slug]?.stage ?? "";
export const flavourAbout = (slug: string): string => FLAVOURS[slug]?.about ?? "";
/** UPD-37: a flavour's card text: its longer text, else its line, else nothing (a flavour Console doesn't know). */
export const flavourText = (slug: string): string => FLAVOURS[slug]?.text || flavourAbout(slug);

/** UPD-37: the update's summary, radio's version to the new one (`to` null: the file's flavour not known yet). The
 *  same flavour on both sides is named once in front (`lead`, "Ferrite XL", 0.9.15 -> 0.9.16), none for the standard
 *  one; a switch names each side's ("0.9.15 Standard" -> "0.9.16 Ferrite XL"). */
export function versionsLine(from: string, to: string | null, now: string, next: string): { lead: string; now: string; next: string } {
  if (to === null) return { lead: "", now: from ? `${now} ${flavourName(from)}` : now, next };
  if (to === from) return { lead: from ? flavourName(from) : "", now, next };
  return { lead: "", now: `${now} ${flavourName(from)}`, next: `${next} ${flavourName(to)}` };
}

/** A release Console can offer: bundled (public/firmware/manifest.json) or from the update feed (`url`). `models`:
 *  the radios its file has entries for, when known. */
export type Release = { version: string; file: string; sha256: string; minisig?: string; url?: string; models?: string[] };
/** The releases by flavour slug ("" the standard one: the manifest's and the feed's top-level `ferrite`). */
export type Releases = Record<string, Release>;

const models = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.every((m) => typeof m === "string") ? (v as string[]) : undefined;

function asRelease(v: unknown, version?: string): Release | null {
  const r = v as Partial<Release> & { models?: unknown };
  const ver = typeof r?.version === "string" ? r.version : version;
  // the SHA-256 is checked against the bytes before use (UPD-15), so a manifest's isn't judged here; the feed's are
  if (typeof ver !== "string" || typeof r?.file !== "string" || typeof r.sha256 !== "string") return null;
  const out: Release = { version: ver, file: r.file, sha256: r.sha256! };
  if (typeof r.minisig === "string") out.minisig = r.minisig;
  const m = models(r.models);
  if (m) out.models = m;
  return out;
}

/** Each valid entry of a `flavours` map (slug -> release); a bad slug or entry is left out, never the whole map. */
function flavourMap(v: unknown, version: string, url: boolean): Releases {
  const out: Releases = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [slug, e] of Object.entries(v as Record<string, unknown>)) {
    if (!isFlavourSlug(slug)) continue;
    const r = asRelease(e, version);
    if (!r) continue;
    if (url) {
      const u = (e as { url?: unknown }).url;
      // UPD-27: a signed update file over https, as the feed's own release
      if (typeof u !== "string" || !/^https:\/\//.test(u) || !/\.ffw$/i.test(r.file) || !/^[0-9a-f]{64}$/i.test(r.sha256)) continue;
      r.url = u;
    }
    out[slug] = r;
  }
  return out;
}

/** The bundled releases: the manifest's `ferrite` (the standard flavour) and its optional `flavours` map
 *  (scripts/bundle-firmware.mjs: `{ "xl": { version, file, sha256, bytes, models } }`). */
export function manifestReleases(m: unknown): Releases {
  const j = m as { ferrite?: unknown; flavours?: unknown } | null;
  const std = j?.ferrite ? asRelease(j.ferrite) : null;
  const out = flavourMap(j?.flavours, std?.version ?? "", false);
  if (std) out[""] = std;
  return out;
}

/** The feed's releases: `ferrite` (the standard flavour) and its optional `ferrite.flavours` map (slug -> `{ file,
 *  url, sha256, models?, version? }`, the version the top-level one's when left out). */
export function feedReleases(f: Feed): Releases {
  const out = flavourMap(f.ferrite.flavours, f.ferrite.version, true);
  out[""] = { version: f.ferrite.version, file: f.ferrite.file, sha256: f.ferrite.sha256, url: f.ferrite.url };
  const m = models((f.ferrite as { models?: unknown }).models);
  if (m) out[""].models = m;
  return out;
}

/**
 * UPD-25 per flavour: each flavour's release is the bundled one unless the feed has a newer one (or the bundle has
 * none). UPD-30.1: when the feed's Console is newer than this one nothing is taken from the feed, and a newer
 * standard release says it needs that Console (`needsConsole`, its version), as `newerIn` does.
 */
export function mergeReleases(bundled: Releases, f: Feed | null, consoleVersion: string): { releases: Releases; needsConsole: string; console: string } {
  const releases: Releases = { ...bundled };
  let needsConsole = "";
  if (f) {
    const consoleOld = olderThan(consoleVersion, f.console.version);
    for (const [slug, r] of Object.entries(feedReleases(f))) {
      const have = bundled[slug];
      if (have && !olderThan(have.version, r.version)) continue;
      if (consoleOld) {
        if (slug === "") needsConsole = r.version;
        continue;
      }
      releases[slug] = r;
    }
  }
  return { releases, needsConsole, console: needsConsole ? f!.console.version : "" };
}

/** The flavours there is a release of for `model` (its slug), the standard one first, then FLAVOURS' order, then
 *  unknown ones by slug. A release that lists its radios is offered for those; else as FLAVOURS says, and an unknown
 *  flavour that names none isn't offered (the standard one, from an older manifest or feed, is every radio's). */
export function flavoursFor(releases: Releases, model: string): string[] {
  const known = Object.keys(FLAVOURS);
  return Object.keys(releases)
    .filter((slug) => (releases[slug].models ?? FLAVOURS[slug]?.models ?? (slug === "" ? [model] : [])).includes(model))
    .sort((a, b) => {
      const [i, j] = [known.indexOf(a), known.indexOf(b)];
      if (i >= 0 || j >= 0) return (i < 0 ? known.length : i) - (j < 0 ? known.length : j);
      return a < b ? -1 : 1;
    });
}

/** The release of `flavour` for `model`, or null when there is none for it. */
export function releaseFor(releases: Releases, model: string, flavour: string): Release | null {
  return flavoursFor(releases, model).includes(flavour) ? releases[flavour] : null;
}

/** UPD-37: the flavour's mark beside the radio's version at the top ("XL"): its table tag, an unknown slug in capitals,
 *  nothing for the standard flavour. */
export function flavourTag(slug: string): string {
  if (!slug) return "";
  return FLAVOURS[slug]?.tag ?? slug.toUpperCase();
}

/** UPD-37: the line shown before anything is written when an update would change the radio's flavour (`from`, what
 *  HELLO says it runs) to the file's (`to`); "" when it stays. */
export function switchLine(from: string, to: string): string {
  if (from === to) return "";
  return `This switches your radio to ${FLAVOURS[to]?.inText ?? flavourName(to)}. Your channels and settings stay.`;
}

/** A release offered as one flavour must be that flavour's file (its entry's `ui`), as UPD-25.1 holds it to its
 *  version: the reason it is refused, or "". */
export function flavourProblem(fileUi: string, offered: string): string {
  return fileUi === offered ? "" : `This file is ${flavourName(fileUi)}, not the ${flavourName(offered)} release it was offered as: Console won't use it.`;
}

