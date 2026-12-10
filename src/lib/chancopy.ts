// Copying channels (console#206): the Duplicate row action and Ctrl/Cmd+C, Ctrl/Cmd+V on the Channels page. Pure, so
// the table (channels.svelte.ts) applies it as one undo and it is tested on its own.

type C = { number: number; zone: number | null };

/** What a copy did: the new channels (number order), the sources left out for want of a free number, and the
 *  copies that went in no zone because their source's zone was full (CHAN-35). */
export type CopyResult<Ch> = { copies: Ch[]; left: number; noZone: number };

/** Copies of `sources` (whole channels, name and all), each at the first free number after its source's, else the
 *  first free one before it, so a copy lands beside its source when it can. `used`: every number in the table;
 *  `max`: the radio's channel count (P.limits.channels). A copy stays in its source's zone while the zone has room
 *  (`zoneCounts[z]` channels now, `zoneCap` at most), else it goes in no zone. Nothing in the table changes here. */
export function copyChannels<Ch extends C>(sources: Ch[], used: Iterable<number>, max: number, zoneCounts: number[], zoneCap: number): CopyResult<Ch> {
  const taken = new Set(used);
  const counts = [...zoneCounts];
  const copies: Ch[] = [];
  let left = 0;
  let noZone = 0;
  let free = max - [...taken].filter((n) => n >= 1 && n <= max).length;
  for (const src of [...sources].sort((a, b) => a.number - b.number)) {
    if (free <= 0) {
      left++;
      continue;
    }
    let n = src.number + 1;
    while (n <= max && taken.has(n)) n++;
    if (n > max) for (n = 1; taken.has(n); n++);
    taken.add(n);
    free--;
    let zone = src.zone;
    if (zone !== null) {
      if ((counts[zone] ?? zoneCap) < zoneCap) counts[zone]++;
      else {
        zone = null;
        noZone++;
      }
    }
    copies.push({ ...structuredClone(src), number: n, zone });
  }
  copies.sort((a, b) => a.number - b.number);
  return { copies, left, noZone };
}
