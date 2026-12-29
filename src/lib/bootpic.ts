// The boot picture (ferrite manual BOOT-20): one full-screen picture the radio shows after its logo at power-on, with
// Boot screen (MENU 0 7 3 3) at Picture. At 0x250000 in the SPI flash: a 32-byte part header, then an 8-byte head and the
// rows in RGB565 (ferrite-core's bootpic.rs). Pure: the bytes, the crop, and the raw writes (`DATA_WRITE`, LINK-60) that put
// a picture there or take it away.
import { coverRect, erase, programs, SECTOR, type Op, type Rect } from "./sstv.ts";
import { crc32 } from "./zip.ts";

export const BOOT_AT = 0x250000;
/** The sectors it has: to 0x275FFF. */
export const BOOT_SECTORS = 38;
export const PART_HEADER = 32;
export const BODY_HEAD = 8;
const MAGIC = [0x46, 0x50, 0x49, 0x43]; // "FPIC"

/** The first Ferrite with a boot picture: before it any `DATA_WRITE` there starts an update (LINK-61), so Console
 *  writes one only to this or newer. The link has no new message for it, so its protocol number says nothing. */
export const BOOT_PICTURE_FROM = "0.9.20";

export type Size = { w: number; h: number };
/** The radio's screen (its model's), and so its picture; 240 x 320 with no radio connected. */
export const screenOf = (screen?: [number, number]): Size => ({ w: screen?.[0] ?? 240, h: screen?.[1] ?? 320 });

export const bodyLen = ({ w, h }: Size) => BODY_HEAD + 2 * w * h;

/** The body: 1 (RGB565), 0, the width, the height, 0, then the rows. */
export function bodyOf(px: Uint8Array, size: Size): Uint8Array {
  if (px.length !== size.w * size.h * 2) throw new Error(`A picture is ${size.w * size.h * 2} bytes, not ${px.length}.`);
  const b = new Uint8Array(bodyLen(size));
  const d = new DataView(b.buffer);
  b[0] = 1;
  d.setUint16(2, size.w, true);
  d.setUint16(4, size.h, true);
  b.set(px, BODY_HEAD);
  return b;
}

/** The part header: "FPIC", format 1, no build ID (an update keeps the picture), the body's length and CRC-32. */
export function headerOf(body: Uint8Array): Uint8Array {
  const b = new Uint8Array(PART_HEADER);
  const d = new DataView(b.buffer);
  b.set(MAGIC);
  d.setUint16(4, 1, true);
  d.setUint32(24, body.length, true);
  d.setUint32(28, crc32(body), true);
  return b;
}

/** The body's CRC when `b` (the first 40 bytes) starts a picture for this screen, else null, as the radio reads it. */
export function pictureCrc(b: Uint8Array, size: Size): number | null {
  if (b.length < PART_HEADER + BODY_HEAD) return null;
  const d = new DataView(b.buffer, b.byteOffset, b.length);
  const head = bodyHead(size);
  const ok =
    MAGIC.every((x, i) => b[i] === x) &&
    d.getUint16(4, true) === 1 &&
    b.subarray(8, 24).every((x) => x === 0) &&
    d.getUint32(24, true) === bodyLen(size) &&
    head.every((x, i) => b[PART_HEADER + i] === x);
  return ok ? d.getUint32(28, true) : null;
}

const bodyHead = ({ w, h }: Size) => [1, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 0];

/** Every sector erased, the header's first: a removal or a write cut at any point leaves no picture. */
export const erasePlan = (): Op[] => Array.from({ length: BOOT_SECTORS }, (_, i) => erase(BOOT_AT + i * SECTOR));

/** A picture's writes: the sectors erased and the body programmed; then, once the body read back right, the header. */
export function bootPlan(body: Uint8Array): { body: Op[]; header: Op[] } {
  if (PART_HEADER + body.length > BOOT_SECTORS * SECTOR) throw new Error("The picture is too large.");
  return { body: [...erasePlan(), ...programs(BOOT_AT + PART_HEADER, body)], header: programs(BOOT_AT, headerOf(body)) };
}

/**
 * The part of a `w` x `h` picture shown: the cover crop made `zoom` times smaller (1 and up), its centre at `cx`, `cy`
 * (0 to 1 of the picture), kept inside the picture.
 */
export function cropRect(w: number, h: number, size: Size, zoom = 1, cx = 0.5, cy = 0.5): Rect {
  const c = coverRect(w, h, size.w, size.h);
  const z = Math.max(1, zoom);
  const sw = c.sw / z;
  const sh = c.sh / z;
  const at = (v: number, all: number, part: number) => Math.min(Math.max(v * all - part / 2, 0), all - part);
  return { sx: at(cx, w, sw), sy: at(cy, h, sh), sw, sh };
}
