// UPD-27: a release build bundles only a signed reader and restorer, and their signatures must verify. Console 0.9.5
// refuses an unsigned bundled image, so a build made with ../ferrite/target's local ones would break Install, backup
// and Back to stock for everyone (the 0.9.5 review, Nov 21, 2026). Console 0.9.11 shipped the release's images with
// 0.9.10's .minisig files beside them (left in ../ferrite/target): present, so the old check passed, but "Bad
// signature" at Install's backup for everyone (Dec 7, 2026). So each signature is now verified here, as Console
// does (core/src/signature.rs, its key read from there), and its trusted comment must name the bundled release's
// version. tools/desktop-build.sh runs this unless UNSIGNED=1; tools/release-files.mjs and the web release build too.
//   node tools/check-bundle.mjs public/firmware/manifest.json
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = process.argv[2];
const m = JSON.parse(readFileSync(manifestPath, "utf8"));
const dir = dirname(manifestPath);

// Ferrite's release key: the one Console checks with.
const KEY = /FERRITE_PUBLIC_KEY: &str = "([A-Za-z0-9+/=]+)"/.exec(readFileSync(join(here, "../core/src/signature.rs"), "utf8"))?.[1];
if (!KEY) fail("bundle: Ferrite's release key not found in core/src/signature.rs");
const pk = Buffer.from(KEY, "base64"); // "Ed", key id (8), Ed25519 key (32)
const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pk.subarray(10)]), format: "der", type: "spki" });

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

/** A minisign signature of `data`, checked against Ferrite's key: its trusted comment, or why it doesn't verify. */
function check(data, minisig) {
  const lines = minisig.split(/\r?\n/);
  const sig = Buffer.from(lines[1] ?? "", "base64"); // algorithm (2), key id (8), signature (64)
  const trusted = (lines[2] ?? "").replace(/^trusted comment: /, "");
  const global = Buffer.from(lines[3] ?? "", "base64");
  if (sig.length !== 74 || global.length !== 64 || !lines[2]?.startsWith("trusted comment: ")) return { error: "not a minisign signature" };
  if (!sig.subarray(2, 10).equals(pk.subarray(2, 10))) return { error: "signed with another key" };
  const alg = sig.subarray(0, 2).toString("latin1");
  const msg = alg === "ED" ? createHash("blake2b512").update(data).digest() : data;
  if (!verify(null, msg, key, sig.subarray(10))) return { error: "the signature doesn't match the file" };
  if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted, "utf8")]), key, global)) return { error: "the trusted comment was changed" };
  return { trusted };
}

const unsigned = ["reader", "restorer"].filter((k) => !m[k]?.minisig);
if (unsigned.length) fail(`bundle: not signed: ${unsigned.join(", ")}. Give FIRMWARE= the CI release's files, or UNSIGNED=1 for a local test build.`);
const version = m.ferrite?.version; // "v0.9.11"
const bad = [];
for (const k of ["reader", "restorer"]) {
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
if (bad.length)
  fail(`bundle: the signatures don't hold:\n  ${bad.join("\n  ")}\nCopy each image and its .minisig together from the same CI release.`);
