// APRS contacts (APRS-37, APRS-42): the radio's address book as record 6, in callsign order. Read whole (1,016 at
// most); each change is written at once by callsign, then read back.
import { radio } from "./radio.svelte";

export type Contact = { call: string; name: string };

/** APRS-37: the most contacts the radio keeps (1,016 since layout 3, decision 333). */
export const MAX = 1016;
const NAME_SYMBOLS = "-./_#+&()'!";
/** A callsign as compose takes it: capitals, digits and "-", 3 to 9. */
export const callOk = (c: string) => /^[A-Z0-9-]{3,9}$/.test(c);
/** A name in the channel-name set (decision 221), others as "-", 12 at most. */
export const cleanName = (n: string) =>
  [...n.slice(0, 12)].map((c) => (/[A-Za-z0-9 ]/.test(c) || NAME_SYMBOLS.includes(c) ? c : "-")).join("");

const text = (b: Uint8Array) => new TextDecoder().decode(b.slice(0, b.indexOf(0) < 0 ? b.length : b.indexOf(0)));

function record(c: Contact, del = false): Uint8Array {
  const r = new Uint8Array(23);
  r.set(new TextEncoder().encode(c.call).slice(0, 10), 0);
  r.set(new TextEncoder().encode(cleanName(c.name)), 10);
  r[22] = del ? 1 : 0;
  return r;
}

class Contacts {
  list = $state<Contact[]>([]);
  loaded = $state(false);
  busy = $state("");
  error = $state("");
  /** Contacts opened from a file (a .ferrite's contacts.json), not on the radio yet: the page offers to write them. */
  pending = $state<{ list: Contact[]; from: string } | null>(null);

  /** A file's contacts as unwritten changes (contacts are written by callsign: adds and renames, none deleted). */
  offer(list: Contact[], from: string) {
    this.pending = { list: list.map((c) => ({ call: c.call.toUpperCase(), name: cleanName(c.name) })), from };
  }

  /** The opened contacts onto the radio (the ones compose can't take are left out), then read back. */
  async writePending() {
    const p = this.pending;
    if (!p) return;
    await this.write(p.list.filter((c) => callOk(c.call)));
    if (!this.error) this.pending = null; // refused: they stay, to try again (console#251)
  }

  /** The radio's contacts as it holds them now (the page's list is left alone). */
  async readRadio(): Promise<Contact[]> {
    const link = radio.connectedLink;
    if (!link) throw new Error("Connect to a radio first.");
    const got = await link.readMany(6, 0, MAX);
    return [...got.values()].map((r) => ({ call: text(r.slice(0, 10)), name: text(r.slice(10, 22)) }));
  }

  async read() {
    if (!radio.connectedLink) return;
    this.busy = "Reading contacts";
    this.error = "";
    try {
      this.list = await this.readRadio();
      this.loaded = true;
    } catch (e) {
      this.error = `Couldn't read the contacts: ${(e as Error).message}`;
    } finally {
      this.busy = "";
    }
  }

  /** Saves (adds or renames) and deletes, then reads back. */
  async write(save: Contact[], del: string[] = []) {
    const link = radio.connectedLink;
    if (!link) return;
    this.error = "";
    if (!this.loaded) await this.read(); // what is there counts towards the limit
    if (this.error) return;
    const gone = new Set(del);
    const after = new Set([...this.list.map((c) => c.call).filter((c) => !gone.has(c)), ...save.map((c) => c.call)]).size;
    if (save.length && after > MAX) {
      this.error = `The radio keeps ${MAX} contacts at most, and this would make ${after}: ${after - MAX} too many. Nothing was written.`;
      return;
    }
    this.busy = "Writing contacts";
    let refused = "";
    try {
      await link.writeContacts([...save.map((c) => record(c)), ...del.map((call) => record({ call, name: "" }, true))]);
    } catch (e) {
      refused = `The radio refused it: ${(e as Error).message}`;
    } finally {
      this.busy = "";
    }
    await this.read();
    if (refused) this.error = refused; // the read back mustn't clear it (console#251)
  }

  forget() {
    this.list = [];
    this.loaded = false;
  }
}

export const contacts = new Contacts();
// A page closed with a file's contacts not written asks first (console#255).
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (e) => {
    if (!contacts.pending) return;
    e.preventDefault();
    e.returnValue = "";
  });

/** A CSV of `callsign,name` lines (a header line is skipped): the contacts in it, and the lines refused. */
export function parseCsv(csv: string): { ok: Contact[]; bad: string[] } {
  const ok: Contact[] = [];
  const bad: string[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const [c = "", ...rest] = line.split(",");
    const call = c.trim().toUpperCase();
    if (!call || call === "CALLSIGN") continue;
    if (callOk(call)) ok.push({ call, name: rest.join(",").trim().replace(/^"|"$/g, "") });
    else bad.push(line);
  }
  return { ok, bad };
}
