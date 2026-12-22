// The RM-08's waits for the radio (install's and Back to stock's, rm08install.svelte.ts): the device found again pass
// after pass, each open, handshake and close with a time limit (a native call on a device that went away may never
// settle: Windows, Dec 2026), every failed pass's reason in the debug file, Cancel between passes. No Svelte state
// here, so the unit tests run it against the fake RM-08 (tests/unit/fakeRm08.ts).
import { HidTransport, UsbOpenError, type ReportPort } from "./transport/hidpipe.ts";
import { sleep } from "./transport/types.ts";

/** The time limits of one pass (ms): the device's open, the handshake, the close. The unit tests shorten them. */
export const LIMITS = { open: 5000, hello: 8000, close: 3000 };

export const STOPPED = "Stopped: the wait for the radio was cancelled. Start the step again when the radio is on.";

/** `p`, or `why` as the error after `ms` (a native call on a device that went away may never settle). */
export function within<T>(p: Promise<T>, ms: number, why: string): Promise<T> {
  return new Promise<T>((ok, no) => {
    const timer = setTimeout(() => no(new Error(why)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        ok(v);
      },
      (e) => {
        clearTimeout(timer);
        no(e);
      },
    );
  });
}

/** A wait's pass that ends the wait with this error (the radio answered as something it shouldn't be now). */
export class WaitEnds extends Error {
  readonly inner: Error;
  constructor(inner: Error) {
    super(inner.message);
    this.inner = inner;
  }
}

/** The handshake on a found device, at most LIMITS.hello (a device on its way off USB may never answer). */
export function hello(p: ReportPort): Promise<HidTransport> {
  return within(HidTransport.open(p), LIMITS.hello, `no answer to the handshake in ${Math.round(LIMITS.hello / 1000)} s`);
}

/** The device again by `again`, up to `ms`: each try at most LIMITS.open; one that finishes after that is closed,
 *  never kept. */
export async function findAgain(again: () => Promise<ReportPort>, ms: number, stopped: () => boolean, log: (s: string) => void): Promise<ReportPort> {
  const end = performance.now() + ms;
  let last: unknown = new Error("The radio didn't come back on USB.");
  while (performance.now() < end) {
    if (stopped()) throw new Error(STOPPED);
    try {
      // an opening of a device that went meanwhile (stock's start shows the device, drops it a second later and
      // shows it again; stock switched off for EXIT + BAND) may never settle (the shell's connection number keeps
      // a late one off the next one's device)
      let late = false;
      return await within(
        again().then((p) => {
          if (late) {
            log("rm08 reopen: an open given up on finished late: closed");
            void p.close().catch(() => {});
          }
          return p;
        }),
        LIMITS.open,
        "The RM-08's USB device didn't open.",
      ).catch((e) => {
        late = true;
        throw e;
      });
    } catch (e) {
      if (String(e) !== String(last)) log(`rm08 reopen: ${(e as Error).message}`);
      last = e;
      await sleep(500);
    }
  }
  throw last;
}

export type WaitOpts<T> = {
  /** The device again, up to `ms` (findAgain on the job's way to find it). */
  find: (ms: number) => Promise<ReportPort>;
  /** Cancel asked. */
  stopped: () => boolean;
  log: (s: string) => void;
  timeout?: string;
  /** Before each pass: end the wait with a value (the owner said so) or give the port to try (one the owner picked). */
  tick?: () => { value: T } | { port: ReportPort } | null;
};

/** One wait for the radio: pass after pass, the device found again (`find`) and handed to `pass`, which returns what
 *  the wait is for, throws to look again (its reason in the debug file, once each until it changes), or throws a
 *  WaitEnds to end the wait with that error. Never longer than `ms`; Cancel (`stopped`) ends it at its next pass. */
export async function waitFor<T>(what: string, ms: number, pass: (p: ReportPort) => Promise<T>, o: WaitOpts<T>): Promise<T> {
  const end = performance.now() + ms;
  let said = "";
  const why = (s: string) => {
    if (s !== said) o.log(`rm08 wait for ${what}: ${s}`);
    said = s;
  };
  while (performance.now() < end) {
    if (o.stopped()) throw new Error(STOPPED);
    const got = o.tick?.() ?? null;
    if (got && "value" in got) {
      why("ended by the owner");
      return got.value;
    }
    let p: ReportPort;
    if (got) p = got.port;
    else {
      try {
        // a few seconds a look, so Cancel and the owner's buttons are taken between looks
        p = await o.find(Math.max(1000, Math.min(5000, end - performance.now())));
      } catch (e) {
        // Cancel while a look ran out (an open that never settled): the wait's own word, not the look's
        if (o.stopped()) throw new Error(STOPPED);
        if (performance.now() >= end) throw e;
        why(`not found: ${(e as Error).message}`);
        await sleep(500);
        continue;
      }
    }
    try {
      const v = await pass(p);
      why("answered");
      return v;
    } catch (e) {
      if (e instanceof WaitEnds) {
        why(`ended: ${e.message}`);
        throw e.inner;
      }
      // The device that went with the restart (the browser hasn't dropped it yet: "Failed to write the report"),
      // off, or not up yet: try again.
      why(`opened, then: ${(e as Error).message}`);
      await within(p.close(), LIMITS.close, "close").catch(() => {});
      await sleep(500);
    }
  }
  throw new Error(o.timeout ?? `The radio didn't start ${what} in ${Math.round(ms / 60_000)} minutes. Switch it on, then start again.`);
}

/** The pass of the wait for the bootloader by EXIT + BAND at power-on (the RM-08 on stock, which can't hand over by
 *  itself): stock still answering means the owner hasn't switched it off yet; the bootloader's own answer (or no
 *  answer on two passes running: the contract's bootloader is silent) is the bootloader, opened again for the
 *  flasher; Ferrite answering ends the wait. `mute` counts the silent passes. */
export async function keysPass(p: ReportPort, mute: { n: number }): Promise<{ port: ReportPort; open: () => Promise<ReportPort> }> {
  let t: HidTransport;
  try {
    t = await hello(p);
  } catch (e) {
    if (!(e instanceof UsbOpenError)) {
      mute.n = 0;
      throw e;
    }
    mute.n = e.firmware === "silent" && !e.bootloader ? mute.n + 1 : 0;
    if (e.firmware === "stock") throw new Error("stock answered: the radio isn't switched off yet");
    if (e.firmware === "silent" && (e.bootloader || mute.n >= 2) && e.reopen) {
      const open = e.reopen;
      const port = await within(open(), LIMITS.open, "the bootloader's USB device didn't open again");
      return { port, open };
    }
    throw e;
  }
  mute.n = 0;
  await within(t.close(), LIMITS.close, "close").catch(() => {});
  throw new WaitEnds(new Error("Ferrite answered on USB, not the bootloader: start again from the Firmware page."));
}
