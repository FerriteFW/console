// The desktop app's packaging (`tauri build`) refuses when the Rust `tauri` crate and the `@tauri-apps/api` npm
// package differ in major.minor (Dec 10, 2026: a dependency update took the npm side to 2.13 with the crate at 2.12,
// and the 0.9.12 desktop build stopped at once). Both lock files must agree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);

function crate(name: string): string {
  const lock = readFileSync(new URL("Cargo.lock", root), "utf8");
  const m = lock.match(new RegExp(`\\[\\[package\\]\\]\\nname = "${name}"\\nversion = "([^"]+)"`));
  assert.ok(m, `Cargo.lock has ${name}`);
  return m![1];
}

function npm(name: string): string {
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"));
  const v = lock.packages[`node_modules/${name}`]?.version;
  assert.ok(v, `package-lock.json has ${name}`);
  return v;
}

const minor = (v: string) => v.split(".").slice(0, 2).join(".");

test("tauri: the crate and @tauri-apps/api share major.minor", () => {
  assert.equal(minor(npm("@tauri-apps/api")), minor(crate("tauri")));
});

test("tauri: the CLI matches the crate's major.minor", () => {
  assert.equal(minor(npm("@tauri-apps/cli")), minor(crate("tauri")));
});
