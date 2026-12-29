// The boot picture on the radio (ferrite manual BOOT-20): read (either link), written and removed (the cable only), each
// checked by its CRC. The bytes and the writes' order: bootpic.ts.
import { P } from "./core";
import type { Link } from "./link";
import { radio } from "./radio.svelte";
import { atLeast } from "./version";
import { crc32 } from "./zip";
import { BODY_HEAD, BOOT_AT, BOOT_PICTURE_FROM, bodyLen, bodyOf, bootPlan, erasePlan, PART_HEADER, pictureCrc, screenOf } from "./bootpic";
import type { Op } from "./sstv";

/** Whether the connected radio's firmware has a boot picture (on an older one a write would start an update: LINK-61). */
export const canBoot = () => atLeast(radio.hello?.firmware ?? "", BOOT_PICTURE_FROM);

const HEAD = PART_HEADER + BODY_HEAD;

class BootPicture {
  /** The radio's picture as last read or written; null: none there; undefined: not read. */
  stored = $state.raw<Uint8Array | null | undefined>(undefined);
  /** The connection `stored` is about. */
  private of: Link | null = null;
  busy = $state("");
  error = $state("");
  notice = $state("");
  done = $state(0);
  total = $state(0);

  /** Another radio (or none) since: what was read isn't this one's. */
  look(link: Link | null) {
    if (link === this.of) return;
    this.of = link;
    this.stored = undefined;
    this.error = this.notice = "";
  }

  async read(): Promise<void> {
    await this.job("Reading the boot picture", "The boot picture didn't read", async (link) => {
      const size = screenOf(radio.model?.screen);
      const len = bodyLen(size);
      const crc = pictureCrc(await link.dataRead(BOOT_AT, HEAD), size);
      if (crc === null) {
        this.stored = null;
        return;
      }
      const body = new Uint8Array(len);
      this.total = len;
      for (let o = 0; o < len; o += P.data.READ_MAX) {
        const n = Math.min(P.data.READ_MAX, len - o);
        body.set(await link.dataRead(BOOT_AT + PART_HEADER + o, n), o);
        this.done += n;
      }
      // a picture that fails its own CRC is no picture to the radio either (BOOT-20.1)
      if (crc32(body) !== crc) throw new Error("it is damaged: write it again, or remove it");
      this.stored = body.subarray(BODY_HEAD);
    });
  }

  /** BOOT-20.5: `px` (the screen's size, RGB565) as the boot picture: the body, its read-back check, then the header. */
  async write(px: Uint8Array): Promise<void> {
    if (!this.allowed()) return;
    await this.job("Writing the boot picture", "The boot picture didn't write", async (link) => {
      const body = bodyOf(px, screenOf(radio.model?.screen));
      const plan = bootPlan(body);
      this.total = plan.body.length + plan.header.length;
      this.stored = null; // its header goes first: there is none from here until the last write
      await this.send(link, plan.body);
      if ((await link.dataCrc(BOOT_AT + PART_HEADER, body.length)) !== crc32(body)) throw new Error("it read back differently: write it again");
      await this.send(link, plan.header);
      if (pictureCrc(await link.dataRead(BOOT_AT, HEAD), screenOf(radio.model?.screen)) !== crc32(body)) throw new Error("its header read back differently: write it again");
      this.stored = px;
      this.notice = "The picture is on the radio, read back and checked. Set Boot screen (MENU 0 7 3 3) to Picture to show it.";
    });
  }

  async remove(): Promise<void> {
    if (!this.allowed()) return;
    await this.job("Removing the boot picture", "The boot picture wasn't removed", async (link) => {
      const plan = erasePlan();
      this.total = plan.length;
      this.stored = null;
      await this.send(link, plan);
      if (pictureCrc(await link.dataRead(BOOT_AT, HEAD), screenOf(radio.model?.screen)) !== null) throw new Error("it is still there: try again");
      this.notice = "The boot picture is off the radio.";
    });
  }

  private allowed(): boolean {
    this.error = this.notice = "";
    if (radio.writeRefusal) this.error = radio.writeRefusal;
    else if (!canBoot()) this.error = `A boot picture needs Ferrite ${BOOT_PICTURE_FROM} or newer.`;
    else if (!radio.wired) this.error = "A boot picture is written over the cable only, not Bluetooth: connect the radio by its cable.";
    return !this.error;
  }

  private async send(link: Link, ops: Op[]) {
    for (const op of ops) {
      await link.data(P.msg.DATA_WRITE, op.payload);
      this.done++;
    }
  }

  private async job(busy: string, failed: string, run: (link: Link) => Promise<void>) {
    const link = radio.connectedLink;
    if (!link) return;
    this.look(link);
    this.error = this.notice = "";
    this.done = this.total = 0;
    radio.busy = this.busy = busy;
    try {
      await run(link);
    } catch (e) {
      this.error = `${failed}: ${(e as Error).message}`;
    } finally {
      radio.busy = this.busy = "";
    }
  }
}

export const bootPicture = new BootPicture();
