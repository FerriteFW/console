#!/usr/bin/env python3
"""A fake Radtel RM-08 on USB, for tools/bridge.py --fake-rm08: the radio's side of Radtel's 64-byte HID reports
(report ID 0xF0, len, cmd, arg big-endian, data, CRC-16/XMODEM big-endian; Ferrite's drivers/at32-usbd), so Console
can drive "an RM-08 over USB" with no hardware.

Its modes (the radio's firmware at the moment):
- "ferrite": Ferrite's image. HANDSHAKE (0x01) "PROGRAMC8000U" -> ACK + "FERRITE"; CONSOLE ('c') reports carry the
  link's bytes, which go to the simulator's TCP cable (ferrite-sim --term-tcp PORT; built with --features
  radio-rm08 for the RM-08's own UI, any build for the link); the simulator's bytes come back in 'c' reports of at
  most 57, `arg` counting them. 'U' -> ACK, then the bootloader (as Ferrite does, CONSOLE-RM08.md 3); anything else
  0xE3; a bad report 0xE4.
- "stock": V0.14's app: the handshake (ACK, no data) into CPS mode, 0x02 version, 'F' session, 'R' 32 bytes of a
  made-up settings flash (the nine RAM windows answered from "RAM"), 'E', 'U' -> the bootloader. Nothing else.
- "bootloader": Radtel's, as its flasher knows it: silent to "PROGRAMC8000U"; 0x01 "BOOTLOADER", 0x04 count, 0x03
  packets of 56, 0x45 finish. The packets go into the fake's MCU flash at 0x08004000, and what starts next is what
  they are (decoded): the reader image (its help's `fdump`) -> "reader", the restorer (its mark) -> "restorer", an
  image carrying STOCK_MARK (the tests' stand-in for Radtel's app) -> "stock", anything else -> "ferrite". FINISH
  switches the RM-08 off (its reset drops the power hold): the device goes, and stays silent for the state's
  "power_off_ms" (the owner pressing the power key).
- "reader": the reader image over USB (BACKUP-16.1): the handshake as Ferrite's, its console in 'c' reports
  (fakeboot.py's FakeReader: `help`, `sys` with 960 KB of MCU flash, `flash`, `fdump`/`fdumpz` of the state's
  "flash" chip, `flashcrc`, and `mdump` of any of the fake's MCU flash); 'U' -> the bootloader.
- "restorer": the restorer image (BACKUP-16.2): STOCK_RESTORE over the same pipe (fakeboot.py's FakeRestore, on layout
  3's WRITABLE, never calibration, the bootloader's fonts or the update area) on the state's chip ("restorer_chip":
  "scrambled", the default: Ferrite's ranges changed, as after using Ferrite; "as_is": the chip as it is); FINISH ->
  the bootloader with no reset (the device goes and comes back as the bootloader at once; with the state's
  "finish_linger_ms" the old device stays that long first, answering the handshake and nothing else, as the
  outgoing device on Windows did). Results in the state's `.restore.json`.

The state (`--fake-rm08-state STATE.json` on the bridge, read when the fake starts): "flash" (the SPI chip, 4 MB),
"stock" (a .binX whose image is the MCU's app to start with: the tests' stand-in for Radtel's), "icons" (a file
put at 0x08080000, past stock's app: what no .binX carries), "power_off_ms", "restorer_chip", "finish_linger_ms",
"keys_off_ms" (EXIT + BAND: the owner switches stock off and the device is off USB that long before the bootloader
comes; Console's e2e tests make an open meanwhile never settle, as stock's switched-off device's did on Windows).
While "<STATE>.stayoff" exists a radio switched off stays off; while "<STATE>.bootgone" exists the bootloader's device
never comes on USB (the bridge refuses to open it: a wait that doesn't end). The fake appends what it flashed and how it went to STATE's
`.rm08.json`. It never touches a real device. Python 3 standard library only.

    python3 tools/fakerm08.py --self-test
"""
import hashlib
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fakeboot  # noqa: E402

REPORT_LEN, REPORT_ID, MAX_DATA = 64, 0xF0, 57
ACK, E_HANDSHAKE, E_DATA, E_ADDRESS, E_WRITE = 0x06, 0xE1, 0xE2, 0xE3, 0xE4
HANDSHAKE, CPS_VERSION, CPS_SESSION, CPS_READ, CPS_END, CPS_TO_BOOT = 0x01, 0x02, ord("F"), ord("R"), ord("E"), ord("U")
BL_DATA, BL_COUNT, BL_FINISH = 0x03, 0x04, 0x45
CONSOLE = ord("c")
APP_HELLO, BOOT_HELLO, FERRITE_HELLO = b"PROGRAMC8000U", b"BOOTLOADER", b"FERRITE"
RAM_WINDOWS = (0x8000, 0x8020, 0x9000, 0x9020, 0x9040, 0xB000, 0xB020, 0xB040, 0xB060)
PACKET = 56
MCU_BASE, APP_BASE, FLASH_END = 0x08000000, 0x08004000, 0x080F0000
ICONS_AT = 0x08080000
# The tests' stand-in for Radtel's app (Console ships none, and the tests carry nothing of Radtel's).
STOCK_MARK = b"Radtel stock (fake)"
# layout.rs (Ferrite rm08-ffw): WRITABLE, and what is never written (calibration, the bootloader's fonts, the update
# area); restorer.py's FERRITE_DATA (the clean install's erase).
WRITABLE3 = [(0x000000, 0x00F000), (0x010000, 0x0E0000), (0x15D000, 0x300000)]
NEVER3 = ((0x00F000, 0x010000), (0x0E0000, 0x15D000), (0x300000, 0x1000000))
FERRITE_DATA = [(0x000000, 0x003000), (0x004000, 0x008000), (0x00C000, 0x00D000), (0x00E000, 0x00F000),
                (0x010000, 0x090000), (0x2C0000, 0x300000)]
ENC_START, PHASE, STRIDE, SEG, PLAIN_TAIL = 0x800, 0x818, 0xA8, 0x38, 10 * 56
KEYS = (b"KDHT", b"RBGI", None)


def crypt(buf, plain_tail=PLAIN_TAIL):
    """The .binX coding (its own inverse; tools/binx.py, Console's core binx.rs)."""
    out = bytearray(buf)
    for i in range(ENC_START, max(ENC_START, len(out) - plain_tail)):
        key = KEYS[((i - PHASE) % STRIDE) // SEG]
        if key is None:
            continue
        k, p = key[i % 4], out[i]
        if p not in (0x00, 0xFF, k, k ^ 0xFF):
            out[i] = p ^ k
    return bytes(out)


class Rm08Reader(fakeboot.FakeReader):
    """The RM-08's reader (reader/src/rm08.rs) as fakeboot's FakeReader: its `sys` says the RM-08's 960 KB of MCU
    flash, and `mdump` answers from the fake's MCU flash, 32 bytes a line, for any range inside it."""

    def __init__(self, state, mcu, log, state_path, z):
        super().__init__(state, log, state_path, z=z)
        self.mcu = mcu

    def command(self, w):
        if w and w[0] == "sys":
            return self.console(f"v0.9  FreeRTOS 11  clock HEXT 8 MHz  reset cause 00  flash 960 KB  uid {fakeboot.READER_UID}\n")
        if w and w[0] == "help":
            return self.console("sys | flash | flashcrc | mdump <addr> <len> | fdump <addr> <len> [baud] | "
                                + ("fdumpz <addr> <len> [baud]" if self.z else "") + "\n")
        if w and w[0] == "mdump" and len(w) >= 3:
            addr, n = int(w[1], 0), int(w[2], 0)
            if addr < MCU_BASE or addr + n > FLASH_END or n <= 0:
                return self.console("mdump: outside the MCU's flash\n")
            b = self.mcu[addr - MCU_BASE:addr - MCU_BASE + n]
            out = "".join(f"{addr + i:X}:{b[i:i + 32].hex().upper()}*{sum(b[i:i + 32]) & 0xFF:02X}\n" for i in range(0, n, 32))
            return self.console(out + "dump: end\n")
        return super().command(w)


class Rm08Restore(fakeboot.FakeRestore):
    """The RM-08's restorer: STOCK_RESTORE on layout 3's WRITABLE, never calibration, the boot fonts or the update
    area. The result says whether the chip is now the backup ("equal") and whether it is the chip it started from
    with Ferrite's own data erased and nothing else ("erased_ferrite", the clean install's erase)."""

    writable = WRITABLE3
    never = NEVER3

    def __init__(self, state, log, state_path, as_is):
        super().__init__(state, log, state_path, as_is=False)
        self.started = bytes(self.chip)
        if as_is:
            self.chip = bytearray(fakeboot.load_flash(state))
            self.started = bytes(self.chip)

    def write_result(self):
        want = bytearray(self.started)
        for s, e in FERRITE_DATA:
            want[s:e] = b"\xff" * (e - s)
        r = {"errors": self.errors, "erased": self.erased, "programmed": self.programmed, "crcs": self.crcs,
             "equal": bytes(self.chip) == self.want, "erased_ferrite": bytes(self.chip) == bytes(want),
             "cal_untouched": self.chip[0xF000:0x10000] == self.started[0xF000:0x10000],
             "fonts_untouched": self.chip[0xE0000:0x15D000] == self.started[0xE0000:0x15D000],
             "update_untouched": self.chip[0x300000:] == self.started[0x300000:]}
        self.log(f"fake RM-08 restorer: FINISH {r}")
        if self.mode_path:
            with open(os.path.splitext(self.mode_path)[0] + ".restore.json", "w") as f:
                json.dump(r, f)


def crc16(data):
    crc = 0
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def encode(cmd, arg=0, data=b"", pad=0x00):
    data = bytes(data)[:MAX_DATA]
    body = bytes([cmd]) + (arg & 0xFFFF).to_bytes(2, "big") + data
    r = bytes([REPORT_ID, len(body) + 2]) + body + crc16(body).to_bytes(2, "big")
    return r + bytes([pad]) * (REPORT_LEN - len(r))


def decode(r):
    """(cmd, arg, data), or None for a report that fails its checks."""
    r = bytes(r)
    if len(r) == REPORT_LEN - 1 and r[:1] != bytes([REPORT_ID]):
        r = bytes([REPORT_ID]) + r
    if len(r) < 7 or r[0] != REPORT_ID:
        return None
    n = r[1]
    if n < 5 or n + 2 > len(r) or n + 2 > REPORT_LEN or crc16(r[2:n]) != int.from_bytes(r[n:n + 2], "big"):
        return None
    return r[2], int.from_bytes(r[3:5], "big"), r[5:n]


class FakeRM08:
    """The radio's side. `to_host(report)` sends a report to Console; `to_link(bytes)` gives the console's bytes to
    the simulator; `restart()` is called when the radio restarts (the bridge drops the client, as USB would)."""

    def __init__(self, to_host, to_link, log=lambda *a: None, mode="ferrite", state_path=None):
        self.to_host, self.to_link, self.log = to_host, to_link, log
        self.mode = mode
        self.state_path = state_path
        self.state = {}
        if state_path:
            try:
                with open(state_path) as f:
                    self.state = json.load(f)
            except (OSError, ValueError):
                self.state = {}
        self.sub = None           # the reader's console or the restorer's link, in those modes
        self.linger_until = 0.0   # the restorer's FINISH: its old device answers on until then
        self.off_until = 0.0
        self.switched_off = False
        self.keys_off_until = 0.0  # EXIT + BAND: off USB until then (the state's "keys_off_ms")
        # The MCU's flash from 0x08000000: a bootloader that isn't Radtel's, the stock app (the state's "stock"),
        # stock's icons past it (the state's "icons"), the rest erased.
        self.mcu = bytearray(b"\xff" * (FLASH_END - MCU_BASE))
        self.mcu[:APP_BASE - MCU_BASE] = bytes((0xB0 + i) & 0xFF for i in range(APP_BASE - MCU_BASE))
        if self.state.get("stock"):
            with open(self.state["stock"], "rb") as f:
                app = crypt(f.read()).rstrip(b"\xff")
            self.mcu[APP_BASE - MCU_BASE:APP_BASE - MCU_BASE + len(app)] = app
        if self.state.get("icons"):
            with open(self.state["icons"], "rb") as f:
                icons = f.read()
            self.mcu[ICONS_AT - MCU_BASE:ICONS_AT - MCU_BASE + len(icons)] = icons
        if mode in ("reader", "restorer"):
            self._start_sub(mode)
        self.restart = lambda: None
        self.cps = 0             # stock: 0 normal, 1-3 CPS
        self.seq_in = self.seq_out = 0
        self.gaps = 0
        self.count = None
        self.flashed = {}
        self.finished = False
        self.spi = bytes((i * 7 + (i >> 8)) & 0xFF for i in range(0x10000))

    def reply(self, cmd, status, data=b""):
        self.to_host(encode(cmd, status, data))

    def _record(self, what):
        """One line of what happened, appended to STATE's .rm08.json (the tests read it)."""
        if not self.state_path:
            return
        path = os.path.splitext(self.state_path)[0] + ".rm08.json"
        try:
            with open(path) as f:
                rs = json.load(f)
        except (OSError, ValueError):
            rs = []
        rs.append(what)
        with open(path, "w") as f:
            json.dump(rs, f)

    def _start_sub(self, mode):
        if mode == "reader":
            img = crypt(bytes(self.mcu[APP_BASE - MCU_BASE:]))
            self.sub = Rm08Reader(self.state, self.mcu, self.log, self.state_path, z=fakeboot.READER_Z_MARK in img)
        elif mode == "restorer":
            self.sub = Rm08Restore(self.state, self.log, self.state_path, self.state.get("restorer_chip") == "as_is")
        else:
            self.sub = None

    def _to_host_console(self, b):
        b = b.replace(fakeboot.PAUSE, b"")
        for i in range(0, len(b), MAX_DATA):
            self.to_host(encode(CONSOLE, self.seq_out, b[i:i + MAX_DATA]))
            self.seq_out = (self.seq_out + 1) & 0xFFFF

    def from_link(self, b):
        """The simulator's bytes, to Console in 'c' reports (Ferrite's image only)."""
        if self.mode != "ferrite":
            return
        for i in range(0, len(b), MAX_DATA):
            self.to_host(encode(CONSOLE, self.seq_out, b[i:i + MAX_DATA]))
            self.seq_out = (self.seq_out + 1) & 0xFFFF

    def from_host(self, r):
        # switched off: the owner hasn't pressed the power key yet (while "<state>.stayoff" exists, not at all: a test
        # of a wait that doesn't end)
        stay = self.state_path and os.path.exists(self.state_path + ".stayoff")
        if time.time() < self.off_until or (stay and self.switched_off):
            return
        self.switched_off = False  # on again: answering
        if self.linger_until and time.time() >= self.linger_until:
            # the outgoing device goes at last: the bootloader's comes (this report went to the old one)
            self.linger_until = 0.0
            self._go("bootloader")
            return
        if self.absent():
            return
        f = decode(r)
        if f is None:
            self.log("fake RM-08: a bad report")
            self.reply(HANDSHAKE if self.mode != "bootloader" else 0, E_WRITE if self.mode != "bootloader" else E_DATA)
            return
        # The owner switched the stock radio off and on with EXIT + BAND held (the test makes "<state>.keys"): the
        # bootloader waits for an update.
        keys = self.state_path and self.state_path + ".keys"
        if self.mode == "stock" and keys and os.path.exists(keys):
            os.remove(keys)
            self._record({"owner": "exit+band at power-on"})
            off = self.state.get("keys_off_ms", 0)
            if off:
                self.log(f"fake RM-08: switched off for EXIT + BAND, off USB {off} ms")
                self.keys_off_until = time.time() + off / 1000
            self._go("bootloader")
            return
        getattr(self, "_" + self.mode)(*f)

    def absent(self):
        """Not on USB at all (the bridge refuses to open it): the bootloader while "<STATE>.bootgone" exists, and the
        radio switched off for EXIT + BAND until "keys_off_ms" pass."""
        if time.time() < self.keys_off_until:
            return True
        return bool(self.mode == "bootloader" and self.state_path and os.path.exists(self.state_path + ".bootgone"))

    def _go(self, mode, off=False):
        self.log(f"fake RM-08: restarts as {mode}{' (off until the power key)' if off else ''}")
        self.mode, self.cps, self.seq_in, self.seq_out = mode, 0, 0, 0
        self._start_sub(mode)
        self.switched_off = off
        if off:
            self.off_until = time.time() + self.state.get("power_off_ms", 0) / 1000
        self.restart()

    def _reader(self, cmd, arg, data):
        self._pipe(cmd, arg, data)

    def _restorer(self, cmd, arg, data):
        self._pipe(cmd, arg, data)

    def _pipe(self, cmd, arg, data):
        if cmd == HANDSHAKE and data == APP_HELLO:
            self.seq_in = self.seq_out = 0
            self.reply(HANDSHAKE, ACK, FERRITE_HELLO)
        elif cmd == CONSOLE:
            if arg != self.seq_in:
                self.gaps += 1
            self.seq_in = (arg + 1) & 0xFFFF
            if data and self.sub is not None:
                out = self.sub.feed(bytes(data))
                if out:
                    self._to_host_console(out)
                if getattr(self.sub, "next", None) is not None and self.mode == "restorer":
                    self._record({"restorer": "finish"})
                    linger = self.state.get("finish_linger_ms", 0)
                    if linger:
                        # the old device answers the handshake for a while, the restorer gone from behind it
                        self.log(f"fake RM-08: the restorer's device lingers {linger} ms")
                        self.sub = None
                        self.linger_until = time.time() + linger / 1000
                    else:
                        self._go("bootloader")  # FINISH: the bootloader with no reset (rm08::to_bootloader)
        elif cmd == CPS_TO_BOOT and self.mode == "reader":
            self.reply(cmd, ACK)
            self._go("bootloader")
        else:
            self.reply(cmd, E_ADDRESS)

    def _ferrite(self, cmd, arg, data):
        if cmd == HANDSHAKE and data == APP_HELLO:
            self.seq_in = self.seq_out = 0
            self.reply(HANDSHAKE, ACK, FERRITE_HELLO)
        elif cmd == CONSOLE:
            if arg != self.seq_in:
                self.gaps += 1
                self.log(f"fake RM-08: report {arg} from the host, {self.seq_in} expected")
            self.seq_in = (arg + 1) & 0xFFFF
            if data:
                self.to_link(data)
        elif cmd == CPS_TO_BOOT:
            self.reply(cmd, ACK)
            self._go("bootloader")
        else:
            self.reply(cmd, E_ADDRESS)

    def _stock(self, cmd, arg, data):
        if self.cps == 0:
            if data == APP_HELLO:
                self.cps = 1
                self.reply(HANDSHAKE, ACK)
            else:
                self.reply(HANDSHAKE, E_WRITE)
        elif self.cps == 1:
            if cmd == CPS_VERSION:
                self.cps = 2
                self.reply(cmd, ACK, b"Ver0.14SVer1.00")
            else:
                self.reply(cmd, E_ADDRESS)
        elif self.cps == 2:
            if cmd == CPS_SESSION:
                self.cps = 3
                self.reply(cmd, ACK, bytes(range(32)))
            elif cmd == CPS_TO_BOOT:
                # stock's 'U' on the RM-08: ACK, then the radio switches itself off and starts stock again (its
                # bootloader only with EXIT + BAND held at power-on)
                self.reply(cmd, ACK)
                self._go("stock", off=True)
            else:
                self.reply(cmd, E_ADDRESS)
        elif cmd == CPS_READ:
            if arg in RAM_WINDOWS:
                self.reply(cmd, ACK, bytes([0xA0 | RAM_WINDOWS.index(arg)]) * 32)
            else:
                self.reply(cmd, ACK, self.spi[arg:arg + 32])
        elif cmd == CPS_END:
            self.reply(cmd, ACK)
            self.cps = 0
        # anything else in state 3: stock doesn't answer

    def _bootloader(self, cmd, arg, data):
        if cmd == HANDSHAKE and data == APP_HELLO:
            # as on the bench (Dec 11, 2026): an empty ACK, as stock's app gives; stock's version request it refuses
            self.reply(HANDSHAKE, ACK)
            return
        if cmd == CPS_VERSION:
            self.reply(cmd, E_ADDRESS)
            return
        if cmd == HANDSHAKE:
            self.reply(cmd, ACK if data == BOOT_HELLO else E_HANDSHAKE)
        elif cmd == BL_COUNT:
            self.count = int.from_bytes(data[:2], "big")
            self.flashed = {}
            self.reply(cmd, ACK)
        elif cmd == BL_DATA:
            if self.count is None or arg >= self.count or len(data) != PACKET:
                self.reply(cmd, E_ADDRESS)
                return
            self.flashed[arg] = data
            self.reply(cmd, ACK)
        elif cmd == BL_FINISH:
            ok = self.count is not None and len(self.flashed) == self.count
            self.reply(cmd, ACK if ok else E_WRITE)
            if ok:
                self.finished = True
                data = b"".join(self.flashed[i] for i in range(self.count))
                at = APP_BASE - MCU_BASE
                self.mcu[at:at + len(data)] = data[:len(self.mcu) - at]
                img = crypt(data)
                kind = ("reader" if fakeboot.READER_MARK in img else "restorer" if fakeboot.RESTORER_MARK in img
                        else "stock" if STOCK_MARK in img else "ferrite")
                self._record({"flashed": kind, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                              "icons": img[ICONS_AT - APP_BASE:ICONS_AT - APP_BASE + 16].hex() if len(img) > ICONS_AT - APP_BASE else None})
                self._go(kind, off=True)
        else:
            self.reply(cmd, E_HANDSHAKE)


def self_test():
    out, link = [], []
    f = FakeRM08(out.append, link.extend)
    # the shared vector (Ferrite's frame.rs): 'R' at 0x1240
    assert encode(CPS_READ, 0x1240, pad=0xFF)[:7] == bytes([0xF0, 0x05, 0x52, 0x12, 0x40, 0x1D, 0x7B])
    assert crc16(b"123456789") == 0x31C3
    f.from_host(encode(HANDSHAKE, 0, APP_HELLO, 0xFF))
    assert decode(out.pop()) == (HANDSHAKE, ACK, FERRITE_HELLO)
    f.from_host(encode(CONSOLE, 0, b"\x00abc", 0xFF))
    assert bytes(link) == b"\x00abc"
    f.from_link(bytes(range(100)))
    assert [decode(r)[1] for r in out] == [0, 1] and b"".join(decode(r)[2] for r in out) == bytes(range(100))
    out.clear()
    f.from_host(encode(CPS_TO_BOOT, 0, b"", 0xFF))
    assert decode(out.pop())[1] == ACK and f.mode == "bootloader"
    f.from_host(encode(HANDSHAKE, 0, APP_HELLO, 0xFF))
    assert decode(out.pop()) == (HANDSHAKE, ACK, b"")  # stock's empty ACK, as on the bench
    f.from_host(encode(CPS_VERSION, 0, b"", 0xFF))
    assert decode(out.pop())[1] != ACK  # stock's version request refused: the bootloader
    s = FakeRM08(out.append, link.extend, mode="stock")
    for cmd, data in ((HANDSHAKE, APP_HELLO), (CPS_VERSION, b""), (CPS_SESSION, b"")):
        s.from_host(encode(cmd, 0, data, 0xFF))
        assert decode(out.pop())[1] == ACK
    s.from_host(encode(CPS_READ, 0x0040, b"", 0xFF))
    assert decode(out.pop())[2] == s.spi[0x40:0x60]
    # The bootloader takes a reader image: the reader answers; its mdump is the MCU's flash; 'U' back.
    b = FakeRM08(out.append, link.extend, mode="bootloader")
    img = bytearray(b"\x11" * (PACKET * 150))
    img[0x1000:0x1000 + 26] = b"fdump <addr> <len> [baud]\n"
    binx = crypt(bytes(img))
    pk = [binx[i:i + PACKET] for i in range(0, len(binx), PACKET)]
    b.from_host(encode(BL_COUNT, 0, len(pk).to_bytes(2, "big"), 0xFF))
    for i, p in enumerate(pk):
        b.from_host(encode(BL_DATA, i, p, 0xFF))
    out.clear()
    b.from_host(encode(BL_FINISH, 0, b"", 0xFF))
    assert decode(out.pop())[1] == ACK and b.mode == "reader"
    b.from_host(encode(HANDSHAKE, 0, APP_HELLO, 0xFF))
    assert decode(out.pop()) == (HANDSHAKE, ACK, FERRITE_HELLO)
    b.from_host(encode(CONSOLE, 0, b"mdump 0x8004000 32\r", 0xFF))
    text = b"".join(decode(r)[2] for r in out)
    assert f"8004000:{bytes(img[:32]).hex().upper()}".encode() in text and b"dump: end" in text, text
    out.clear()
    b.from_host(encode(CONSOLE, 1, b"sys\r", 0xFF))
    assert b"flash 960 KB" in b"".join(decode(r)[2] for r in out)
    out.clear()
    b.from_host(encode(CPS_TO_BOOT, 0, b"", 0xFF))
    assert b.mode == "bootloader"
    print("fakerm08: ok")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    else:
        sys.exit(__doc__)
