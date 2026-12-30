#!/usr/bin/env python3
"""The RM-08 e2e tests' files (tests/e2e/rm08-install.spec.ts), written into OUT_DIR, nothing of Radtel's or a radio's:

- update.ffw: a ferrite-update-2 file (unsigned) by Ferrite's own packer and its tests' radios (FERRITE_DIR's
  tools/ffw.py and test_ffw.py): both radios, shared parts, two language packs (de, fr);
- reader.binX / restorer.binX: small RM-08 images carrying the reader's help text (fdump, fdumpz) and the
  restorer's mark, as the fake RM-08 (tools/fakerm08.py) tells them apart;
- stock.binX: the tests' stand-in for Radtel's app (fakerm08.STOCK_MARK, 256 KB), and icons.bin (what lies past it);
- chip.bin (4 MB: calibration, stock data, the bootloader's fonts' place) and chip-ferrite.bin (the same with an
  earlier Ferrite install's layout header: the clean install's erase);
- state.json / state-ferrite.json / state-stall.json / state-stamp.json / state-linger.json / state-resume.json / state-keysoff.json / state-keyscancel.json for the bridge's --fake-rm08-state;
- rm08py.fbin: that radio's backup as Ferrite's tools/rm08.py writes it (dump-spi and dump-mcu into one .fbin).

    FERRITE_DIR=../wt-ffw python3 tests/e2e/rm08files.py OUT_DIR
"""
import json
import os
import struct
import sys
import re
import zlib

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(here, "..", "..", "tools"))
ferrite = os.environ.get("FERRITE_DIR") or os.path.join(here, "..", "..", "..", "ferrite")
if not os.path.isabs(ferrite):
    ferrite = os.path.join(here, "..", "..", ferrite)
sys.path.insert(0, os.path.join(ferrite, "tools"))
import fakerm08  # noqa: E402
import test_ffw  # noqa: E402

out = sys.argv[1]
os.makedirs(out, exist_ok=True)


def put(name, b):
    with open(os.path.join(out, name), "wb") as f:
        f.write(b)


def binx_of(flat):
    """binx.pack's: padded with at least 1 KB of 0xFF to whole packets, coded."""
    n = len(flat) + 1024
    n += (-n) % 56
    return fakerm08.crypt(flat + b"\xff" * (n - len(flat)))


def image(n, text, pattern=0x3C):
    img = bytearray((i * 7 + pattern) & 0xFF for i in range(n))
    struct.pack_into("<II", img, 0, 0x20018000, 0x08004000 + 0x401)
    for off in (0x3E0, 0x7E0):
        img[off:off + 12] = b"C8000       "
    img[0x1000:0x1000 + len(text)] = text
    img[-1] = 0x42
    return bytes(img)


def ferrite_version():
    """The workspace's version (Cargo.toml), which the simulator's HELLO says: the update file names the same one, as a
    release does (UPD-22: Console writes parts only into the build they came with)."""
    with open(os.path.join(ferrite, "Cargo.toml")) as f:
        for line in f:
            m = re.match(r'\s*version\s*=\s*"([^"]+)"', line)
            if m:
                return m.group(1)
    return "0.9.0"


data, _ = test_ffw.make2(sign=False, edit=lambda m: m.__setitem__("version", ferrite_version()))
put("update.ffw", data)
put("reader.binX", binx_of(image(0x2000, b"help\r\nfdump <addr> <len> [baud]\r\nfdumpz <addr> <len> [baud]\r\n")))
put("restorer.binX", binx_of(image(0x2000, b"Ferrite restorer: BACK13 UFERRITE")))
stock = bytearray(image(0x40000, fakerm08.STOCK_MARK + b" V0.14", pattern=0x11))
# The SSB patch can't be in the tests' files (Ferrite never ships it): FERRITE_SSB_FROM names the owner's own stock
# .BTF, flat image or MCU dump, and the stand-in then carries that file's patch where Radtel's RM-08 app has it.
ssb_from = os.environ.get("FERRITE_SSB_FROM")
if ssb_from:
    import ssbpatch  # noqa: E402
    patch = ssbpatch.extract(ssb_from)
    stock[0x2BCCC - 0x4000:0x2BCCC - 0x4000 + len(patch)] = patch
put("stock.binX", binx_of(bytes(stock)))
put("icons.bin", bytes((i * 13) & 0xFF for i in range(0x4000)))


def hex_of(flat, base=0x08004000):
    """Stock V0.16's form: the image as Intel HEX text (16-byte records, extended addresses, CRLF), 0xFF after the
    end record to a whole packet, the whole file coded the same way."""
    rec = lambda kind, addr, data: ":%s\r\n" % bytes([len(data), addr >> 8, addr & 0xFF, kind, *data,
                                                      -(len(data) + (addr >> 8) + (addr & 0xFF) + kind + sum(data)) & 0xFF]).hex().upper()
    out, seg = [], None
    for i in range(0, len(flat), 16):
        at = base + i
        if at >> 16 != seg:
            seg = at >> 16
            out.append(rec(4, 0, seg.to_bytes(2, "big")))
        out.append(rec(0, at & 0xFFFF, flat[i:i + 16]))
    t = ("".join(out) + ":00000001FF\r\n").encode()
    t += b"\xff" * ((-len(t)) % 56)
    return fakerm08.crypt(t)


# stock V0.16 as Radtel ships it (Dec 2026): Intel HEX, and its own icons from 0x08080000 (none from the backup)
v016 = bytearray(image(0x0A_3FCC, fakerm08.STOCK_MARK + b" V0.16", pattern=0x22))
v016[0x0808_0000 - 0x0800_4000:0x0808_0000 - 0x0800_4000 + 16] = b"V016 icons here!"
put("stock-v016.binX", hex_of(bytes(v016)))

chip = bytearray(b"\xff" * (4 << 20))
chip[0x0000:0x2000] = bytes((i * 5 + 1) & 0xFF for i in range(0x2000))          # stock's settings
chip[0xF000:0x10000] = bytes((i * 3 + 7) & 0xFF for i in range(0x1000))         # calibration
chip[0x10000:0x30000] = (b"CH 042 145.4950 FM stock " * 0x2000)[:0x20000]        # stock's channels
chip[0xE0000:0xE8000] = bytes((i * 11) & 0xFF for i in range(0x8000))           # the bootloader's fonts
chip[0x200000:0x210000] = bytes((i * 17 + 3) & 0xFF for i in range(0x10000))    # voice prompts
put("chip.bin", bytes(chip))
# An earlier Ferrite install's layout header (ferrite-store: "FRRT", version 3, the CRC over 16 bytes with 6..10 as
# 0xFF): Install erases that install's own data first.
h = bytearray(b"\xff" * 20)
h[0:4] = b"FRRT"
h[4:6] = struct.pack("<H", 3)
h[10:16] = b"\x00" * 6
body = bytearray(h[:16])
body[6:10] = b"\xff" * 4
h[16:20] = struct.pack("<I", zlib.crc32(bytes(body)))
ferrite_chip = bytearray(chip)
ferrite_chip[0:20] = h
ferrite_chip[0x10000:0x11000] = b"\x5a" * 0x1000
put("chip-ferrite.bin", bytes(ferrite_chip))
put("chip-ssb.bin", bytes(chip))  # Add SSB on a radio already on Ferrite, from two kinds of file
put("chip-ssb2.bin", bytes(chip))
put("chip-stall.bin", bytes(chip))  # the cancelled wait's test: a stock radio of its own
put("chip-stamp.bin", bytes(chip))  # the stamp's late restart: a radio of its own
put("chip-v016.bin", bytes(chip))  # Back to stock with stock V0.16 (HEX, its own icons)
put("chip-linger.bin", bytes(chip))  # Back to stock with the restorer's device lingering after FINISH
put("chip-resume.bin", bytes(chip))  # Back to stock cancelled, Console restarted, finished
put("chip-keysoff.bin", bytes(chip))  # Install from stock: stock's switched-off device's open never settles (console#247)
put("chip-keyscancel.bin", bytes(chip))  # the same, the wait cancelled

for name, c, rchip in (("state.json", "chip.bin", "scrambled"), ("state-ferrite.json", "chip-ferrite.bin", "as_is"),
                        ("state-ssb.json", "chip-ssb.bin", "scrambled"),
                        ("state-ssb2.json", "chip-ssb2.bin", "scrambled"), ("state-stall.json", "chip-stall.bin", "scrambled"), ("state-stamp.json", "chip-stamp.bin", "scrambled"),
                        ("state-linger.json", "chip-linger.bin", "scrambled"), ("state-v016.json", "chip-v016.bin", "scrambled"), ("state-resume.json", "chip-resume.bin", "scrambled"),
                        ("state-keysoff.json", "chip-keysoff.bin", "scrambled"), ("state-keyscancel.json", "chip-keyscancel.bin", "scrambled")):
    with open(os.path.join(out, name), "w") as f:
        st = {"flash": os.path.join(out, c), "stock": os.path.join(out, "stock.binX"), "icons": os.path.join(out, "icons.bin"),
              "power_off_ms": 1500, "restorer_chip": rchip, "uid": "3F2A91C07D44012389ABCDEF"}
        if name == "state-stamp.json":
            st["stamp_restart_lag_ms"] = 1500  # Ferrite answers on after the stamp, then restarts (the bridge's fake)
        if name == "state-linger.json":
            st["finish_linger_ms"] = 4000  # the restorer's device answers the handshake on after FINISH (Windows)
        if name in ("state-keysoff.json", "state-keyscancel.json"):
            st["keys_off_ms"] = 12000  # EXIT + BAND: off USB for 12 s, each open meanwhile never settling (the test's page)
        json.dump(st, f)
# The same radio's backup as Ferrite's tools/rm08.py writes it (dump-spi / dump-mcu into one .fbin): Console reads it
import rm08  # noqa: E402
fake = fakerm08.FakeRM08(None, None, state_path=os.path.join(out, "state.json"))
rm08.write_fbin(os.path.join(out, "rm08py.fbin"), spi=bytes(chip), mcu=bytes(fake.mcu),
                uid=rm08.uid_from_sys(b"uid 3F2A91C07D44012389ABCDEF"), chip="Zbit 5E4016, 4096 KB")
print(out)
