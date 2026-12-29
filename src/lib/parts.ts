// The SPI parts of an update file, `.ffw` (ferrite decision 335, UPD-21): once the new firmware runs, its parts go
// over the cable's raw writes (LINK-59 – LINK-62) as the core plans them (core/src/ffw.rs `write_plan`): each part's
// sectors erased and programmed (a sector whose CRC is right already is left alone), read back by CRC; then the layout stamp, on which the radio restarts. Console
// then asks for HELLO until the radio answers on its layout again. The plan never touches calibration, the update
// area, the layout header or the migration mark: the core refused any part aimed there before anything was written.
import { P, type FfwFile } from "./core";
import { Link, RadioError, TimeoutError } from "./link";
import { sleep, type Transport } from "./transport/types";

/** After the stamp: the radio restarts; HELLO until this runs out. */
const RESTART_WAIT_MS = 40_000;

export type PartsProgress = (message: string, done: number, total: number) => void;

/**
 * Writes `ffw`'s parts over `link` (the cable, open, past HELLO), then waits for the radio to come back on `t`.
 * `held` throws when the cable went away. Resolves to the number of 4 KB sectors that had to be written.
 * `all`: every sector is written again, the ones that are right already too.
 */
export async function writeParts(
  t: Transport,
  link: Link,
  ffw: FfwFile,
  progress: PartsProgress,
  held: () => void,
  opts: { atStamp?: "reconnect" | "return"; all?: boolean } = {},
): Promise<number> {
  const n = ffw.len();
  let skip = false; // this sector already holds its bytes
  let written = 0;
  for (let i = 0; i < n; i++) {
    const kind = ffw.kind(i);
    if (skip && (kind === "erase" || kind === "program")) continue;
    held();
    progress(kind === "stamp" ? "Stamping: the radio restarts with its parts…" : `Writing ${ffw.region(i).replace(/^spi\//, "")}`, i, n);
    if (kind === "stamp") {
      // Taken once the radio has written everything before it (`busy` until then, asked again); its answer may not
      // get out before the restart.
      try {
        await link.data(P.msg.DATA_WRITE, ffw.payload(i), 3000);
      } catch (e) {
        if (!(e instanceof TimeoutError)) throw e;
      }
      break;
    }
    if (kind === "part") {
      // UPD-16.2: tells the radio's Updating page which part this is; a firmware before it says bad argument
      try {
        await link.data(ffw.msg(i), ffw.payload(i));
      } catch (e) {
        if (!(e instanceof RadioError)) throw e;
      }
      continue;
    }
    const rest = await link.data(ffw.msg(i), ffw.payload(i));
    const want = ffw.expect(i);
    if (want >= 0) {
      const got = new DataView(rest.buffer, rest.byteOffset).getUint32(0, true);
      if (kind === "same") {
        skip = !opts.all && got === want >>> 0;
        if (!skip) written++;
        continue;
      }
      if (got !== want >>> 0) throw new Error(`${ffw.region(i)} read back differently: write the parts again (the firmware works without them meanwhile).`);
    }
  }
  // The RM-08 switches off at the stamp's restart (a reset drops its power hold, UPD-31.3): its caller asks the owner
  // to switch it on and finds it again on USB.
  if (opts.atStamp === "return") {
    link.close();
    return written;
  }
  progress("The radio restarts with its parts; connecting again…", n, n);
  link.close();
  await sleep(1000);
  if (t.setBaud) await t.setBaud(P.timing.cable_baud);
  const end = performance.now() + RESTART_WAIT_MS;
  for (;;) {
    held();
    const probe = new Link(t);
    try {
      await probe.open();
      const h = await probe.hello();
      probe.close();
      if (h.layouts && h.layouts.chip !== h.layouts.firmware) throw new Error(`The radio restarted with its data in layout ${h.layouts.chip}: open Finish the update.`);
      return written;
    } catch (e) {
      probe.close();
      if (!(e instanceof TimeoutError)) throw e;
      if (performance.now() > end) throw new Error(`The radio didn't answer in ${RESTART_WAIT_MS / 1000} s after its restart. Check its screen; connect again by hand.`);
    }
  }
}
