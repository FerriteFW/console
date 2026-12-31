// A setup moved from one radio Ferrite runs on to the other (an RT-950 Pro's file on an RM-08, or the other way): which
// radio a file came from, and what the owner is told before a write. What doesn't carry over is the core's
// (core/src/settings.rs `moved`); every other part (channels, zones, range presets, APRS settings, the lists and the
// satellites) is the same record on both. Pure: tests/unit/moved.test.ts.

/** A setup from the other radio: that radio (its slug), and the settings that don't carry over, by menu name. */
export type Moved = { from: string; left: string[] };

/** The radio a codeplug part or a backup came from (`radio.model`, since 0.9.21: "rt950", "rm08"), "" when the file
 *  doesn't say. A settings file from before says it by its menu: only the RM-08 has MENU 0 3 9 (Bluetooth). */
export function partModel(text: string): string {
  try {
    const f = JSON.parse(text);
    if (typeof f?.radio?.model === "string") return f.radio.model;
    if (f?.format === "ferrite-console-settings" && f.settings && typeof f.settings === "object")
      return Object.keys(f.settings).some((k) => k.startsWith("0 3 9 ")) ? "rm08" : "rt950";
  } catch {
    /* the part's own reader says what's wrong with it */
  }
  return "";
}

const an = (name: string) => `${/^([AEIO]|R[MT]-)/.test(name) ? "an" : "a"} ${name}`;

/** The note: where it came from (`what`: "This file"), and what doesn't carry over to `to`. */
export function movedNote(what: string, from: string, to: string, left: string[]): string {
  const start = `${what} is from ${an(from)}.`;
  return left.length
    ? `${start} Not carried over: ${left.join(", ")}. This ${to} keeps its own for these; the rest carries over.`
    : `${start} All of it carries over to this ${to}.`;
}

type Ch = { number: number; name: string; rx: string; duplex: string; offset: string; rx_only: boolean };

/** The channels that transmit on 1.25 m (200 to 300 MHz): the RM-08's factory calibration may have nothing there, and
 *  Ferrite then refuses the key-up (CAL-6.1). */
export function on125(channels: Ch[]): string[] {
  const tx = (c: Ch) => {
    const [rx, off] = [parseFloat(c.rx), parseFloat(c.offset) || 0];
    return c.duplex === "split" ? off : c.duplex === "+" ? rx + off : c.duplex === "-" ? rx - off : rx;
  };
  return channels.filter((c) => !c.rx_only && tx(c) >= 200 && tx(c) < 300).map((c) => `Ch ${c.number} ${c.name || "(no name)"}`);
}
