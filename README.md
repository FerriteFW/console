# Ferrite Console

<a href="https://discord.gg/fYygBVD2Kx"><img alt="Discord: chat with us" src="https://img.shields.io/badge/Discord-chat%20with%20us-5865F2?logo=discord&logoColor=white"></a>
<a href="https://buymeacoffee.com/infamy"><img alt="Buy me a coffee" src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black"></a>

The companion app for [Ferrite](https://github.com/FerriteFW/ferrite), the free firmware for the [Radtel RT-950 Pro](https://www.radtels.com/products/radtel-rt-950-pro-27mhz-tx-rx-10w-walkie-talkie-am-fm-usb-lsb-cw-receive-gps-aprs-wireless-bluetooth-phone-programming-noaa-two-way-radio?ref=FERRITEFW&variant=44669996794064) (affiliate link: buying through it supports Ferrite at no extra cost to you).

> **Status: 0.9, the first public release,** released together with Ferrite 0.9.

## Start here

1. **Download** from the [Releases page](https://github.com/FerriteFW/console/releases):
   - **macOS** (Apple silicon and Intel): the `.dmg`, signed and notarized.
   - **Linux:** the `.AppImage`. Make it executable (`chmod +x`), then run it. For the cable, your user needs to be in the `dialout` group.
   - **Windows 10 and 11:** the portable `.exe` (no installer: run it from anywhere), or the `setup.exe` installer. Console needs Microsoft's WebView2 runtime, which Windows ships but debloat scripts that remove Edge, LTSC editions and some managed PCs lack: the installer fetches it when it's missing, and the portable `.exe` says so and links to [Microsoft's download](https://developer.microsoft.com/microsoft-edge/webview2/). Or use the [web Console](https://console.ferritefw.dev) in Chrome or Edge.
2. **Connect** the radio by its programming cable, or by Bluetooth once Ferrite is on it.
3. **Install Ferrite** from the Install page. It backs up the whole radio first, then installs the Ferrite release built into the app.

Help: the [Ferrite Discord](https://discord.gg/fYygBVD2Kx). Bugs: [GitHub issues](https://github.com/FerriteFW/ferrite/issues).

Donations aren't expected, and Console and Ferrite stay free either way. If you want to [buy a coffee](https://buymeacoffee.com/infamy) anyway, thank you.

## What it does

- **Install and go back:** a whole-radio backup, Ferrite installed, and Back to stock from your backup.
- **Update:** a newer Ferrite onto a radio already running it. Releases are signed, and Console refuses one that doesn't verify.
- **Channels and zones:** read, edit, write, with a backup and a list of changes first. CHIRP CSV import and export.
- **Add channels:** fixed sets (FRS, GMRS, marine, weather, airband and more), repeaters, airports and licensed sites near you, on a map.
- **Settings:** every menu setting by its number and name.
- **Live view:** the radio's screen and keys on the computer. Listen to and record what the radio hears (cable).
- **APRS:** messages, stations heard, a map and the APRS settings.
- **Satellites:** pick the FM satellites to put on the radio, which predicts their passes itself.
- **Files:** one `.ferrite` file holds channels, zones, settings, APRS settings and contacts.

Console never keys the radio and never writes its calibration.

## For developers

Building, testing and the code's layout: [DEVELOPING.md](DEVELOPING.md).

## Contributing

Issues are what help most: bugs, ideas, design suggestions and fixes. We'd rather have an issue than an AI-generated pull request: [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE.md), copyright 2026 Alex Harvey: free for any noncommercial use. The names "Ferrite Console" and "Ferrite" and the logo are for FerriteFW's own releases: a changed build takes another name ([TRADEMARKS.md](https://github.com/FerriteFW/ferrite/blob/main/TRADEMARKS.md)).
