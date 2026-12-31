// Decoders › ACARS's pure part (ferrite ACARS-13, LINK-77; unit-tested in tests/unit/acars.test.ts): the radio's
// ACARS list read over the link, the header then each message, a long joined message's text in steps (194
// characters an answer, ACARS-2.4); a message already read whole keeps its text. Then what the page shows: the rows
// with text only (the radio's ✱, ACARS-4.2), who sent it, the text's first line, and a data report's kind and size
// in place of its text (ACARS-4.3). The bytes are read by the core (core/src/acars.rs); this takes its parsers so
// the tests can run the loop on the core's own bytes or on fakes.
import type { AcarsHead, AcarsMessage } from "./core";

/** A message as the page keeps it: dated on this computer's clock from its age at the read, with its whole text. */
export type AcarsRow = AcarsMessage & { at: number; key: string };

/** The same message read again (its age drifts a second between reads): who, what and how long, to 10 s. */
export const keyOf = (m: AcarsMessage, at: number): string =>
  [m.reg, m.flight, m.msgno, m.label, m.block, m.text_len, Math.round(at / 10_000)].join("|");

/** `ACARS` asked with nothing (the header), or a message's index (0 the newest) and a text offset: the answer. */
export type AcarsAsk = (index?: number, offset?: number) => Promise<Uint8Array>;
export type AcarsParse = { head: (b: Uint8Array) => AcarsHead | null; message: (b: Uint8Array) => AcarsMessage | null };

/**
 * The header and every message, newest first, each with its whole text: a text longer than one answer is read on
 * from where the last stopped. `known` (the rows read before) gives back a message's text without reading it again.
 * A `not found` part-way (the list moved) is thrown for the caller to read again.
 */
export async function readAcars(ask: AcarsAsk, parse: AcarsParse, known: AcarsRow[] = [], now = Date.now()): Promise<{ head: AcarsHead; rows: AcarsRow[] }> {
  const head = parse.head(await ask());
  if (!head) throw new Error("The radio's ACARS answer was too short.");
  const kept = new Map(known.map((r) => [r.key, r]));
  const rows: AcarsRow[] = [];
  for (let i = 0; i < head.count; i++) {
    const m = parse.message(await ask(i, 0));
    if (!m) break;
    const at = now - m.ago_s * 1000;
    const key = keyOf(m, at);
    const k = kept.get(key);
    if (k && k.text.length >= m.text_len) m.text = k.text;
    else {
      // each byte is one character (core/src/acars.rs `text`), so the text's length is the offset to ask from
      while (m.text.length < m.text_len) {
        const more = parse.message(await ask(i, m.text.length));
        if (!more?.text) break;
        m.text += more.text;
      }
    }
    rows.push({ ...m, at, key });
  }
  return { head, rows };
}

/** Has words for people: text, and not a data report (ACARS-4.2's filter: ✱ on the radio). */
export const hasWords = (m: AcarsMessage): boolean => m.text_len > 0 && !m.data;

/** The rows shown: all, or with "Only messages with text" those with words. */
export const shownRows = <T extends AcarsMessage>(rows: T[], textOnly: boolean): T[] => (textOnly ? rows.filter(hasWords) : rows);

/** Who: the flight, else the registration. */
export const who = (m: AcarsMessage): string => m.flight || m.reg || "?";

/** The text's first line with something in it, trimmed. */
export const firstLine = (text: string): string =>
  text
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .find((l) => l) ?? "";

/** A row's text column: the first line; a data report's kind and size (ACARS-4.3); else what the label means. */
export function rowText(m: AcarsMessage): string {
  if (m.data) return `${m.kind || "Data"} · ${m.text_len} ${m.text_len === 1 ? "character" : "characters"}`;
  return m.text_len > 0 ? firstLine(m.text) : m.meaning;
}

/** The airline's name from the list (by the flight's two-letter code), else "". */
export const airlineOf = (m: AcarsMessage, names: Record<string, string>): string => (m.airline && names[m.airline]) || "";

/** MHz as the radio shows it (3 decimals). */
export const mhz = (hz: number): string => (hz / 1e6).toFixed(3);
