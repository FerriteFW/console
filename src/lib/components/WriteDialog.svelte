<script lang="ts">
  import { modal } from "../modal";
  // The write's steps: the backup read (kept in memory, LINK-21.2), the diff with ferrite's own checks, the write on confirm,
  // and the read back.
  import { channels, writeCount, type Lost } from "../channels.svelte";
  import type { Change } from "../core";
  import KeptBackup from "./KeptBackup.svelte";
  import MovedNote from "./MovedNote.svelte";
  import { on125 } from "../moved";
  import { radio } from "../radio.svelte";

  const w = $derived(channels.write);
  /** The radio against the table's read (console#254). */
  const s = $derived(w?.step === "review" ? w.since : null);
  const lostName = (c: Lost) =>
    c.what === "home"
      ? `the home channel (${c.number})`
      : `${c.what === "zone" ? "zone" : c.what === "preset" ? "preset" : "Ch"} ${c.number} ${c.name || "(no name)"}${c.kind === "deleted" ? " (deleted)" : c.kind === "added" ? " (put back)" : ""}`;
  const some = (l: string[]) => (l.length > 12 ? `${l.slice(0, 11).join(", ")} and ${l.length - 11} more` : l.join(", "));
  /** The table's channels an RM-08 may not transmit on (said with the note that the table is from another radio). */
  const onRm08 = $derived(w?.step === "review" && radio.model?.slug === "rm08" ? on125(channels.table.channels) : []);
  const plan = $derived(w && w.step !== "backup" ? w.plan : null);
  /** The range presets' part rides along: their changes and problems shown with the channels'. */
  const pre = $derived(w && w.step !== "backup" ? w.presets : null);
  const problems = $derived([...(plan?.problems ?? []), ...(pre?.problems ?? [])]);
  const changes = $derived([...(plan?.changes ?? []), ...(pre?.changes ?? [])]);
  /** console#55, #104: channels that only change number (a renumber, insert or move). Their record diffs (written at
   *  the new number, deleted at the old) show as one "moved" line each instead. */
  const moves = $derived(plan?.moves ?? []);
  const movedName = $derived(new Map((channels.table.channels ?? []).map((c) => [c.number, c.name])));
  const listed = $derived.by(() => {
    const to = new Set(moves.map((m) => m.to));
    const from = new Set(moves.map((m) => m.from));
    return changes.filter((c) => c.what !== "channel" || !((c.kind !== "deleted" && to.has(c.number)) || (c.kind === "deleted" && from.has(c.number))));
  });
  const groups = $derived.by(() => {
    const c = listed;
    const of = (k: Change["kind"]) => c.filter((x) => x.kind === k);
    return [
      { kind: "added", title: "Added", items: of("added") },
      { kind: "changed", title: "Changed", items: of("changed") },
      { kind: "deleted", title: "Deleted", items: of("deleted") },
    ].filter((g) => g.items.length);
  });
  const names: Record<string, string> = {
    rx: "RX",
    tx: "TX",
    rx_tone: "RX tone",
    tx_tone: "TX tone",
    rx_only: "RX only",
    end_tone: "end tone",
    scan_all: "scan all",
    by_distance: "by distance",
    pri1: "priority 1",
    pri2: "priority 2",
    keep: "other flags",
    low: "start",
    high: "end",
    skipped: "skipped",
  };
  /** The change list's one-line summary (the list itself is folded: most writes don't need reading row by row). */
  const summary = $derived(
    [
      ...(moves.length ? [`${moves.length} moved`] : []),
      ...groups.map((g) => `${g.items.length} ${g.title.toLowerCase()}`),
      ...(w && w.step !== "backup" && w.home ? ["home channel"] : []),
    ].join(" · "),
  );
  let listOpen = $state(false);
  // Every write starts folded, unless it undoes something on the radio (console#254).
  const undoes = $derived(!!s?.lost.length);
  $effect(() => {
    listOpen = !!w && undoes;
  });
  const whatName = (c: Change) => (c.what === "zone" ? "Zone" : c.what === "preset" ? "Preset" : "Ch");
  /** LINK-53: the radio can't store positions: the write leaves them out and says so once. */
  const canGo = $derived(!!w && w.step === "review" && !problems.length && writeCount(w) > 0 && (!w.since.lost.length || w.sure) && (!w.since.conflicts.length || !!w.since.take));
</script>

{#if w}
  <div class="overlay" role="presentation">
    <div class="dialog card" role="dialog" aria-modal="true" aria-labelledby="write-title" use:modal={w.step === "review" || w.step === "done" ? () => channels.closeWrite() : undefined}>
      <h2 id="write-title">Write to the radio</h2>

      {#if w.step === "backup"}
        <p>Reading the radio for a backup first…</p>
        {#if channels.progress}
          <div class="bar"><div style:width={`${(100 * channels.progress.done) / Math.max(1, channels.progress.total)}%`}></div></div>
          <p class="sub">{channels.progress.label}</p>
        {/if}
      {:else if w.step === "review"}
        <KeptBackup kept={w.kept} what="channels and zones" close={() => channels.closeWrite()} />
        <MovedNote what="This table" from={channels.model} more={onRm08.length ? `An RM-08 may refuse to transmit on 1.25 m: ${some(onRm08)}.` : ""} />
        {#if s && (s.other !== null || s.lost.length)}
          <div class="undo" data-k="undo">
            <p>
              <b
                >{s.other !== null
                  ? `This is a different radio: the table was read from ${s.other}.`
                  : s.unread
                    ? "This table wasn't read from this radio."
                    : "The radio changed since the table was read."}</b
              >
              {#if s.lost.length}Writing the table replaces or deletes on the radio: {some(s.lost.map(lostName))}.{:else}Nothing on it would be replaced or deleted.{/if}
            </p>
            {#if s.lost.length}
              <label><input type="checkbox" checked={w.sure} onchange={(e) => channels.agree(e.currentTarget.checked)} /> Write anyway</label>
            {/if}
          </div>
        {/if}
        {#if s && (s.kept.length || s.keptZones.length || s.keptPresets)}
          <p class="note" data-k="kept-theirs">
            Changed on the radio since the read, and left as it is there: {some([
              ...s.kept.map((c) => `Ch ${c.number} ${c.name || "(no name)"}${c.how === "changed" ? "" : ` (${c.how})`}`),
              ...s.keptZones.map((z) => `zone ${z}`),
              ...(s.keptPresets ? ["the range presets"] : []),
            ])}.
          </p>
        {/if}
        {#if s?.conflicts.length}
          <div class="undo" data-k="conflicts">
            <p><b>Changed both here and on the radio:</b> {some(s.conflicts.map((c) => `Ch ${c.number} ${c.name || "(no name)"} (${c.here} here, ${c.there} on the radio)`))}.</p>
            <label><input type="radio" name="take" checked={s.take === "radio"} onchange={() => channels.settle("radio")} /> Keep the radio's</label>
            <label><input type="radio" name="take" checked={s.take === "mine"} onchange={() => channels.settle("mine")} /> Write mine</label>
          </div>
        {/if}
        {#if w.noHome}
          <p class="note">The radio didn't give its home channel: it stays as it is.</p>
        {/if}
        {#if problems.length}
          <div class="problems">
            <b>The radio would refuse {problems.length === 1 ? "this" : "these"}; fix {problems.length === 1 ? "it" : "them"} first:</b>
            <ul>
              {#each problems as p, i (i)}<li>{p.what === "set" ? "" : `${p.what === "preset" ? "range preset" : p.what}${p.number ? ` ${p.number}` : "s"}: `}{p.error}</li>{/each}
            </ul>
          </div>
        {/if}
        {#if !changes.length && !moves.length && !w.home}
          {#if !s?.conflicts.length}
            <p>Nothing to write: the radio already holds the table.</p>
          {:else if s.take}
            <p>Nothing to write: read the radio again to have its channels here.</p>
          {/if}
        {:else}
          {#if moves.length}
            <p class="note">
              {moves.length === 1 ? "1 channel changes number" : `${moves.length} channels change number`}: each is written at its new number{plan?.ops.some((o) => o.kind === "delete" && o.what === "channel") ? ", and a number left empty is cleared" : ""}. A slot on the radio that was on a moved number tunes what's there now.
            </p>
          {/if}
          <details class="diff" bind:open={listOpen}>
            <summary><b>{summary}</b><span class="more">{listOpen ? "Hide the list" : "Show the list"}</span></summary>
            {#if moves.length}
              <h3 class="changed">Moved ({moves.length})</h3>
              <ul>
                {#each moves as m (m.from)}
                  <li>
                    <span class="what">Ch {m.from} → {m.to}</span>
                    <span class="nm">{movedName.get(m.to) || "(no name)"}</span>
                  </li>
                {/each}
              </ul>
            {/if}
            {#each groups as g (g.kind)}
              <h3 class={g.kind}>{g.title} ({g.items.length})</h3>
              <ul>
                {#each g.items as c (c.what + c.number)}
                  <li>
                    <span class="what">{whatName(c)} {c.number}</span>
                    <span class="nm">{c.name || "(no name)"}</span>
                    {#if c.fields.length}
                      <span class="fields">
                        {#each c.fields as f (f.field)}
                          <span class="f"><i>{names[f.field] ?? f.field}</i> <s>{f.from || "–"}</s> → <b>{f.to || "–"}</b></span>
                        {/each}
                      </span>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/each}
            {#if w.home}
              <h3 class="changed">Home channel</h3>
              <ul>
                <li class="home">
                  <span class="what">Home</span>
                  <span class="fields"><span class="f"><s>{w.home.from ?? "none"}</s> → <b>{w.home.to ?? "none"}</b></span></span>
                </li>
              </ul>
            {/if}
          </details>
        {/if}
        <div class="actions">
          <button class="btn" onclick={() => channels.closeWrite()}>Cancel</button>
          <button class="btn primary" disabled={!canGo} onclick={() => channels.commitWrite()}>
            Write {writeCount(w)} {writeCount(w) === 1 ? "change" : "changes"}
          </button>
        </div>
      {:else if w.step === "writing"}
        <p>Writing {w.done} of {writeCount(w)}… The radio shows its progress; BACK there cancels.</p>
        <div class="bar"><div style:width={`${(100 * w.done) / Math.max(1, writeCount(w))}%`}></div></div>
        {#if channels.progress}<p class="sub">{channels.progress.label}</p>{/if}
      {:else}
        {#if w.error}
          <p class="err">Stopped after {w.written} of {writeCount(w)}: {w.error}</p>
          <p class="sub">The table keeps your edits; the radio's set has been read again, so Write shows what is left.</p>
        {:else if w.verified}
          <p class="ok">
            Written: {writeCount(w)} {writeCount(w) === 1 ? "change" : "changes"}. Read back: the radio holds the table.
          </p>
        {:else}
          <p class="note">Written, but the read back differs from the table. The table keeps your edits; Write again shows what didn't reach the radio.</p>
        {/if}
        <KeptBackup kept={w.kept} what="channels and zones" written close={() => channels.closeWrite()} />
        <div class="actions"><button class="btn primary" onclick={() => channels.closeWrite()}>Close</button></div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.55);
    display: grid;
    place-items: center;
    z-index: 20;
    padding: 16px;
  }
  .dialog {
    width: min(760px, 100%);
    max-height: calc(100vh - 32px);
    overflow: auto;
    box-shadow: var(--shadow);
  }
  h2 {
    margin: 0 0 12px;
    font-size: 17px;
  }
  h3 {
    margin: 14px 0 6px;
    font-size: 13px;
  }
  h3.added {
    color: var(--green);
  }
  h3.changed {
    color: var(--amber);
  }
  h3.deleted {
    color: var(--red);
  }
  p {
    margin: 0 0 10px;
  }
  .sub {
    color: var(--sub);
    font-size: 12px;
  }
  .ok {
    color: var(--green);
  }
  .note {
    color: var(--amber);
  }
  .err {
    color: var(--red);
  }
  .undo {
    border: 1px solid var(--amber);
    border-radius: 8px;
    padding: 10px 12px;
    margin-bottom: 10px;
  }
  .undo p {
    margin: 0 0 6px;
    overflow-wrap: anywhere;
  }
  .undo p:last-child {
    margin: 0;
  }
  .undo label {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    margin-right: 16px;
    cursor: pointer;
  }
  .problems {
    border: 1px solid var(--red);
    border-radius: 8px;
    padding: 10px 12px;
    margin-bottom: 10px;
    color: var(--red);
  }
  .problems ul,
  .diff ul {
    margin: 6px 0 0;
    padding-left: 0;
    list-style: none;
  }
  .diff li {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    padding: 5px 0;
    border-bottom: 1px solid var(--line);
    font-size: 13px;
  }
  .what {
    color: var(--sub);
    min-width: 64px;
  }
  .nm {
    font-weight: 500;
    min-width: 140px;
  }
  .fields {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    flex-basis: 100%;
    padding-left: 74px;
  }
  .f i {
    color: var(--sub);
    font-style: normal;
  }
  .f s {
    color: var(--dim);
  }
  .bar {
    height: 6px;
    border-radius: 3px;
    background: var(--raised);
    overflow: hidden;
    margin-bottom: 6px;
  }
  .bar div {
    height: 100%;
    background: var(--blue);
    transition: width 0.1s;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    margin-top: 16px;
  }
  .diff > summary {
    cursor: pointer;
    font-size: 13px;
    color: var(--sub);
    padding: 4px 0;
  }
  .diff > summary b {
    color: var(--text);
  }
  .diff > summary .more {
    margin-left: 6px;
    color: var(--blue);
    text-decoration: underline;
  }
</style>
