// LINK-21: a record of another length than this Console's is not written; the pages say why.
/** LINK-21: a settings record of another length than this Console's isn't written. Said with what to update: the
 *  radio's firmware when its record is shorter (older), Console when it's longer (newer). "" when they match. */
export function lengthNote(radio: number, console: number): string {
  if (radio === console) return "";
  return radio < console
    ? "Write is off: this radio's firmware is older than this Console. Update the radio (Firmware › Update), then read and write again."
    : "Write is off: this radio's firmware is newer than this Console. Update Console, then read and write again.";
}
