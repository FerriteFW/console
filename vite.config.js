import { defineConfig, loadEnv } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { viteSingleFile } from "vite-plugin-singlefile";

// Ferrite's fonts and logo are used from the ferrite checkout next to this one (../ferrite), not copied.
const ferrite = fileURLToPath(new URL("../ferrite", import.meta.url));
// Console's version (package.json), for the .ferrite codeplug's manifest.
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// public/'s runtime files (the bundled firmware, the fixed channel sets) for the single-file build, as
// "virtual:embedded": path -> base64. Opened from disk (file://) the page can't fetch them; appfetch.ts reads them
// from here instead. Every other build gets an empty map and fetches as usual.
function embedded(single, rm08) {
  const id = "virtual:embedded";
  return {
    name: "ferrite-embedded",
    resolveId: (x) => (x === id ? "\0" + id : null),
    load(x) {
      if (x !== "\0" + id) return null;
      const files = {};
      if (single) {
        for (const dir of ["firmware", "data"]) {
          const d = new URL(`./public/${dir}/`, import.meta.url);
          if (!existsSync(d)) continue;
          for (const f of readdirSync(d)) {
            if (dir === "firmware" && !keepFirmware(f, rm08)) continue;
            let b = readFileSync(new URL(f, d));
            if (dir === "firmware" && f === "manifest.json") b = Buffer.from(JSON.stringify(releaseManifest(JSON.parse(b.toString("utf8")), rm08), null, 1) + "\n");
            files[`${dir}/${f}`] = b.toString("base64");
          }
        }
      }
      return `export default ${JSON.stringify(files)};`;
    },
  };
}

// What each build carries of public/firmware (scripts/bundle-firmware.mjs: the Ferrite release and the reader).
// The downloads (the desktop app: --mode app; the single file: --mode single) keep the release; the website build
// (the default) drops it, and the flavours' (UPD-37), and keeps only the reader (the Install wizard's backup step), so the page offers a file to
// pick until it fetches the GitHub release.
function webFirmware(keep) {
  let outDir;
  return {
    name: "ferrite-web-firmware",
    apply: "build",
    configResolved: (c) => void (outDir = c.build.outDir),
    closeBundle() {
      if (keep) return;
      const dir = pathToFileURL(resolve(outDir, "firmware") + "/");
      const m = new URL("manifest.json", dir);
      if (!existsSync(m)) return;
      const manifest = JSON.parse(readFileSync(m, "utf8"));
      // the standard release and every flavour's (UPD-37): the website takes them all from the feed
      const releases = [manifest.ferrite, ...Object.values(manifest.flavours ?? {})].filter(Boolean);
      if (releases.length) {
        for (const r of releases) for (const f of [r.file, `${r.file}.minisig`]) rmSync(new URL(f, dir), { force: true });
        delete manifest.ferrite;
        delete manifest.flavours;
        writeFileSync(m, JSON.stringify(manifest, null, 1) + "\n");
      }
    },
  };
}

// The manifest's RM-08-only entries (scripts/bundle-firmware.mjs: its reader and restorer, .binX).
const RM08_ENTRIES = ["rm08_reader", "rm08_restorer"];
// public/firmware/tmp/ (a bench backup, a stock zip: never committed) goes in no build; a release build (not the RM-08
// tester build, rm08build.ts) carries none of the RM-08's files either: no .binX, no manifest entry for one.
// The single file embeds public/ through "virtual:embedded" (filtered the same way, keepFirmware); the others copy it
// and are cut here.
function firmwareFiles(rm08) {
  let outDir;
  return {
    name: "ferrite-firmware-files",
    apply: "build",
    configResolved: (c) => void (outDir = c.build.outDir),
    writeBundle() {
      const dir = resolve(outDir, "firmware");
      rmSync(resolve(dir, "tmp"), { recursive: true, force: true });
      if (rm08) return;
      for (const f of existsSync(dir) ? readdirSync(dir) : []) if (/\.binx(\.minisig)?$/i.test(f)) rmSync(resolve(dir, f), { force: true });
      const m = resolve(dir, "manifest.json");
      if (!existsSync(m)) return;
      writeFileSync(m, JSON.stringify(releaseManifest(JSON.parse(readFileSync(m, "utf8")), false), null, 1) + "\n");
    },
  };
}
/** The manifest a build carries: without the RM-08's entries unless `rm08`. */
function releaseManifest(manifest, rm08) {
  if (rm08) return manifest;
  const out = { ...manifest };
  for (const k of RM08_ENTRIES) delete out[k];
  return out;
}
/** public/firmware's files a build carries (the single file's embedded map): never tmp/, no .binX unless `rm08`. */
function keepFirmware(name, rm08) {
  return name !== "tmp" && (rm08 || !/\.binx(\.minisig)?$/i.test(name));
}

// A release build (not the RM-08 tester build, src/lib/rm08build.ts) without the RM-08: every use of its state (the
// wizard, its install, its panel) and its pages (the wizard, Install's and Firmware's RM-08 cards, its
// face and mirror) sits behind `if (RM08_BUILD)`, false there, but the bundler keeps a module that builds state when
// imported (the wizard reads sessionStorage). So in that build an import of one from outside the RM-08's own files
// gets an empty stand-in (its exports' names, each undefined), and the RM-08's wasm core (src/core-wasm/core-rm08.js,
// 2 MB, behind useCoreFor's `if (RM08_BUILD)`) a stub: the bundler would still emit a dead import()'s chunk.
const RM08_ENTRY = /\/src\/lib\/(rm08(panel|install|wizard|touch)\.svelte\.ts|components\/Rm08[^/]*\.svelte)$/;
const RM08_OWN = /\/src\/lib\/(rm08[^/]*\.ts|components\/Rm08[^/]*\.svelte)$/;
function rm08Off(rm08) {
  const core = "\0ferrite-no-rm08-core";
  const off = "\0ferrite-no-rm08:";
  return {
    name: "ferrite-rm08-off",
    enforce: "pre",
    apply: "build",
    async resolveId(x, importer, opts) {
      if (rm08) return null;
      if (/core-wasm\/core-rm08\.js$/.test(x)) return core;
      if (!/rm08|Rm08/.test(x) || !importer || RM08_OWN.test(importer.replaceAll("\\", "/"))) return null;
      const r = await this.resolve(x, importer, { ...opts, skipSelf: true });
      return r && RM08_ENTRY.test(r.id.replaceAll("\\", "/")) ? off + r.id : null;
    },
    load(x) {
      if (x === core) return `export default () => { throw new Error("This build has no RM-08 core."); };`;
      if (!x.startsWith(off)) return null;
      const file = x.slice(off.length);
      if (file.endsWith(".svelte")) return "export default undefined;";
      const names = [...readFileSync(file, "utf8").matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
      return names.map((n) => `export const ${n} = undefined;`).join("\n");
    },
  };
}

// `vite build --mode single` (npm run build:single): Console as one HTML file that runs opened from disk, everything
// inlined (scripts, styles, fonts, the wasm core, the firmware), in dist-single/.
// The RM-08 (src/lib/rm08build.ts) is in every build since 0.9.21. VITE_RM08=0 builds without it, the RM-08 coming
// soon, as releases before that were (`npm run e2e:public`).
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };
  const rm08 = env.VITE_RM08 !== "0";
  return {
    // Relative asset paths in the single file, so BASE_URL ("./") also prefixes the embedded paths appfetch.ts strips.
    base: mode === "single" ? "./" : "/",
    plugins: [
      svelte(),
      embedded(mode === "single", rm08),
      webFirmware(mode === "app" || mode === "single"),
      firmwareFiles(rm08),
      rm08Off(rm08),
      ...(mode === "single" ? [viteSingleFile()] : []),
    ],
    define: { __CONSOLE_VERSION__: JSON.stringify(pkg.version), __RM08__: JSON.stringify(rm08) },
    resolve: { alias: { "@ferrite": ferrite } },
    clearScreen: false,
    // Tauri's dev server convention: a fixed port the shell loads (src-tauri/tauri.conf.json devUrl).
    // test reports and builds written beside the sources must not reload an open Console mid-job (a backup lost, Dec 15, 2026)
    server: { port: 1420, strictPort: true, fs: { allow: [".", ferrite] }, watch: { ignored: ["**/playwright-report/**", "**/test-results/**", "**/dist/**", "**/console-shots/**", "**/target/**"] } },
    build: {
      ...(mode === "single"
        ? { target: "es2022", outDir: "dist-single", assetsInlineLimit: 100_000_000, copyPublicDir: false }
        : { target: "es2022", assetsInlineLimit: 0 }),
      // An import with no matching export is only a warning to the bundler, which then writes `void 0` in its place:
      // the build ends here instead. (Linux 0.8.5 bundled a stale wasm core and failed at run time with
      // "(void 0) is not a function" when connecting to a radio on another protocol.)
      rolldownOptions: {
        onLog(level, log, handler) {
          // handler("error", log) only prints it (rolldown 1.0): throw
          if (log.code === "IMPORT_IS_UNDEFINED" || log.code === "MISSING_EXPORT") throw new Error(`${log.code}: ${log.message}`);
          else handler(level, log);
        },
      },
    },
  };
});
