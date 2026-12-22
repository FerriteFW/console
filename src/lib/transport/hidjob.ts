// Runs one of the core's RM-08 jobs (core/src/rm08stock.rs: the flasher, 'U', the stock backup, leaving stock's CPS
// mode) over a ReportPort: each step says which report to send and how long to wait; this sends it and hands back the
// one reply, or the silence.
import type { Rm08Task } from "../core.ts";
import { withId, type ReportPort } from "./hidpipe.ts";

type Step = { step: "send"; report: number[]; wait_ms: number } | { step: "wait" } | { step: "done" } | { step: "failed"; why: string };

/** Reports as they come, one at a time to whoever waits. */
class Replies {
  private q: Uint8Array[] = [];
  private wake: (() => void) | null = null;

  constructor(port: ReportPort) {
    port.onReport = (r) => {
      this.q.push(withId(r));
      this.wake?.();
    };
  }

  clear() {
    this.q = [];
  }

  /** The next report before `end` (performance.now()), or null. */
  async next(end: number): Promise<Uint8Array | null> {
    for (;;) {
      const r = this.q.shift();
      if (r) return r;
      const left = end - performance.now();
      if (left <= 0) return null;
      await new Promise<void>((ok) => {
        this.wake = ok;
        setTimeout(ok, left);
      });
      this.wake = null;
    }
  }
}

/** How long one report's write may take before the job counts the device as gone. */
export const SEND_MS = 5000;

function sendWithin(port: ReportPort, r: Uint8Array, ms: number): Promise<void> {
  return new Promise<void>((ok, no) => {
    const timer = setTimeout(() => no(new Error(`The radio's USB device took no report for ${ms / 1000} s.`)), ms);
    port.send(r).then(
      () => {
        clearTimeout(timer);
        ok();
      },
      (e) => {
        clearTimeout(timer);
        no(e);
      },
    );
  });
}

export type Progress = (done: number, total: number) => void;

/** Runs a job to its end over `port`. Resolves on done; throws the job's reason on failure (or the port's). */
export async function runJob(port: ReportPort, task: Rm08Task, progress?: Progress): Promise<void> {
  const replies = new Replies(port);
  let gone: string | null = null;
  port.onClose = (why) => {
    gone = why;
  };
  let step = JSON.parse(task.start()) as Step;
  let end = 0;
  let n = 0;
  for (;;) {
    if (step.step === "done") {
      if (progress) progress(...(task.progress() as unknown as [number, number]));
      return;
    }
    if (step.step === "failed") throw new Error(step.why);
    if (gone) throw new Error(gone);
    if (step.step === "send") {
      // replies to an earlier send that came after its time are stale now (stock replies don't say which request)
      replies.clear();
      end = performance.now() + step.wait_ms;
      // a device on its way off USB may never settle a write: the job fails instead of waiting for good
      await sendWithin(port, Uint8Array.from(step.report), SEND_MS);
    }
    const r = await replies.next(end);
    step = JSON.parse(r ? task.reply(r) : task.timeout()) as Step;
    if (progress && ++n % 32 === 0) {
      const [d, t] = task.progress();
      progress(d, t);
    }
  }
}

