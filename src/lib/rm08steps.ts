// The RM-08's wizards (Rm08Wizard.svelte) as plain steps: which page a wizard may show, given what is done
// (rm08install.svelte.ts holds the facts and runs the jobs; this only says where the owner is). Plain TypeScript, so
// the unit tests run it with Node's type stripping.

export type WizardKind = "install" | "restore" | "update";

export const STEPS: Record<WizardKind, string[]> = {
  install: ["Your radio", "Back up", "Save the backup", "Install", "Done"],
  restore: ["Backup and stock firmware", "Restore", "Done"],
  update: ["Update file", "Update", "Done"],
};

export const TITLES: Record<WizardKind, string> = {
  install: "Install Ferrite on the RM-08",
  restore: "Back to stock (RM-08)",
  update: "Update Ferrite on the RM-08",
};

/** What the pages need to know, as rm08install has it. */
export type Facts = {
  /** Install: the owner ticked that they read the warning (Ferrite on the RM-08 is experimental). */
  warned: boolean;
  /** The reader image is there (bundled or chosen). */
  readerOk: boolean;
  /** A whole-chip backup is in hand: taken now, or opened from a file. */
  backup: boolean;
  backupFromFile: boolean;
  /** The backup taken now is saved (a backup from a file needs no saving). */
  saved: boolean;
  /** Ferrite's image went in, its parts not yet (a stop, or a reload): Install goes on from there. */
  ferriteIn: boolean;
  /** Back to stock: the backup, the stock image made from it and the restorer are all there and fit (or its kept
   *  progress needs less: no restorer once the backup is written back, nothing once Radtel's firmware is in). */
  restoreFiles: boolean;
  /** Update: the update file has an RM-08 entry. */
  updateFile: boolean;
  done: { backup: boolean; install: boolean; restore: boolean; update: boolean };
};

/** The furthest page whose earlier steps are all done. */
export function reach(kind: WizardKind, f: Facts): number {
  if (kind === "install") {
    if (f.done.install) return 4;
    if (f.ferriteIn) return 3;
    if (!f.warned) return 0;
    if (f.backup && (f.backupFromFile || f.saved)) return 3;
    if (f.backup) return 2;
    return f.readerOk ? 1 : 0;
  }
  if (kind === "restore") return f.done.restore ? 2 : f.restoreFiles ? 1 : 0;
  return f.done.update ? 2 : f.updateFile ? 1 : 0;
}

/** The page a running job is on. */
export function jobPage(kind: WizardKind, job: string): number | null {
  if (kind === "install") return job === "backup" ? 1 : job === "install" ? 3 : null;
  if (kind === "restore") return job === "restore" ? 1 : null;
  return job === "update" ? 1 : null;
}

/** The page shown: the running job's, else the page the owner went to, no further than the steps done allow. */
export function shown(kind: WizardKind, page: number, f: Facts, running = ""): number {
  const j = running ? jobPage(kind, running) : null;
  if (j !== null) return j;
  return Math.max(0, Math.min(page, reach(kind, f), STEPS[kind].length - 1));
}

/** Install's backup steps are skipped with a backup from a file (or Ferrite already in). */
const skipped = (kind: WizardKind, p: number, f: Facts) => kind === "install" && (p === 1 || p === 2) && (f.backupFromFile || f.ferriteIn);

/** Next: the next page not skipped (null when the step isn't done yet). */
export function next(kind: WizardKind, page: number, f: Facts): number | null {
  let p = page + 1;
  while (skipped(kind, p, f)) p++;
  return p <= reach(kind, f) && p < STEPS[kind].length ? p : null;
}

/** Back: the page before, not skipped. */
export function back(kind: WizardKind, page: number, f: Facts): number {
  let p = page - 1;
  while (p > 0 && skipped(kind, p, f)) p--;
  return Math.max(0, p);
}
