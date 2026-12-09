// CHAN-12 (console#46): a zone deleted from the table, its channels kept (in no zone) or deleted with it. Pure, so
// channels.svelte.ts applies it as one undo and it is tested on its own.
import type { Channel, Zone } from "./core";

export type Dropped = { zones: Zone[]; channels: Channel[]; home: number | null | undefined; gone: number };

/** Zone `number` out of the table: the zones after it move up one (their channels with them). Its channels go to no
 *  zone, or with `withChannels` out of the table too; then the home channel and the other zones' priority channels
 *  that named one of them are cleared, as deleting a channel on its own does. `gone`: how many channels went. */
export function dropZone(zones: Zone[], channels: Channel[], home: number | null | undefined, number: number, withChannels: boolean): Dropped {
  const idx = number - 1;
  const goneNums = new Set(withChannels ? channels.filter((c) => c.zone === idx).map((c) => c.number) : []);
  const clear = (n: number | null) => (n !== null && goneNums.has(n) ? null : n);
  const keptZones = zones.filter((_, i) => i !== idx).map((z, i) => ({ ...z, number: i + 1, pri1: clear(z.pri1), pri2: clear(z.pri2) }));
  const kept: Channel[] = [];
  for (const c of channels) {
    if (goneNums.has(c.number)) continue;
    const zone = c.zone === idx ? null : c.zone !== null && c.zone > idx ? c.zone - 1 : c.zone;
    kept.push(zone === c.zone ? c : { ...c, zone });
  }
  return { zones: keptZones, channels: kept, home: home != null && goneNums.has(home) ? null : home, gone: goneNums.size };
}
