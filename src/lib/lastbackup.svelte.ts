// When each radio was last backed up whole (Back up everything, console#253), kept on this computer by the radio's
// fingerprint (codeplug.ts: never its ID), with what that backup lacked. Shown with the radio's details and beside
// Back up everything.
import { sha256Hex } from "./core";
import { radio } from "./radio.svelte";

const KEY = "ferrite-console-backups";
type Last = { at: number; missing: string[] };

function stored(): Record<string, Last> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Which radio, for what is kept on this computer: its fingerprint, never its ID. */
export const idOf = (uid: number[]) => sha256Hex(new Uint8Array(uid)).slice(0, 8);

class BackedUp {
  #all = $state.raw<Record<string, Last>>(stored());

  note(uid: number[], missing: string[], at = Date.now()) {
    this.#all = { ...this.#all, [idOf(uid)]: { at, missing } };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.#all));
    } catch {
      /* not kept */
    }
  }

  /** The connected radio's last full backup, in words: "Dec 23, 2026, 14:05", "never on this computer"; "" without a
   *  radio, or one that doesn't say which it is. */
  get text(): string {
    const uid = radio.info?.uid;
    if (!uid) return "";
    const l = this.#all[idOf(uid)];
    if (typeof l?.at !== "number") return "never on this computer";
    const when = new Date(l.at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short", hourCycle: "h23" });
    return l.missing?.length ? `${when}, not all of it` : when;
  }
}

export const backedUp = new BackedUp();
