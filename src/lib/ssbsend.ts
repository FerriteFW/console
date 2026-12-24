// The SSB patch from one of the owner's own files, and into a radio on Ferrite (INST-10.2, INST-10.3; ferrite
// LINK-73). Shared by Firmware › Add SSB and the RM-08's install. Found here on this computer, never sent anywhere but
// the radio; nothing of it is logged.
import { P, ssbExtract, ssbWritePlan } from "./core";
import type { Link } from "./link";
import { readZip } from "./zip";

const CHECK = 3;
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** The patch in a stock firmware file (`.BTF`, the RM-08's `.binX`), a zip holding one, or an RM-08 whole-chip backup
 *  (`.fbin`: its MCU dump, stock's image under the reader); null for none. */
export async function ssbInFile(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return ssbExtract(bytes) ?? null;
  const z = await readZip(bytes).catch(() => null);
  for (const [name, b] of z ?? []) {
    const patch = /(^|\/)mcu\.bin$|\.binx$|\.btf$/i.test(name) ? ssbExtract(b) : undefined;
    if (patch) return patch;
  }
  return null;
}

/** `CHECK`: the held patch's SHA-256 (hex), "" for none. */
export async function ssbHeld(link: Pick<Link, "data">): Promise<string> {
  const r = await link.data(P.msg.SSB_WRITE, new Uint8Array([CHECK]));
  return r[0] === 1 ? hex(r.subarray(1, 33)) : "";
}

/** Sends `plan` (core's `ssb_write_plan`) and has the radio check it: "held" when it had the patch already (nothing
 *  written), else "added". Throws when it didn't go in. */
export async function ssbSend(link: Pick<Link, "data">, plan: Uint8Array[], progress: (done: number, total: number) => void = () => {}): Promise<"held" | "added"> {
  const want = hex(plan[0].subarray(5, 37));
  progress(0, plan.length);
  const begin = await link.data(P.msg.SSB_WRITE, plan[0]);
  if (begin[0] === 1) return "held";
  for (let i = 1; i < plan.length; i++) {
    progress(i, plan.length);
    await link.data(P.msg.SSB_WRITE, plan[i]);
  }
  progress(plan.length, plan.length);
  if ((await ssbHeld(link)) !== want) throw new Error("the radio's check of it failed: add it again");
  return "added";
}

/** INST-10.3: the RM-08 install's SSB, from its backup's MCU dump (`mcu`; null: the backup isn't at hand any more). The
 *  install stands without it, so a failure is told, not thrown. */
export async function ssbFromBackup(link: Pick<Link, "data">, mcu: Uint8Array | null, progress: (done: number, total: number) => void = () => {}): Promise<{ ok: boolean; line: string }> {
  const later = "USB, LSB and CW stay hidden until you add it in Firmware › Add SSB, with your backup (.fbin) or Radtel's stock firmware.";
  try {
    if (await ssbHeld(link)) return { ok: true, line: "SSB: the radio has the patch already. USB, LSB and CW work in HF mode." };
    if (!mcu) return { ok: false, line: `SSB: the backup isn't open here any more, so the patch wasn't added. ${later}` };
    const patch = ssbExtract(mcu);
    const plan = patch ? ssbWritePlan(patch) : null;
    if (!plan) return { ok: false, line: `SSB: ${patch ? "the backup's patch isn't the one Ferrite knows" : "no patch found in the backup"}. ${later}` };
    await ssbSend(link, plan, progress);
    return { ok: true, line: "SSB: the patch from your backup is in and checked. USB, LSB and CW work in HF mode." };
  } catch (e) {
    return { ok: false, line: `SSB didn't go in: ${(e as Error).message}. ${later}` };
  }
}
