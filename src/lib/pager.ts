// Decoders › Pager's pure part (DEC-22.1; unit-tested in tests/unit/pager.test.ts): the event log's pager records (source 1,
// LINK-42: id = capcode, x = baud, y = function; DEC-22), counted by capcode and filtered by capcode and search; and
// the pager's own settings (MENU 0 4 2, DEC-4, DEC-20, DEC-23) picked out of Radio Settings' view.
import type { SettingsGroup } from "./core";

/** The fields of an event log row the Pager tab reads. */
export type PageRow = { seq: number; source: string; id: number; x: number; y: number; text: string; name: string; mhz: string };

/** The log's name for the pager's records (core/src/log.rs SOURCES[1]). */
export const PAGER = "Pager";

/** The pager's records, in the log's order (newest first). */
export const pagesOf = <T extends PageRow>(rows: T[]): T[] => rows.filter((r) => r.source === PAGER);

export type CapcodeCount = { capcode: number; count: number };

/** Each capcode heard and its pages, the busiest first (then the lowest capcode). */
export function capcodeCounts(pages: PageRow[]): CapcodeCount[] {
  const n = new Map<number, number>();
  for (const p of pages) n.set(p.id, (n.get(p.id) ?? 0) + 1);
  return [...n].map(([capcode, count]) => ({ capcode, count })).sort((a, b) => b.count - a.count || a.capcode - b.capcode);
}

/** The pages shown: one capcode's (or every one's, `null`), holding the search text (in the capcode, text,
 *  baud or frequency; any case). */
export function filterPages<T extends PageRow>(pages: T[], capcode: number | null, search: string): T[] {
  const q = search.trim().toLowerCase();
  return pages.filter((p) => (capcode === null || p.id === capcode) && (!q || `${p.id} ${p.text} ${p.name} ${p.x} ${p.mhz}`.toLowerCase().includes(q)));
}

/** The menu number of the pager's settings (MENU 0 4 2: Pages, Decode, frequency, capcode filter, Speed). */
export const PAGER_MENU = "0 4 2";

/** Radio Settings' view cut to the pager's settings, as one group (none when the view has none). */
export function pagerGroups(groups: SettingsGroup[]): SettingsGroup[] {
  const items = groups.flatMap((g) => g.items).filter((i) => i.path === PAGER_MENU || i.path.startsWith(`${PAGER_MENU} `));
  return items.length ? [{ path: PAGER_MENU, name: "POCSAG", items: items.map((i) => ({ ...i, sub: "" })), note: "" }] : [];
}
