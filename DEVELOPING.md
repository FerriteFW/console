# Developing Ferrite Console

For people who want to build Console, change it or read the code. Using it: [README.md](README.md).

Console is Svelte 5 (Vite) over a Rust core compiled to WebAssembly, in a Tauri 2 desktop shell. The core reuses Ferrite's own code, so Console checks edits and speaks the link protocol exactly as the radio does.

## Set up

- Node 22.18+ (`.node-version`), npm, Rust via rustup (`rust-toolchain.toml` pins it) and [just](https://just.systems).
- `just setup`, then `just --list` for the everyday commands. `just doctor` checks the versions.
- Setup clones Ferrite beside this checkout (`../ferrite`) at the release with Console's version when it isn't there:
  Console builds Ferrite's crates from it. An existing `../ferrite` is used as it is.
- Without a Ferrite build in `../ferrite/target`, setup downloads that release's `.ffw`, reader and restorer into
  `target/firmware/` for the desktop builds.
- Optional: `.env` (from `.env.example`) for `just remote RECIPE` on another machine.

## Run

```sh
npm run dev           # http://localhost:1420 in Chrome or Edge
npm run tauri dev     # the desktop app
npm run build         # the web build in dist/
```

- `?demo` connects a demo radio; `?demo&press=MENU,DOWN` presses keys; `?theme=light` picks the theme.
- `?demo=rm08` connects the demo radio as an RM-08 (its landscape screen, front panel and mic, supply volts).
- The demo radio, the Bridge button and the readback harness are in dev builds only (`npm run dev`, `npm run build:dev`), never in a release.

## Test

```sh
npm test            # the core's Rust tests, then the Node unit tests
npm run e2e         # build, then end-to-end tests on headless simulators through the bridge
npm run e2e:run     # the same without the build
```

- On a radio: `FERRITE_E2E_SERIAL=/dev/cu.usbserial-114220 FERRITE_E2E_CHANNEL=999 npm run e2e`. The write tests rename that channel and put it back.
- `npm run test:rm08`: the core's radio table, keys, demo and HELLO tests against Ferrite's crates built for the RM-08.
- `FERRITE_E2E_VERBOSE=1` shows the simulator and bridge. Screenshots land in `test-results/shots/`.
- Checks by hand on a radio: [docs/TESTING.md](docs/TESTING.md).

## Desktop builds

For your own machine:

```sh
npm run bundle-firmware   # the Ferrite build to put in the app: ../ferrite/target's (tools/mkbtf.sh tx and reader there first)
npm run tauri build       # the app for this system, in target/release/bundle/
```

- To bundle a downloaded release instead: `npm run bundle-firmware -- ferrite-0.8.0.ffw ferrite-reader.btf` (the reader's `.minisig` beside it).
- Flavours (UPD-37; Ferrite XL first): each is its own `.ffw` whose entries say `"ui": "<slug>"`. `bundle-firmware`
  bundles Ferrite's `target/ferrite-xl-tx.ffw` when it is there (`FLAVOURS="a.ffw b.ffw"` names others) and lists
  each under the manifest's `flavours` by its slug, with the radios its file is for (`models`). A new flavour needs
  only its name and line in `src/lib/flavours.ts` (`FLAVOURS`); an unknown slug shows as itself.
- Linux needs Tauri's packages too: on Fedora `sudo dnf install webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel librsvg2-devel dbus-devel systemd-devel`; on Debian and Ubuntu `sudo apt install libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libdbus-1-dev libudev-dev`.

The release builds, all three systems (maintainers):

```sh
FIRMWARE="RELEASE.ffw READER.btf RESTORER.btf" tools/desktop-build.sh mac                      # the .app and .dmg, on a Mac: one universal app (Apple silicon and Intel; once: rustup target add x86_64-apple-darwin)
FIRMWARE="RELEASE.ffw READER.btf RESTORER.btf" tools/desktop-build.sh all --host USER@HOST     # Linux and Windows, in Docker on a Linux build box
FIRMWARE="RELEASE.ffw READER.btf RESTORER.btf" tools/desktop-build.sh release --host USER@HOST # all three at once: the Mac app here, the other two there
```

- `all` builds the web front end once, then Linux and Windows side by side. `release` runs that on the build box while the Mac builds here; the build box's log goes to `target/desktop-remote.log`.

- `FIRMWARE` names the Ferrite release to build in (its signed `.ffw` and the signed reader, `.minisig` beside it). Without it, `../ferrite/target`'s local build goes in.
- The build box is reached over ssh and needs Docker: `--host`, or `FERRITE_XEON`, or else an ssh host named `xeon`.
- It first checks `public/THIRD-PARTY-LICENSES.md` (About's third-party licences) against what the app links; after a dependency change run `python3 tools/thirdparty.py` and commit the file.
- Updates (UPD-25, UPD-26; on since 0.9.0, `UPDATES_ON` in `src/lib/updates.svelte.ts`). A release build signs
  Console's update bundles (the macOS `.app.tar.gz`, the Linux AppImage) with the updater key: the file
  `~/.tauri/ferrite-console-updater.key`, its password in the keychain (`ferrite-console-updater`); never the firmware
  key. `UNSIGNED=1`, or no key on the Mac, builds without them. The public key is in `tauri.conf.json`.
- Releases: after `mac` and `all`, `node tools/release-files.mjs --ffw ferrite-X.Y.Z.ffw` writes `target/desktop/release/`:
  the installers under their release names, the update bundle, Tauri's `latest.json` (attach all of them to the
  GitHub release: the updater reads `releases/latest/download/latest.json`), and `feed.json` with the `.ffw`: these
  two go on ferritefw.dev as `releases/latest.json` and `releases/ferrite-X.Y.Z.ffw` (the website repo's
  `src/releases/`), where `FEED` points. Windows' portable `.exe` doesn't update itself: it links to the download.
  `feed.json` also carries the last 5 Ferrite releases' notes (UPD-25.2), the Ferrite part of the docs repo's
  `release-notes/X.Y.Z.md` (`--notes DIR`, default `../docs/release-notes`): write the release's notes first.
  Each flavour's file: `--flavour xl=ferrite-xl-tx.ffw` (repeatable): it goes beside the release as
  `ferrite-xl-X.Y.Z.ffw` (upload it to the site's `src/releases/` too) and into the feed's `ferrite.flavours`.
- Out: `target/desktop/`. A release ships the `.dmg`, the `.AppImage` and the Windows portable `.exe` and `setup.exe` (NSIS; it installs the WebView2 runtime when the PC lacks it, `bundle.windows.webviewInstallMode`, console#231).
- The Mac build is signed with the team's Developer ID and notarized: it needs the "Developer ID Application" certificate in the keychain and the notarization profile `FerriteConsole` (`xcrun notarytool store-credentials FerriteConsole --team-id TEAM --apple-id APPLE_ID`, once). `UNSIGNED=1` builds without. The Linux and Windows builds aren't signed.

## The RM-08 over USB

Console builds against `../ferrite` (Ferrite's main, with the RM-08 and the UI layers: ferrite#667). The RM-08's
simulator is that checkout's `target/rm08` build (`just sim rm08` there, or `cargo build -p ferrite-sim --features
radio-rm08 --target-dir target/rm08`). Another Ferrite checkout: `FERRITE_DIR` (relative to this one) for the e2e
tests' simulator, `tools/ffw.py`, `bundle-firmware` and the fonts, and `Cargo.toml`'s paths.

The RM-08 talks over USB HID with stock's identity (2E3C:5745, 64-byte reports, ID 0xF0, CRC-16/XMODEM; Ferrite's
`drivers/at32-usbd`, which the core reuses by path). The link's bytes ride in its CONSOLE reports, so the link code
runs over it unchanged (transport kind `"usb"`).

| Part | Where |
| --- | --- |
| Framing, handshake, console pipe | `core/src/usbhid.rs`; `src/lib/transport/hidpipe.ts` |
| The update (`'U'`, then the `.binX` through Radtel's bootloader), the stock settings backup | `core/src/rm08stock.rs`, `core/src/binx.rs`; `src/lib/rm08usb.ts` |
| Browser | `src/lib/transport/webhid.ts` (WebHID: Chrome and Edge, https or localhost) |
| Desktop | `src-tauri/src/hid.rs` (hidapi; the shell moves whole reports, the protocol stays in the webview) |
| Without a radio | `tools/bridge.py --fake-rm08 127.0.0.1:PORT` (a fake RM-08, `tools/fakerm08.py`, in front of `ferrite-sim --term-tcp PORT`); `--fake-rm08-mode stock` for the backup |
| On a radio, from scripts | `tools/bridge.py --hid` (needs `pip install hid`) |
| Through a Ferrite Touch panel (the RM-08's remote head) | `src/lib/rm08touch.ts`, `rm08touch.svelte.ts`, `components/Rm08Touch.svelte`; desktop: `src-tauri/src/touch.rs` |
| A fake panel | `tools/bridge.py --fake-rm08 127.0.0.1:PORT --touch CODE` (`--touch-no-radio`); `tests/e2e/touch.spec.ts` |

- The bridge's "hid" target carries whole 64-byte reports per WebSocket frame, not the decoded bytes, so Console's
  own framing runs in the tests too.
- Connecting: "USB (RM-08)" in the welcome and "Connect with USB" in the bar, where WebHID or the desktop app's hidapi
  is. A USB connection is an RM-08 (its core and model before HELLO, and after it when HELLO has no model byte).
- Ferrite answers: the usual pages. Stock answers (ACK without `FERRITE`; Console lets it go from CPS mode at once),
  or nothing does (its bootloader): `radio.usbFound`, and the welcome points to the Firmware page.
- The Firmware page on an RM-08 (`Rm08Firmware.svelte`, `rm08panel.svelte.ts`): on stock, the settings backup, then
  Ferrite's `.binX`; on Ferrite or in the bootloader, the update with any RM-08 `.binX` (Ferrite's, or Radtel's own to
  go back to stock: Console ships none). The supply guard reads Ferrite's volts; stock and the bootloader can't say,
  so the owner confirms. After the update Console connects again by itself. With Ferrite running it also takes the
  update file (`.ffw`, format 2: the RM-08's entry and its SPI parts; language packs aren't offered yet, so none is
  written: the core plans one, `rm08install.chooseLanguage`).
- Install and Back to stock on an RM-08 (`Rm08Install.svelte`, `Rm08Restore.svelte`, `rm08install.svelte.ts`,
  `core/src/rm08install.rs`; BACKUP-16, UPD-34): the RT-950 Pro's flow over USB. The whole-chip backup through the
  reader `.binX` (`mdump` of the MCU's 960 KB, each 64 KB twice; `fdumpz` of the SPI flash and `flashcrc`), saved as one
  `.fbin` (`spi.bin`, `mcu.bin`); then the update file's RM-08 entry (its `.binX` through the bootloader, its parts
  once Ferrite answers, the stamp); an earlier install's data erased first with the restorer. Back to stock: the
  restorer `.binX`, `STOCK_RESTORE` from the backup, `FINISH` into the bootloader, then stock's app with its icons
  (`binx::stock_binx`: Radtel's `.binX` and the backup's MCU dump). Each bootloader `FINISH` and the stamp switch the
  RM-08 off: Console asks the owner to press the power key and finds it again on USB. Every wait for the radio is one
  loop (`waitLoop`: each pass's reason in the debug file, a time limit, Cancel); after the restorer's FINISH Console
  waits for the old device to leave USB and takes only a device that answers as the bootloader (`bootloaderBack`).
  Back to stock's progress ("written", "stock-in") and install's "Ferrite is in" survive a restart (localStorage). The reader and restorer come
  from `public/firmware` (`bundle-firmware`: `rm08_reader`, `rm08_restorer`) or Advanced.
- The fake RM-08 (`tools/fakerm08.py`) runs what its bootloader took: the reader (fakeboot's reader, the MCU's flash
  from `--fake-rm08-state`'s stock image and icons), the restorer (STOCK_RESTORE on layout 3's WRITABLE), a stock
  image, or Ferrite (the simulator); it stays off for the state's `power_off_ms`. For the waits' tests: `<state>.stayoff`
  (stays off), `<state>.bootgone` (the bootloader never comes on USB), `finish_linger_ms` (the restorer's old device
  answers on after FINISH) and `stamp_restart_lag_ms`. `tests/e2e/rm08-install.spec.ts`
  makes its files with `tests/e2e/rm08files.py` (Ferrite's packer for the update file; nothing of Radtel's).
- The e2e tests (`tests/e2e/usb.spec.ts`) use `FERRITE_E2E_RM08_SIM` (a `ferrite-sim` built with
  `--features radio-rm08`, e.g. `cargo build -p ferrite-sim --features radio-rm08 --target-dir /tmp/sim-rm08` in
  `../ferrite`), else `../ferrite/target-rm08/debug/ferrite-sim`, else the RT-950's simulator.
- Ferrite Touch (RM-08 tester build only): the panel is the radio's USB host and relays its reports at
  `ws://HOST/bridge?token=CODE` (tools/bridge.py's "hid" protocol). "Ferrite Touch" in the bar, the welcome and the
  RM-08 wizard opens a dialog for the address (default `rm08head.local`) and access code, kept in local storage; the
  code goes only into the relay's URL, never into a message or the debug log. The desktop app opens the socket in the
  shell (`touch.rs`, tungstenite; its page is a secure origin on macOS and Linux, where ws:// is mixed content) and
  lists the panels mDNS finds (`touch_find`, mdns-sd: `_http._tcp` named "RM-08 remote head", or `_rm08head._tcp`,
  preferred for the same host, whose TXT `bridge=`, `token=` and `radio=` give the relay's path and the list's line,
  "RM-08 remote head · Ferrite · code needed"). A
  browser has no mDNS, and only a Console on localhost may open it (the panel's Origin rule; an https page can't open
  ws:// at all): the dialog says so. Against a relay from Rust: `FERRITE_TOUCH_URL=ws://... cargo test -p
  ferrite-console-app -- --ignored touch`.
- The radio pick (`src/lib/radios.ts`, `radiopick.svelte.ts`, `components/RadioGrid.svelte`, `RadioPick.svelte`):
  picked once, on the welcome or the first page that asks, kept in local storage (`ferrite-console-radio`); a
  connected radio wins and becomes the kept pick; Install, Update and Back to stock open on its header ("Other
  radio" brings the cards back), and never show the pick while their job runs. The e2e config keeps the RT-950 Pro
  (`storageState`); `noPick` (helpers.ts) starts without one. Each radio is a card with Console's drawing of it, its real
  home screen inside (`src/assets/radios/*.svg`, made by `node scripts/radio-pictures.mjs [ferrite checkout]` from
  `sim/golden`). A release build shows the RM-08 locked, "Coming soon" (`src/lib/comingsoon.ts`), and a radio that
  answers as one gets only "RM-08 support is coming soon in Console."; `npm run check:release` wants exactly those
  texts there and no other RM-08 entry point. `npm run e2e:public` (`VITE_DEV_TOOLS=1 VITE_RM08=0`, into
  `target/e2e-public/`) runs `tests/e2e/public.spec.ts` against that build.
- Linux: the user needs access to `/dev/hidraw*` for 2E3C:5745, in Chrome as in the app: copy
  `tools/desktop/linux/70-ferrite-rm08.rules` to `/etc/udev/rules.d/`, `sudo udevadm control --reload && sudo udevadm
  trigger`, and plug the radio in again. Building the app needs libudev (`libudev-dev`, `systemd-devel`).
- Windows and macOS need nothing installed (the HID class driver; IOHIDManager).

## Layout

| Path | What |
| --- | --- |
| `core/` | The Rust core: link sessions, records, the write plan and its checks, CHIRP CSV, the channel library |
| `wasm/` | The core for the browser (`npm run wasm` builds it into `src/core-wasm/`: `core.js` for the RT-950 Pro, `core-rm08.js` for the RM-08, Ferrite's crates being built for one radio; `src/lib/core.ts` loads the one HELLO names) |
| `src/` | The UI: one Svelte file per page in `src/lib/pages/` |
| `src-tauri/` | The desktop shell: native cable, Bluetooth and the RM-08's USB HID; the protocol stays in the webview |
| `public/data/` | The fixed channel sets; the rest comes from data.ferritefw.dev ([tools/library/README.md](tools/library/README.md)) |
| `scripts/` | The wasm and font builds, and `bundle-firmware.mjs` (the Ferrite release built into the app) |
| `tools/` | `bridge.py` (a WebSocket to a serial port, an RM-08's USB or the simulator), `fakeboot.py` (a fake stock bootloader), `fakerm08.py` (a fake RM-08 on USB), the desktop builds |
| `tests/` | Node unit tests and Playwright end-to-end tests |

## Not done yet

- Signed and notarized desktop builds, and the self-updater.
- Channel positions and drag to reorder; a virtual table for very long channel lists.

## More

- [docs/DECISIONS.md](docs/DECISIONS.md): design decisions.
- The `.ferrite` file format: `docs/dev/codeplug-format.md` in the docs repo.
