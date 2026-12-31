// A build has the RM-08 whole (every release since 0.9.21), or no way into it (VITE_RM08=0, src/lib/rm08build.ts), only
// that it's coming (src/lib/comingsoon.ts): none of its pages' or wizard's texts, no RM-08
// wasm core, no .binX, no manifest entry for one, and no public/firmware/tmp/ (a bench backup) in any build.
//   node scripts/check-release.mjs <dir>          a build without the RM-08 (dist/, dist-single/ or the desktop app's)
//   node scripts/check-release.mjs <dir> --rm08   a release build: all of the RM-08 there (no tmp/ either)
// `npm run check:release` builds the website release into target/release-check/ and checks it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const [dir, flag] = process.argv.slice(2);
if (!dir || !existsSync(dir)) {
  console.error("usage: node scripts/check-release.mjs <dir> [--rm08]");
  process.exit(2);
}
const rm08 = flag === "--rm08";

const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(p);
  }
})(dir);
const rel = (p) => relative(dir, p).replaceAll("\\", "/");
const code = files.filter((p) => /\.(js|html)$/.test(p)).map((p) => readFileSync(p, "utf8")).join("\n");

// Texts only the RM-08's entry points carry: the wizard (its saved place, its power-on prompt), the radio choice,
// the connect modal's and the bar's USB way, the picker's, the RM-08 install's saved job, and the Ferrite Touch
// panel's way in (the bar's button, its dialog, its saved address).
const MARKS = ["rm08-wizard", "EXIT and BAND", "The mobile radio, over USB-C, Bluetooth or your network", "The RM-08's USB-C DATA port: Live View", "Connect with USB", "Pick the RM-08", "rm08-job", "rm08-chosen", "Ferrite Touch", "ferrite-console-touch"];
const problems = [];
for (const m of MARKS) if (code.includes(m) !== rm08) problems.push(rm08 ? `missing: "${m}"` : `RM-08 text in the build: "${m}"`);

// The RM-08 in a release build: only that it's coming (src/lib/comingsoon.ts), and exactly in those words. A release
// build has them (the welcome's and the pages' radio choice, a radio that answers as an RM-08); the tester build doesn't.
const SOON = [...readFileSync(new URL("../src/lib/comingsoon.ts", import.meta.url), "utf8").matchAll(/^export const RM08_SOON\w* = "([^"]+)";/gm)].map((m) => m[1]);
if (SOON.length !== 2) problems.push("src/lib/comingsoon.ts: its two coming-soon texts not found");
for (const t of SOON) if (code.includes(t) === rm08) problems.push(rm08 ? `the coming-soon text in the RM-08 tester build: "${t}"` : `missing: "${t}"`);
for (const m of code.matchAll(/[^`"'<>]*(RM-08[^`"'<>]*coming soon|coming soon[^`"'<>]*RM-08)[^`"'<>]*/gi))
  if (!SOON.includes(m[0].trim())) problems.push(`an RM-08 coming-soon text not in src/lib/comingsoon.ts: "${m[0].trim()}"`);

const rm08Files = files.filter((p) => /core-rm08|\.binx(\.minisig)?$/i.test(rel(p))).map(rel);
if (!rm08 && rm08Files.length) problems.push(`RM-08 files in the build: ${rm08Files.join(", ")}`);
if (rm08 && !rm08Files.some((f) => /core-rm08/.test(f)) && !code.includes("core-rm08")) problems.push("missing: the RM-08's wasm core");

const tmp = files.map(rel).filter((f) => /(^|\/)firmware\/tmp\//.test(f));
if (tmp.length || code.includes("firmware/tmp/")) problems.push(`public/firmware/tmp/ in the build: ${tmp.join(", ") || "(embedded)"}`);

const manifest = join(dir, "firmware/manifest.json");
if (existsSync(manifest)) {
  const keys = Object.keys(JSON.parse(readFileSync(manifest, "utf8"))).filter((k) => k.startsWith("rm08"));
  if (!rm08 && keys.length) problems.push(`the manifest lists RM-08 files: ${keys.join(", ")}`);
}

if (problems.length) {
  console.error(`${dir}: not ${rm08 ? "an RM-08 tester" : "a release"} build:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`${dir}: ${rm08 ? "the RM-08's entry points are there" : "no RM-08 entry points"} (${files.length} files)`);
