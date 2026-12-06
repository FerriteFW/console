// The Install page's guards over the owner's stock data that don't need the radio (install.svelte.ts runs them):
// - BACKUP-2.1: Ferrite goes only into the radio the backup was taken from, by its MCU ID (decision 263's check, as
//   Back to stock does it).
// - BACKUP-8.1: "Send the stock firmware only" after a cut Back to stock only when every range was written and read
//   back, and stock had started going in (Ferrite can't start again and set up its storage over the restored data).

/** ferrite's base32 digits (core's `uid_key`): what an ID is written in. */
const DIGITS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** An ID as typed or shown ("n0eq8 0r081 ...") as its 20 digits, upper case, or "" when it isn't one. */
export function uidKey(s: string | null | undefined): string {
  const k = (s ?? "").replace(/[\s-]/g, "").toUpperCase();
  return k.length === 20 && [...k].every((c) => DIGITS.includes(c)) ? k : "";
}

/** The ID grouped as About shows it. */
const grouped = (k: string) => k.match(/.{5}/g)!.join(" ");

/**
 * BACKUP-2.1: why Ferrite can't go into the radio connected now, or "". `backupUid`: the ID the backup's reader gave;
 * `radioUid`: the one the radio answers now (null: it didn't answer as the reader).
 */
export function installIdProblem(backupUid: string, radioUid: string | null): string {
  const b = uidKey(backupUid);
  if (!b)
    return "The backup doesn't say which radio it is from (the reader didn't give the radio's ID), so Console can't check that this is the same radio. Take the backup again.";
  if (radioUid === null)
    return "Console couldn't read this radio's ID: it isn't answering as the reader from the backup step. Check that it is on and that it is the radio you backed up, then try again. Nothing was written.";
  const here = uidKey(radioUid);
  if (here !== b)
    return `This is a different radio (ID ${here ? grouped(here) : "unknown"}) from the one you backed up (ID ${grouped(b)}). Installing would leave it with no backup of its stock data. Take a backup of this radio first. Nothing was written.`;
  return "";
}

/** BACKUP-2.1: the radio answered with an ID that isn't the backup's (the backup is then forgotten). */
export function otherRadio(backupUid: string, radioUid: string | null): boolean {
  return radioUid !== null && !!uidKey(backupUid) && uidKey(radioUid) !== uidKey(backupUid);
}

/** How far a Back to stock got (BACKUP-8.1). */
export type RestoreProgress = {
  /** The ranges the plan writes (each ends with a read-back CRC). */
  ranges: number;
  /** The ranges whose CRC read back as the backup's. */
  verified: number;
  /** The radio accepted FINISH (it restarts into its bootloader). */
  finished: boolean;
  /** The stock image's blocks the bootloader accepted after that (the first one replaces Ferrite's start). */
  stockBlocks: number;
};

export const restoreProgress = (): RestoreProgress => ({ ranges: 0, verified: 0, finished: false, stockBlocks: 0 });

/**
 * BACKUP-8.1: the stock firmware alone may finish a cut Back to stock only when every range was written and read
 * back as the backup's, the radio accepted FINISH, and the bootloader took stock's first block right after it: then
 * Ferrite can't start again over the restored data. Anything less (a cut during the writes, a missed bootloader
 * window, which lets Ferrite start and set up its storage) needs Back to stock again.
 */
export function stockOnlyAllowed(p: RestoreProgress): boolean {
  return p.ranges > 0 && p.verified === p.ranges && p.finished && p.stockBlocks > 0;
}

/**
 * Why Back up can't start for want of a usable reader image, or "" when it can (console#102: a refused reader, such
 * as an unsigned one with Allow unsigned files off, left the button looking dead with nothing said).
 */
export function readerProblem(hasReader: boolean, problems: readonly string[] | undefined): string {
  if (!hasReader) return "This copy of Console can't take a backup: it has no reader image. Choose one under Advanced on the Install page.";
  if (!problems?.length) return "";
  return `Console can't take the backup: the reader image is refused (${problems.join("; ")}). Close this and fix it under Advanced on the Install page.`;
}

/** What a backup check says, as far as [`earlierBackupProblem`] needs it. */
export type CheckLike = { size: number; cal_crc32: string; pending_update: boolean; problems: readonly string[] };

/**
 * BACKUP-2.2 (ferrite#446): the radio's chip still holds Ferrite's storage (Ferrite, then stock again), so the new
 * backup can't be the way back to stock: the owner's backup from before Ferrite stands in, when it is a stock
 * backup of this radio (same ID, same calibration, same chip size) and nothing waits in the radio now. "" when it
 * can; else why not, in a sentence.
 */
export function earlierBackupProblem(fresh: CheckLike, radioUid: string, file: CheckLike, fileUid: string): string {
  if (fresh.pending_update)
    return "a stock phone or Bluetooth update is waiting in this radio: let stock finish or clear that update first, then back up again.";
  if (file.problems.length) return file.problems[0].replace(/^./, (c) => c.toLowerCase()) + ".";
  if (!uidKey(fileUid)) return "it doesn't say which radio it is from (an older .bin without the ID in its name): use the .fbin Console saved.";
  if (uidKey(fileUid) !== uidKey(radioUid)) return "it is another radio's backup, not this radio's.";
  if (file.size !== fresh.size) return `it is ${file.size / 1048576} MB; this radio's chip is ${fresh.size / 1048576} MB.`;
  if (!file.cal_crc32 || file.cal_crc32 !== fresh.cal_crc32) return "its calibration isn't the one on this radio now.";
  return "";
}
