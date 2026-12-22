#!/usr/bin/env python3
"""Ferrite Console's development bridge: a local WebSocket that relays the link's raw bytes to a serial port or to
the simulator's TCP cable, so scripts (and a browser that was never shown a port chooser) can drive Console.

    tools/bridge.py --tcp 127.0.0.1:7300                 # the simulator (ferrite-sim --term-headless N --term-tcp 7300)
    tools/bridge.py --tcp-bt 127.0.0.1:7301              # its Bluetooth side (--bt-tcp 7301; 0 9 2 1 on), BT513-paced
    tools/bridge.py --serial /dev/cu.usbserial-114220    # the radio's cable, 115200 8N1 to start
    tools/bridge.py --hid                                # an RM-08 on USB (HID 2E3C:5745, hidapi: pip install hid)
    tools/bridge.py --fake-rm08 127.0.0.1:7300           # a fake RM-08 on USB in front of the simulator's cable

Then open Console with `?bridge` (http://localhost:1420/?bridge) and press Bridge.

The WebSocket (ws://127.0.0.1:8765 by default, 127.0.0.1 only):
- binary frames are the link's bytes, both ways, as they are;
- text frames are JSON control messages. The bridge sends {"bridge": 1, "target": "serial"|"tcp"|"bt", "name": ...,
  "baud": 115200} on connect. Console sends {"baud": N} for the link's BAUD (LINK-11); the bridge sets the serial
  port's rate (after the bytes before it are out) and answers {"baud": N, "ok": true} ("ignored": true on TCP,
  which has no rate).
- One client at a time; another is refused while one is connected. Only pages from localhost or 127.0.0.1 (or
  clients that send no Origin, such as scripts) may connect, so no web page you happen to visit can drive the radio.

The RM-08's USB (`--hid`, `--fake-rm08`): the target is "hid" and each binary frame is one whole 64-byte HID report,
report ID 0xF0 first, both ways (not the decoded bytes): Console runs its own framing and the console pipe on them
(src/lib/transport/hidpipe.ts, the core's usbhid.rs) exactly as over WebHID, and its stock-side jobs (the update
through the bootloader, the stock backup: src/lib/rm08usb.ts) reach the device's reports. `--fake-rm08 HOST:PORT` is
tools/fakerm08.py: Ferrite's handshake and console pipe, its bytes to the simulator's TCP cable (ferrite-sim
--term-tcp PORT, built with --features radio-rm08 for the RM-08's UI); 'U' turns it into a fake bootloader, whose
finish starts what it took (Ferrite, the reader, the restorer, a stock image: `--fake-rm08-state` says its chip, MCU
and timing). `--fake-rm08-mode stock` starts it as the stock app (for the backup). Each restart closes the
WebSocket, as USB drops the device; the fake keeps its state for the next client. The test hooks below are the
cable's only.

`--touch [CODE]` (with --hid or --fake-rm08): the bridge answers as a Ferrite Touch panel's relay does (the RM-08's
remote head, rm08remote main/web.c): the WebSocket at /bridge, ?token= checked against CODE when one is given,
refusals as {"error": ...} then the close ("the panel's access code is needed in ?token=", "another Console (IP) has
the radio", "no radio on the head's USB" with --touch-no-radio), and the hello's name "rm08head <USB product>". The
e2e tests reach it through Console's Ferrite Touch dialog (tests/e2e/touch.spec.ts).

Test hooks (the simulator only, never a radio): {"inject_event": [bytes]} sends Console an EVENT frame (LINK-46)
with that payload as the radio's next one would come (an APRS station heard, which the headless simulator can't
hear); {"drop_ui": N} drops the next N Live View events from the simulator (a lost update, LINK-48);
{"hello_protocol": N} makes the next client's session see protocol N in every HELLO answer (an old Ferrite, decision
385: Console must only update it) until that session sends REBOOT (the "new firmware" then answers as it is) or ends.

With `--fakeboot MODE.json` (the simulator only): once the simulator accepts a link REBOOT (LINK-24), the bytes go
to a fake stock bootloader (tools/fakeboot.py) instead, until its END; then back to the simulator, which restarted
meanwhile. The e2e tests run Firmware Update that way. MODE.json says how it behaves (see fakeboot.py).
MODE.json's "stock_ack" stands in for a radio whose own firmware ACKs the programming hello and ignores UPDATE (a
Radioddity Trivox, console#158): nothing reaches the simulator; what came is counted in MODE.stock.json.

Python 3 standard library only, plus pyserial for --serial and hidapi for Python (`hid`) for --hid.
"""
import argparse
import asyncio
import base64
import hashlib
import json
import os
import struct
import sys
import threading
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fakeboot  # noqa: E402
import fakerm08  # noqa: E402

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
OK_HOSTS = {"localhost", "127.0.0.1", "[::1]", "::1"}


def log(*a):
    print("bridge:", *a, file=sys.stderr, flush=True)


class WsClosed(Exception):
    pass


class Ws:
    """The server side of one WebSocket (RFC 6455): enough for binary and text frames, ping and close."""

    def __init__(self, r, w):
        self.r, self.w = r, w
        self.lock = asyncio.Lock()

    async def send(self, op, data: bytes):
        n = len(data)
        head = bytes([0x80 | op])
        if n < 126:
            head += bytes([n])
        elif n < 65536:
            head += bytes([126]) + struct.pack(">H", n)
        else:
            head += bytes([127]) + struct.pack(">Q", n)
        async with self.lock:
            self.w.write(head + data)
            await self.w.drain()

    async def send_json(self, obj):
        await self.send(1, json.dumps(obj).encode())

    async def recv(self):
        """The next message: (opcode, bytes); 1 text, 2 binary. Pings answered here."""
        parts, first = [], None
        while True:
            try:
                b0, b1 = await self.r.readexactly(2)
                n = b1 & 0x7F
                if n == 126:
                    (n,) = struct.unpack(">H", await self.r.readexactly(2))
                elif n == 127:
                    (n,) = struct.unpack(">Q", await self.r.readexactly(8))
                mask = await self.r.readexactly(4) if b1 & 0x80 else b"\0\0\0\0"
                data = bytearray(await self.r.readexactly(n))
            except (asyncio.IncompleteReadError, ConnectionError):
                raise WsClosed()
            for i in range(n):
                data[i] ^= mask[i & 3]
            op = b0 & 0x0F
            if op == 8:
                try:
                    await self.send(8, bytes(data[:2]))
                except ConnectionError:
                    pass
                raise WsClosed()
            if op == 9:
                await self.send(10, bytes(data))
                continue
            if op == 10:
                continue
            if op != 0:
                first = op
            parts.append(bytes(data))
            if b0 & 0x80:
                return first, b"".join(parts)


async def handshake(r, w, allow_origins):
    """Reads the HTTP upgrade; answers 101, or 403/400. Returns the request's path (with its query) when it is a
    WebSocket now, else None."""
    try:
        head = await asyncio.wait_for(r.readuntil(b"\r\n\r\n"), 5)
    except (asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        return None
    lines = head.decode("latin-1").split("\r\n")
    path = (lines[0].split(" ") + ["", ""])[1] or "/"
    hdr = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            hdr[k.strip().lower()] = v.strip()
    origin = hdr.get("origin")
    if origin and origin not in allow_origins and urlparse(origin).hostname not in OK_HOSTS:
        log(f"refused a page from {origin} (only localhost pages; --allow-origin for others)")
        w.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
        await w.drain()
        return None
    key = hdr.get("sec-websocket-key")
    if not key or "websocket" not in hdr.get("upgrade", "").lower():
        body = b"Ferrite Console bridge: connect with a WebSocket.\n"
        w.write(b"HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nContent-Length: %d\r\n\r\n" % len(body) + body)
        await w.drain()
        return None
    accept = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()
    w.write(
        (
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
        ).encode()
    )
    await w.drain()
    return path


def touch_code(s):
    """The Ferrite Touch panel's reading of a typed access code (rm08remote main/access.c): either case, no dashes
    or spaces, the dash put back after four."""
    c = "".join(ch for ch in (s or "").upper() if ch not in "- ")
    return c[:4] + "-" + c[4:] if len(c) > 4 else c


class SerialTarget:
    """The cable: pyserial, read on a thread (pyserial has no asyncio)."""

    kind = "serial"

    def __init__(self, path, baud):
        self.path, self.baud = path, baud

    async def open(self, on_data, on_close):
        import serial  # pyserial: only needed here

        loop = asyncio.get_running_loop()
        self.ser = serial.Serial(self.path, self.baud, bytesize=8, parity="N", stopbits=1, timeout=0.05)
        self.stop = False

        def reader():
            try:
                while not self.stop:
                    b = self.ser.read(4096)
                    if b:
                        loop.call_soon_threadsafe(on_data, b)
            except Exception as e:  # unplugged
                if not self.stop:
                    loop.call_soon_threadsafe(on_close, f"serial: {e}")

        self.thread = threading.Thread(target=reader, daemon=True)
        self.thread.start()

    @property
    def name(self):
        return self.path

    async def write(self, b):
        await asyncio.to_thread(self.ser.write, b)

    async def set_baud(self, rate):
        def apply():
            self.ser.flush()  # the bytes before (the BAUD request's answer has been read; this is the write side)
            self.ser.baudrate = rate

        await asyncio.to_thread(apply)
        self.baud = rate
        return {"baud": rate, "ok": True}

    async def close(self):
        self.stop = True
        await asyncio.to_thread(self.thread.join, 1)
        try:
            self.ser.close()
        except Exception:
            pass


class TcpTarget:
    """The simulator's cable (ferrite-sim --term-tcp PORT): bytes as they are; the rate means nothing."""

    kind = "tcp"

    def __init__(self, host, port):
        self.host, self.port = host, port
        self.baud = 115200

    @property
    def name(self):
        return f"{self.host}:{self.port}"

    async def open(self, on_data, on_close):
        self.r, self.w = await asyncio.open_connection(self.host, self.port)

        async def reader():
            try:
                while True:
                    b = await self.r.read(4096)
                    if not b:
                        break
                    on_data(b)
            except (ConnectionError, asyncio.CancelledError):
                pass
            on_close("tcp: the other side closed")

        self.task = asyncio.create_task(reader())

    async def write(self, b):
        self.w.write(b)
        await self.w.drain()

    async def set_baud(self, rate):
        self.baud = rate
        return {"baud": rate, "ok": True, "ignored": True}

    async def close(self):
        self.task.cancel()
        self.w.close()


class BtTarget(TcpTarget):
    """The simulator's Bluetooth side (ferrite-sim --bt-tcp PORT), paced as the radio's BT513 is: 20-byte writes 25 ms
    apart toward the radio (Console's Web Bluetooth pacing, LINK-25) and the module's 9600-baud UART toward Console
    (about 960 bytes a second), so a test sees Bluetooth's speed. The radio paces its own answers too (LINK-36)."""

    kind = "bt"
    CHUNK, GAP_S, DOWN_BPS = 20, 0.025, 960

    async def open(self, on_data, on_close):
        self.down = asyncio.Queue()

        async def pace():
            while True:
                b = await self.down.get()
                for i in range(0, len(b), self.CHUNK):
                    part = b[i : i + self.CHUNK]
                    on_data(part)
                    await asyncio.sleep(len(part) / self.DOWN_BPS)

        self.pacer = asyncio.create_task(pace())
        await super().open(self.down.put_nowait, on_close)

    async def write(self, b):
        for i in range(0, len(b), self.CHUNK):
            self.w.write(b[i : i + self.CHUNK])
            await self.w.drain()
            if i + self.CHUNK < len(b):
                await asyncio.sleep(self.GAP_S)

    async def set_baud(self, rate):
        return {"baud": rate, "ok": False, "error": "Bluetooth has no rate"}

    async def close(self):
        self.pacer.cancel()
        await super().close()


class HidTarget:
    """An RM-08 on USB (HID 2E3C:5745) through hidapi for Python (`pip install hid` or `hidapi`): whole 64-byte
    reports, read on a thread. Never used by the tests (no radio is attached to them)."""

    kind = "hid"
    VID, PID = 0x2E3C, 0x5745

    def __init__(self, path=None):
        self.path = path
        self.baud = 0

    @property
    def name(self):
        return self.path or f"{self.VID:04X}:{self.PID:04X}"

    async def open(self, on_data, on_close):
        import hid  # only needed here

        loop = asyncio.get_running_loop()
        devs = [d for d in hid.enumerate(self.VID, self.PID)]
        if not devs:
            raise OSError(f"no {self.VID:04X}:{self.PID:04X} device (is the radio on, its USB-C DATA port connected?)")
        path = self.path.encode() if self.path else devs[0]["path"]
        if not self.path and len(devs) > 1:
            raise OSError("more than one RM-08: name one with --hid PATH")
        if hasattr(hid, "Device"):
            self.dev = hid.Device(path=path)
            self.read = lambda: self.dev.read(64, timeout=50)
        else:
            self.dev = hid.device()
            self.dev.open_path(path)
            self.read = lambda: self.dev.read(64, 50)
        self.stop = False

        def reader():
            try:
                while not self.stop:
                    r = bytes(self.read() or b"")
                    if r:
                        if len(r) == 63 and r[0] != 0xF0:
                            r = b"\xf0" + r  # a backend that drops the report ID
                        loop.call_soon_threadsafe(on_data, r)
            except Exception as e:  # unplugged, the radio restarted
                if not self.stop:
                    loop.call_soon_threadsafe(on_close, f"hid: {e}")

        self.thread = threading.Thread(target=reader, daemon=True)
        self.thread.start()

    async def write(self, b):
        if len(b) != 64 or b[0] != 0xF0:
            raise ValueError("only whole 0xF0 reports go to the radio")
        await asyncio.to_thread(self.dev.write, bytes(b))

    async def set_baud(self, rate):
        return {"baud": rate, "ok": False, "error": "USB has no rate"}

    async def close(self):
        self.stop = True
        await asyncio.to_thread(self.thread.join, 1)
        try:
            self.dev.close()
        except Exception:
            pass


class FakeRm08Target(TcpTarget):
    """A fake RM-08 on USB (tools/fakerm08.py) in front of the simulator's cable: reports with Console, the console
    pipe's bytes with the simulator. One fake for the bridge's life (a radio stays in its bootloader across
    clients); a restart closes the client, as USB drops the device."""

    kind = "hid"

    def __init__(self, host, port, fake):
        super().__init__(host, port)
        self.fake = fake
        self.baud = 0

    @property
    def name(self):
        return f"fake, {self.fake.mode}, simulator {self.host}:{self.port}"

    async def open(self, on_data, on_close):
        if self.fake.absent():
            raise OSError("the fake RM-08 isn't on USB")
        loop = asyncio.get_running_loop()
        self.fake.to_host = on_data
        await super().open(self.fake.from_link, on_close)
        self.fake.restart = lambda: loop.call_later(0.05, on_close, f"the fake RM-08 restarted as {self.fake.mode}")
        # The state's "stamp_restart_lag_ms": Ferrite's restart on the update's layout stamp (a link DATA_WRITE, STAMP),
        # as on Windows (Dec 20, 2026): the old session still answers the handshake for a moment, then the device
        # goes and comes back. Without it the simulator's session runs on, as before.
        lag = self.fake.state.get("stamp_restart_lag_ms")
        frames = LinkFrames()

        def to_link(b):
            self.w.write(bytes(b))
            if lag and self.fake.mode == "ferrite":
                for ty, _seq, payload in frames.feed(bytes(b)):
                    if ty == DATA_WRITE and payload[:1] == bytes([DATA_STAMP]):
                        self.fake.log(f"fake RM-08: the layout stamped; Ferrite restarts in {lag} ms")
                        loop.call_later(lag / 1000, self.fake._go, "ferrite")

        self.fake.to_link = to_link

    async def write(self, b):
        self.fake.from_host(b)

    async def set_baud(self, rate):
        return {"baud": rate, "ok": False, "error": "USB has no rate"}


REBOOT = 0x21
DATA_WRITE = 0x62  # ferrite-core link.rs msg::DATA_WRITE
DATA_STAMP = 2  # its data::STAMP
HELLO = 0x01


def link_crc(data):
    """CRC-16/CCITT-FALSE, the link's."""
    c = 0xFFFF
    for x in data:
        c ^= x << 8
        for _ in range(8):
            c = ((c << 1) ^ 0x1021) & 0xFFFF if c & 0x8000 else (c << 1) & 0xFFFF
    return c


def cobs_decode(b):
    out, i = bytearray(), 0
    while i < len(b):
        n = b[i]
        if n == 0 or i + n > len(b):
            return None
        out += b[i + 1 : i + n]
        i += n
        if n < 0xFF and i < len(b):
            out.append(0)
    return bytes(out)


def cobs_encode(b):
    out, block = bytearray(), bytearray()
    for x in b:
        if x == 0:
            out += bytes([len(block) + 1]) + block
            block = bytearray()
        else:
            block.append(x)
    return bytes(out + bytes([len(block) + 1]) + block)


def link_answer(ty, seq, status):
    body = bytes([ty | 0x80, seq, status])
    return cobs_encode(body + struct.pack("<H", link_crc(body))) + b"\x00"


class LinkFrames:
    """Link frames (COBS between 0x00s, CRC last) in a byte stream, as (type, seq, payload)."""

    def __init__(self):
        self.buf = b""

    def feed(self, data):
        self.buf += data
        *parts, self.buf = self.buf.split(b"\x00")
        out = []
        for p in parts:
            body = cobs_decode(p) if p else None
            if body and len(body) >= 4 and link_crc(body[:-2]) == struct.unpack("<H", body[-2:])[0]:
                out.append((body[0], body[1], body[2:-2]))
        return out


class Bridge:
    def __init__(self, make_target, allow_origins, verbose, fakeboot_mode=None, touch=None, product=None):
        self.make_target = make_target
        # --touch: as a Ferrite Touch panel's relay (ws://HOST/bridge?token=CODE): its refusals, its hello's name
        self.touch = touch
        self.product = product
        self.allow_origins = set(allow_origins)
        self.verbose = verbose
        self.fakeboot_mode = fakeboot_mode
        # MODE.json's "no_hello": the simulator answers no HELLO until a REBOOT (a radio not running Ferrite, BACKUP-1.6)
        self.rebooted = False
        self.boot = None
        self.busy = False
        # {"hello_protocol": N}: for the next client's session (test hook)
        self.next_hello = None

    async def client(self, r, w):
        peer = w.get_extra_info("peername")
        try:
            path = await handshake(r, w, self.allow_origins)
            if path is None:
                return
            ws = Ws(r, w)
            if self.touch is not None:
                why = self.touch_refusal(path, peer)
                if why:
                    log(f"refused {peer} as the panel would: {why}")
                    await ws.send_json({"error": why})
                    await ws.send(8, struct.pack(">H", 1000))
                    return
            if self.busy:
                log(f"refused {peer}: a client is connected already")
                await ws.send(8, struct.pack(">H", 1013) + b"busy: one client at a time")
                return
            self.busy = True
            try:
                await self.relay(ws, peer)
            finally:
                self.busy = False
        except ConnectionError:
            pass
        finally:
            w.close()

    def touch_refusal(self, path, peer):
        """The panel's reasons, in its words (rm08remote main/web.c, h_bridge), or None."""
        from urllib.parse import parse_qs
        u = urlparse(path)
        if u.path != "/bridge":
            return "not the relay: ws://HOST/bridge"
        token = (parse_qs(u.query).get("token") or [""])[0]
        if self.touch.get("code") and touch_code(token) != touch_code(self.touch["code"]):
            return "the panel's access code is needed in ?token="
        if self.busy:
            return f"another Console ({peer[0] if peer else '?'}) has the radio"
        if self.touch.get("no_radio"):
            return "no radio on the head's USB"
        return None

    async def relay(self, ws, peer):
        target = self.make_target()
        if self.fakeboot_mode and self.boot is None and fakeboot.read_mode(self.fakeboot_mode).get("update_mode"):
            # MODE.json's "update_mode": the radio was started in its bootloader (side keys at power-on), before
            # Console asked for anything: the fake bootloader has the cable from the start.
            mode = fakeboot.read_mode(self.fakeboot_mode)
            self.boot = fakeboot.FakeBoot({**mode, "deaf_ms": 0}, fakeboot.result_path(self.fakeboot_mode), log)
            log("fakeboot: the radio is in update mode already; the fake bootloader has the cable")
        gone = asyncio.get_running_loop().create_future()
        # --fakeboot: REBOOT requests seen (seq) and the simulator's answers watched. The fake bootloader itself is
        # the bridge's (self.boot): it stays across clients, as a radio stays in its bootloader when the cable reopens.
        sent, heard, pending = LinkFrames(), LinkFrames(), set()
        # The simulator's test hooks (the e2e tests; never on a radio): events seen (their seq, for an injected one),
        # UI events to drop (a lost Live View update), and the frames held while dropping.
        sim = target.kind in ("tcp", "bt")
        hook = {"ev_seq": None, "drop_ui": 0, "buf": b"", "hello": self.next_hello if sim else None}
        self.next_hello = None
        events, asked = LinkFrames(), LinkFrames()
        if hook["hello"] is not None:
            log(f"test hook: HELLO answers say protocol {hook['hello']} until REBOOT")

        def forward(b):
            if not hook["drop_ui"] and hook["hello"] is None:
                b, hook["buf"] = hook["buf"] + b, b""  # a frame half held when a hook ended goes on whole
                asyncio.ensure_future(ws.send(2, b))
                return
            # whole frames only while dropping: a UI event (type 0x51, kind 4) goes nowhere; a HELLO answer (0x81,
            # never compressed: LINK-51) gets the hook's protocol after its status byte
            hook["buf"] += b
            *parts, hook["buf"] = hook["buf"].split(b"\x00")
            out = bytearray()
            for p in parts:
                body = cobs_decode(p) if p else None
                if hook["drop_ui"] and body and len(body) > 3 and body[0] == 0x51 and body[2] == 4:
                    hook["drop_ui"] -= 1
                    log(f"test hook: dropped UI event #{body[1]}")
                    continue
                if hook["hello"] is not None and body and len(body) > 6 and body[0] == 0x81 and body[2] == 0:
                    body = body[:3] + bytes([hook["hello"]]) + body[4:-2]
                    p = cobs_encode(body + struct.pack("<H", link_crc(body)))
                out += p + b"\x00"
            if not hook["drop_ui"] and hook["hello"] is None:
                out += hook["buf"]
                hook["buf"] = b""
            if out:
                asyncio.ensure_future(ws.send(2, bytes(out)))

        def on_data(b):
            if self.boot is not None:
                return  # the simulator restarting meanwhile: the cable belongs to the bootloader
            if self.verbose:
                log(f"<- {b.hex(' ')}")
            if sim:
                for ty, seq, _ in events.feed(b):
                    if ty == 0x51:
                        hook["ev_seq"] = seq
            forward(b) if sim else asyncio.ensure_future(ws.send(2, b))
            if self.fakeboot_mode and pending:
                for ty, seq, payload in heard.feed(b):
                    if ty == REBOOT | 0x80 and seq in pending and payload[:1] == b"\x00":
                        mode = fakeboot.read_mode(self.fakeboot_mode)
                        self.boot = fakeboot.FakeBoot(mode, fakeboot.result_path(self.fakeboot_mode), log)
                        pending.clear()
                        log(f"fakeboot: REBOOT accepted; the fake bootloader has the cable ({mode})")

        async def to_boot(data):
            boot = self.boot
            out = boot.feed(data)
            # fakeboot.PAUSE: the reply in two USB reads, as some hosts deliver it (Nov 17, 2026)
            for i, part in enumerate(out.split(fakeboot.PAUSE)):
                if i:
                    await asyncio.sleep(0.3)
                if part:
                    await ws.send(2, part)
            if getattr(boot, "next", None) is not None:
                self.boot = boot.next  # the reader's `reboot`, the restore's FINISH: the bootloader next
                log(f"fakeboot: the cable goes to {type(self.boot).__name__}")
            elif boot.done:
                await asyncio.sleep(0.2)  # the reset; the simulator restarted at REBOOT and runs on
                self.boot = boot.after(self.fakeboot_mode)
                heard.buf = b""
                log(f"fakeboot: END; the cable is {'the reader' + chr(39) + 's' if self.boot else 'the simulator' + chr(39) + 's'} again")

        def on_close(why):
            if not gone.done():
                gone.set_result(why)

        try:
            await target.open(on_data, on_close)
        except Exception as e:
            log(f"couldn't open {target.name}: {e}")
            await ws.send_json({"error": f"couldn't open {target.name}: {e}"})
            await ws.send(8, struct.pack(">H", 1011))
            return
        log(f"{peer} connected; relaying to {target.kind} {target.name}")
        name = f"rm08head {self.product}" if self.touch is not None else target.name
        await ws.send_json({"bridge": 1, "target": target.kind, "name": name, "baud": target.baud})

        async def from_ws():
            while True:
                op, data = await ws.recv()
                if op == 2:
                    if self.verbose:
                        log(f"-> {data.hex(' ')}")
                    if self.boot is not None:
                        await to_boot(data)
                        continue
                    if self.fakeboot_mode and fakeboot.read_mode(self.fakeboot_mode).get("stock_ack"):
                        # MODE.json's "stock_ack" (console#158, a Radioddity Trivox on its own V1.00): no Ferrite link
                        # (HELLO and REBOOT go unanswered), the programming hello ACKed, UPDATE ignored: the radio sits
                        # on "Program..." and never reaches its bootloader. What it got goes to MODE.stock.json.
                        seen = fakeboot.read_mode(os.path.splitext(self.fakeboot_mode)[0] + ".stock.json")
                        for word in (b"PROGRAMBT9000U", b"UPDATE"):
                            if word in data:
                                seen[word.decode()] = seen.get(word.decode(), 0) + 1
                        with open(os.path.splitext(self.fakeboot_mode)[0] + ".stock.json", "w") as f:
                            json.dump(seen, f)
                        if b"PROGRAMBT9000U" in data:
                            log("fakeboot: stock_ack: the programming hello ACKed")
                            await ws.send(2, b"\x06")
                        continue
                    if hook["hello"] is not None and any(ty == REBOOT for ty, _, _ in asked.feed(data)):
                        hook["hello"] = None  # the radio restarts into its "new firmware"
                        log("test hook: REBOOT sent; HELLO answers as they are again")
                    if self.fakeboot_mode:
                        frames = sent.feed(data)
                        starts = [seq for ty, seq, p in frames if ty == fakeboot.STOCK_RESTORE and p[:1] == b"\x00"]
                        if starts:
                            # Ferrite's restore (decision 261): the fake takes the cable from here, as the radio's
                            # UI task does; the simulator never sees it.
                            self.boot = fakeboot.FakeRestore(fakeboot.read_mode(self.fakeboot_mode), log, self.fakeboot_mode)
                            log("fakeboot: STOCK_RESTORE START; the fake restore has the cable")
                            await ws.send(2, self.boot.start_answer(starts[-1]))
                            continue
                        reboots = [seq for ty, seq, _ in frames if ty == REBOOT]
                        if reboots:
                            self.rebooted = True
                        if (frames and not self.rebooted and all(ty == HELLO for ty, _, _ in frames)
                                and fakeboot.read_mode(self.fakeboot_mode).get("no_hello")):
                            log("fakeboot: HELLO not answered (no_hello: a radio not running Ferrite)")
                            continue
                        if reboots and fakeboot.read_mode(self.fakeboot_mode).get("reboot") == "busy":
                            log("fakeboot: REBOOT answered busy, as asked (the radio transmitting)")
                            await ws.send(2, link_answer(REBOOT, reboots[-1], 7))
                            continue
                        pending.update(reboots)
                    await target.write(data)
                elif op == 1:
                    try:
                        msg = json.loads(data)
                    except ValueError:
                        await ws.send_json({"error": "not JSON"})
                        continue
                    if "baud" in msg:
                        rate = int(msg["baud"])
                        try:
                            ans = await target.set_baud(rate)
                        except Exception as e:
                            ans = {"baud": rate, "ok": False, "error": str(e)}
                        log(f"rate {rate}: {ans}")
                        await ws.send_json(ans)
                    elif sim and "inject_event" in msg:
                        # an EVENT frame as the radio would send it next (an APRS station heard, say)
                        seq = ((hook["ev_seq"] if hook["ev_seq"] is not None else -1) + 1) & 0xFF
                        hook["ev_seq"] = seq
                        body = bytes([0x51, seq]) + bytes(msg["inject_event"])
                        log(f"test hook: injected event #{seq} kind {body[2]}")
                        await ws.send(2, cobs_encode(body + struct.pack("<H", link_crc(body))) + b"\x00")
                        await ws.send_json({"injected": seq})
                    elif self.fakeboot_mode and "reset_fake" in msg:
                        # a test's end: whatever fake has the cable (a reader, a restore) goes, the simulator's again
                        self.boot = None
                        self.rebooted = False
                        heard.buf = b""
                        await ws.send_json({"reset": True})
                    elif sim and "hello_protocol" in msg:
                        self.next_hello = None if msg["hello_protocol"] is None else int(msg["hello_protocol"]) & 0xFF
                        await ws.send_json({"hello_protocol": self.next_hello})
                    elif sim and "drop_ui" in msg:
                        hook["drop_ui"] = int(msg["drop_ui"])
                        await ws.send_json({"dropping": hook["drop_ui"]})
                    else:
                        await ws.send_json({"error": "unknown control message"})

        task = asyncio.create_task(from_ws())
        done, _ = await asyncio.wait({task, gone}, return_when=asyncio.FIRST_COMPLETED)
        if gone in done:
            log(f"{target.name} went away: {gone.result()}")
            try:
                await ws.send_json({"closed": gone.result()})
                await ws.send(8, struct.pack(">H", 1011))
            except ConnectionError:
                pass
        task.cancel()
        await target.close()
        log(f"{peer} disconnected")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--serial", metavar="PORT", help="a serial port, e.g. /dev/cu.usbserial-114220 (115200 8N1)")
    g.add_argument("--tcp", metavar="HOST:PORT", help="the simulator's cable, e.g. 127.0.0.1:7300")
    g.add_argument("--tcp-bt", metavar="HOST:PORT",
                   help="the simulator's Bluetooth side (ferrite-sim --bt-tcp PORT), paced as the BT513 is")
    g.add_argument("--hid", nargs="?", const="", metavar="PATH",
                   help="an RM-08 on USB (HID 2E3C:5745; hidapi's PATH when there are several): 64-byte reports")
    g.add_argument("--fake-rm08", metavar="HOST:PORT",
                   help="a fake RM-08 on USB (tools/fakerm08.py) in front of the simulator's cable")
    ap.add_argument("--fake-rm08-state", metavar="STATE.json",
                    help="the fake RM-08's chip, stock image, icons and timing (tools/fakerm08.py); its results beside it")
    ap.add_argument("--fake-rm08-mode", choices=("ferrite", "stock", "bootloader", "reader", "restorer"), default="ferrite",
                    help="what the fake RM-08 runs at the start (default ferrite)")
    ap.add_argument("--port", type=int, default=8765, help="the WebSocket's port on 127.0.0.1 (default 8765)")
    ap.add_argument("--baud", type=int, default=115200, help="the serial rate to start at (default 115200)")
    ap.add_argument("--allow-origin", action="append", default=[], metavar="ORIGIN",
                    help="also allow pages from this origin (e.g. https://console.ferritefw.dev)")
    ap.add_argument("--touch", nargs="?", const="", metavar="CODE",
                    help="with --hid or --fake-rm08: answer as a Ferrite Touch panel's relay does (ws://HOST/bridge, "
                         "?token=CODE checked when given, its refusals and its hello's name)")
    ap.add_argument("--touch-no-radio", action="store_true",
                    help="with --touch: refuse as a panel with no radio on its USB")
    ap.add_argument("-v", "--verbose", action="store_true", help="log every byte")
    ap.add_argument("--fakeboot", metavar="MODE.json",
                    help="the simulator only: a fake bootloader takes the cable after REBOOT (tools/fakeboot.py)")
    a = ap.parse_args()
    if a.fakeboot and not a.tcp:
        ap.error("--fakeboot is for the simulator's cable (--tcp) only: a radio has its own bootloader")
    if a.serial:
        make = lambda: SerialTarget(a.serial, a.baud)  # noqa: E731
        what = f"serial {a.serial}"
    elif a.hid is not None:
        make = lambda: HidTarget(a.hid or None)  # noqa: E731
        what = f"RM-08 USB {a.hid or 'the one 2E3C:5745'}"
    elif a.fake_rm08:
        host, _, port = a.fake_rm08.rpartition(":")
        fake = fakerm08.FakeRM08(None, None, log=log, mode=a.fake_rm08_mode, state_path=a.fake_rm08_state)
        make = lambda: FakeRm08Target(host or "127.0.0.1", int(port), fake)  # noqa: E731
        what = f"fake RM-08 USB ({a.fake_rm08_mode}) -> tcp {a.fake_rm08}"
    else:
        host, _, port = (a.tcp or a.tcp_bt).rpartition(":")
        kind = TcpTarget if a.tcp else BtTarget
        make = lambda: kind(host or "127.0.0.1", int(port))  # noqa: E731
        what = f"tcp {a.tcp}" if a.tcp else f"bluetooth tcp {a.tcp_bt}"
    if a.touch is not None and a.hid is None and not a.fake_rm08:
        ap.error("--touch is for the RM-08's USB (--hid or --fake-rm08)")
    touch = None if a.touch is None else {"code": a.touch, "no_radio": a.touch_no_radio}
    # the hello's name says the radio's mode, as the panel's USB product does
    product = {"stock": "Custm HID", "bootloader": "KD32 Custm HID"}.get(a.fake_rm08_mode, "Ferrite")
    bridge = Bridge(make, a.allow_origin, a.verbose, a.fakeboot, touch, product)

    async def serve():
        server = await asyncio.start_server(bridge.client, "127.0.0.1", a.port)
        log(f"ws://127.0.0.1:{a.port} -> {what}")
        async with server:
            await server.serve_forever()

    try:
        asyncio.run(serve())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
