// Radio Settings' and APRS settings' unwritten edits, kept across visits as the channels' and lists' are (console#255):
// one IndexedDB record a page, put while it has edits, cleared once it hasn't (written, read or undone), offered again
// on the next visit; and a page closed with edits asks first.
import { loadCore, type Extras } from "./core";
import type { Moved } from "./moved";

export type KeptEdits = {
  base: Uint8Array;
  baseExtras: Extras;
  record: Uint8Array;
  extras: Extras;
  /** `base` is a read from the radio, not a file opened before any read. */
  fromRadio: boolean;
  /** The editor holds a loaded file, written whole. */
  whole: boolean;
  source: string;
  at: number;
  /** The radio the edits are for and the one `base` was read from ("" or absent: not known), and a file's from another. */
  model?: string;
  baseModel?: string;
  moved?: Moved | null;
};

type Store = { ready: boolean; restored: number; readonly pending: number; readonly record: Uint8Array | null; snapshot(): KeptEdits | null; resume(k: KeptEdits): void };

const store = (() => {
  const run = async <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await new Promise<IDBDatabase>((ok, fail) => {
      const r = indexedDB.open("ferrite-console-settings", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    try {
      return await new Promise<T>((ok, fail) => {
        const q = f(db.transaction("kv", mode).objectStore("kv"));
        q.onsuccess = () => ok(q.result);
        q.onerror = () => fail(q.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    get: (k: string) => run<KeptEdits | undefined>("readonly", (s) => s.get(k)),
    put: (k: string, v: KeptEdits) => run("readwrite", (s) => s.put(v, k)),
    clear: (k: string) => run("readwrite", (s) => s.delete(k)),
  };
})();

/** Keeps `s`'s edits under `key`, and brings the last visit's back. Pages wait for `ready` before they read. */
export function keepEdits(s: Store, key: string) {
  if (typeof indexedDB === "undefined" || typeof window === "undefined") {
    s.ready = true;
    return;
  }
  void (async () => {
    try {
      const was = await store.get(key);
      if (was) {
        await loadCore();
        if (!s.record) {
          s.resume(was);
          s.restored = s.pending;
        }
      }
    } catch {
      /* nothing kept, or storage blocked: nothing to restore */
    } finally {
      s.ready = true;
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      const snap = s.pending ? s.snapshot() : null;
      if (!s.ready) return;
      if (!snap) s.restored = 0;
      clearTimeout(timer);
      timer = setTimeout(() => void (snap ? store.put(key, snap) : store.clear(key)).catch(() => {}), 250);
    });
  });
  // A page closed with edits not written asks first.
  window.addEventListener("beforeunload", (e) => {
    if (!s.pending) return;
    e.preventDefault();
    e.returnValue = "";
  });
}
