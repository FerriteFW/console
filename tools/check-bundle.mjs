// UPD-27: a release build bundles only a signed reader and restorer, and their signatures must verify. Console 0.9.5
// refuses an unsigned bundled image, so a build made with ../ferrite/target's local ones would break Install, backup
// and Back to stock for everyone (the 0.9.5 review, Nov 21, 2026). Console 0.9.11 shipped the release's images with
// 0.9.10's .minisig files beside them (left in ../ferrite/target): present, so the old check passed, but "Bad
// signature" at Install's backup for everyone (Dec 7, 2026). So each signature is now verified here, as Console
// does (core/src/signature.rs, its key read from there), and its trusted comment must name the bundled release's
// version. tools/desktop-build.sh runs this unless UNSIGNED=1; tools/release-files.mjs and the web release build too.
//   node tools/check-bundle.mjs public/firmware/manifest.json
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkFfw, checkSig, publicKey } from "./ffwsig.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = process.argv[2];
const m = JSON.parse(readFileSync(manifestPath, "utf8"));
const dir = dirname(manifestPath);

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

// Ferrite's release key: the one Console checks with.
const KEY = /FERRITE_PUBLIC_KEY: &str = "([A-Za-z0-9+/=]+)"/.exec(readFileSync(join(here, "../core/src/signature.rs"), "utf8"))?.[1];
if (!KEY) fail("bundle: Ferrite's release key not found in core/src/signature.rs");
const pub = publicKey(KEY);
const check = (data, minisig) => checkSig(data, minisig, pub);

// The RM-08's reader and restorer (BACKUP-16) go with it: a release that has the RM-08 has all four, signed.
const rm08 = (m.ferrite?.models ?? []).includes("rm08") || !!m.rm08_reader || !!m.rm08_restorer;
const images = ["reader", "restorer", ...(rm08 ? ["rm08_reader", "rm08_restorer"] : [])];
const unsigned = images.filter((k) => !m[k]?.minisig);
if (unsigned.length) fail(`bundle: not signed: ${unsigned.join(", ")}. Give FIRMWARE= the CI release's files, or UNSIGNED=1 for a local test build.`);
const version = m.ferrite?.version; // "v0.9.11"
const bad = [];
for (const k of images) {
  const e = m[k];
  const data = readFileSync(join(dir, e.file));
  if (createHash("sha256").update(data).digest("hex") !== e.sha256) bad.push(`${e.file}: not the file the manifest lists`);
  let onDisk = "";
  try {
    onDisk = readFileSync(join(dir, `${e.file}.minisig`), "utf8");
  } catch {
    bad.push(`${e.file}.minisig: missing beside it`);
  }
  if (onDisk && onDisk !== e.minisig) bad.push(`${e.file}.minisig: differs from the manifest's`);
  const r = check(data, e.minisig);
  if (r.error) bad.push(`${e.file}: ${r.error}`);
  else if (version && !r.trusted.includes(`Ferrite ${version} `)) bad.push(`${e.file}: signed as "${r.trusted}", not Ferrite ${version}`);
}
// The update files (UPD-21, UPD-37): the standard release and each flavour's, signed with the release key as the
// installer requires, every file in them as their manifest lists, and signed as this release (the CI job's trusted
// comment, "Ferrite vX.Y.Z <commit>").
for (const [what, e] of [["ferrite", m.ferrite], ...Object.entries(m.flavours ?? {}).map(([s, f]) => [`flavour ${s}`, f])]) {
  if (!e?.file) continue;
  let data;
  try {
    data = readFileSync(join(dir, e.file));
  } catch {
    bad.push(`${e.file} (${what}): missing`);
    continue;
  }
  if (createHash("sha256").update(data).digest("hex") !== e.sha256) bad.push(`${e.file} (${what}): not the file the manifest lists`);
  const r = checkFfw(data, pub);
  if (r.error) bad.push(`${e.file} (${what}): ${r.error}`);
  else if (version && !r.trusted.includes(`Ferrite ${version} `)) bad.push(`${e.file} (${what}): signed as "${r.trusted}", not Ferrite ${version}`);
}
if (bad.length)
  fail(`bundle: the signatures don't hold:\n  ${bad.join("\n  ")}\nCopy each image and its .minisig together from the same CI release, and give FLAVOURS= the release's flavour files.`);
