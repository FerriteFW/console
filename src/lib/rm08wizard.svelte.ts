// Which RM-08 wizard is open and the page the owner went to (Rm08Wizard.svelte; the steps are rm08steps.ts, the
// jobs rm08install.svelte.ts). Kept in sessionStorage, so a reload in the middle comes back into the wizard at its
// step (rm08install keeps `ferriteIn` and `chosen` the same way).
import { rm08install as R, chooseRm08, type Job } from "./rm08install.svelte";
import { back, next, shown, type Facts, type WizardKind } from "./rm08steps";

const KEY = "rm08-wizard";

function load(): { kind: WizardKind; page: number; warned?: boolean } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    return v && (v.kind === "install" || v.kind === "restore" || v.kind === "update") && typeof v.page === "number" ? v : null;
  } catch {
    return null;
  }
}

/** The facts the steps go by, from the install's state. */
export function facts(): Facts {
  return {
    warned: rm08wizard.warned,
    readerOk: !!R.reader,
    backup: !!R.backup && R.backupFrom !== "",
    backupFromFile: R.backupFrom === "file",
    saved: R.saved,
    ferriteIn: R.ferriteIn,
    restoreFiles: R.restoreReady,
    updateFile: !!R.ffwSummary,
    done: { backup: R.step.backup === "done", install: R.step.install === "done", restore: R.step.restore === "done", update: R.step.update === "done" },
  };
}

class Rm08Wizard {
  kind = $state<WizardKind | null>(load()?.kind ?? null);
  page = $state(load()?.page ?? 0);
  /** Install: the warning on its first page is ticked as read (kept over a reload, asked again next time). */
  warned = $state(load()?.warned === true);
  /** Opened again by a reload (no job runs any more: the step is started again, from where the radio is). */
  resumed = $state(!!load());

  get open() {
    return this.kind !== null;
  }

  /** The page on screen. */
  get at(): number {
    return this.kind ? shown(this.kind, this.page, facts(), R.running) : 0;
  }

  private persist() {
    try {
      if (this.kind) sessionStorage.setItem(KEY, JSON.stringify({ kind: this.kind, page: this.page, warned: this.warned }));
      else sessionStorage.removeItem(KEY);
    } catch {
      /* private mode: for this page load */
    }
  }

  start(kind: WizardKind) {
    if (R.running) return;
    chooseRm08(true);
    if (this.kind !== kind) {
      this.kind = kind;
      this.page = 0;
    }
    this.resumed = false;
    this.persist();
  }

  warn(read: boolean) {
    this.warned = read;
    this.persist();
  }

  go(page: number) {
    this.page = page;
    this.resumed = false;
    this.persist();
  }

  next() {
    if (!this.kind) return;
    const p = next(this.kind, this.at, facts());
    if (p !== null) this.go(p);
  }

  back() {
    if (!this.kind || R.running) return;
    this.go(back(this.kind, this.at, facts()));
  }

  /** Closed (never while a job runs). A finished wizard starts from its beginning next time. */
  close() {
    if (R.running || !this.kind) return;
    const k = this.kind;
    if (k === "install" && R.step.install === "done") R.forget("install");
    if (k === "restore" && R.step.restore === "done") R.forget("restore");
    if (k === "update" && R.step.update === "done") R.forget("update");
    this.kind = null;
    this.page = 0;
    this.warned = false;
    this.resumed = false;
    this.persist();
  }

  /** A job ended (rm08install's hook): a job done moves the wizard on to the step after it. */
  jobEnded(job: Job, ok: boolean) {
    if (!ok || !this.kind) return;
    if (this.kind === "install" && job === "backup") this.go(2);
    else if (this.kind === "install" && job === "install") this.go(4);
    else if ((this.kind === "restore" && job === "restore") || (this.kind === "update" && job === "update")) this.go(2);
  }
}

export const rm08wizard = new Rm08Wizard();
R.onJobEnd = (job, ok) => rm08wizard.jobEnded(job, ok);
