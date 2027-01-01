// CHIRP imports: zones made from the Comments when asked to (`commentZones`), then the imported channels whose Comment names no zone of the table go into a zone called CHIRP, the
// table's own or a new one after its zones (none left: they stay in no zone). A CHIRP file has no zones, and channels
// in no zone were easy to lose track of on the radio (a user, Nov 16, 2026). Pure: `newZone` makes the zone.

type Z = { name: string };
type C = { zone: number | null; number?: number };

/** `kept` (Merge by number): the table's channels' zones by number. A channel the table already has keeps its own
 *  zone when the file names none (CHIRP's columns can't hold one), so an export and import changes nothing; only
 *  the others go in CHIRP. */
export function intoChirpZone<Zo extends Z, Ch extends C>(
  zones: Zo[],
  channels: Ch[],
  maxZones: number,
  newZone: (n: number, name: string) => Zo,
  kept?: Map<number, number | null>,
): { zones: Zo[]; channels: Ch[] } {
  const has = (c: Ch) => c.number !== undefined && kept?.has(c.number) === true;
  const own = channels.map((c) => (c.zone === null && has(c) ? { ...c, zone: kept!.get(c.number!) ?? null } : c));
  const homeless = (i: number) => channels[i].zone === null && !has(channels[i]);
  if (!channels.some((_, i) => homeless(i))) return { zones, channels: own };
  let at = zones.findIndex((z) => z.name.trim().toLowerCase() === "chirp");
  if (at < 0) {
    if (zones.length >= maxZones) return { zones, channels: own };
    at = zones.length;
    zones = [...zones, newZone(at + 1, "CHIRP")];
  }
  return { zones, channels: own.map((c, i) => (homeless(i) ? { ...c, zone: at } : c)) };
}

/** "Make zones from Comment" (console#292), before `intoChirpZone`: each channel in no zone whose Comment names one
 *  (`names`, by channel number; the core's) goes in the zone of that name, as the channel library's do: the table's in
 *  any case, else a new one at the end. `made`: the new zones' names. `left`: the names there was no room for; their
 *  channels stay in no zone here. */
export function commentZones<Zo extends Z, Ch extends C>(
  zones: Zo[],
  channels: Ch[],
  names: Record<number, string>,
  maxZones: number,
  newZone: (n: number, name: string) => Zo,
): { zones: Zo[]; channels: Ch[]; made: string[]; left: string[] } {
  const key = (s: string) => s.trim().toLowerCase();
  const at = new Map<string, number>();
  zones.forEach((z, i) => at.has(key(z.name)) || at.set(key(z.name), i));
  const all = [...zones];
  const left = new Map<string, string>();
  const out = channels.map((c) => {
    const name = c.zone === null && c.number !== undefined ? names[c.number] : undefined;
    if (!name) return c;
    const k = key(name);
    if (!at.has(k)) {
      if (all.length >= maxZones) {
        left.set(k, left.get(k) ?? name);
        return c;
      }
      at.set(k, all.length);
      all.push(newZone(all.length + 1, name));
    }
    return { ...c, zone: at.get(k)! };
  });
  return { zones: all, channels: out, made: all.slice(zones.length).map((z) => z.name), left: [...left.values()] };
}
