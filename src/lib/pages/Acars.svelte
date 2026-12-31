<script lang="ts">
  // Decoders › ACARS (ferrite ACARS-13, LINK-77, decision 588; Ferrite 0.9.15): the radio's ACARS list as its own
  // ACARS screen shows it, newest first, read over the link as Ferrite Pocket reads it; whether the radio is listening
  // and on which frequency; "Only messages with text" as the radio's ✱ (ACARS-4.2); a message picked shows its whole
  // text and fields. Read only: ACARS is started (MENU 0 3 8) and tuned on the radio. New messages come by the
  // header's event (LINK-46, mask 64) while the page is open.
  import { ago, when } from "../aprs.svelte";
  import { radio } from "../radio.svelte";
  import { acarsList as acars } from "../acarsList.svelte";
  import { airlineOf, hasWords, mhz, rowText, shownRows, who, type AcarsRow } from "../acars";

  let now = $state(Date.now());
  let picked = $state<string | null>(null);

  const connected = $derived(radio.phase === "connected");
  $effect(() => acars.use());
  $effect(() => {
    void connected; // read again on connecting, forget the radio on disconnecting
    acars.ensure();
  });
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(t);
  });

  const rows = $derived(shownRows(acars.rows, acars.textOnly));
  const sel = $derived<AcarsRow | null>(rows.find((r) => r.key === picked) ?? null);
  const head = $derived(acars.head);
  const live = $derived((radio.subMask & 64) !== 0);
  const withText = $derived(acars.rows.filter(hasWords).length);

  function copy(m: AcarsRow) {
    void navigator.clipboard?.writeText(`${who(m)} ${m.meaning}\n${m.text}`).catch(() => {});
  }
  const dir = (m: AcarsRow) => (m.up ? "From a ground station" : "From the aircraft");
</script>

<div class="pg">
  <div class="pg-bar" role="toolbar" aria-label="ACARS">
    <div class="grp">
      <button class="btn" disabled={!connected || !!acars.busy || acars.supported === false} onclick={() => acars.refresh()}>Refresh</button>
      <label class="check">
        <input type="checkbox" bind:checked={acars.textOnly} data-k="text-only" />
        Only messages with text
      </label>
    </div>
  </div>

  <div class="pg-status" aria-live="polite" data-status>
    {#if !connected}
      <span>Connect to read the ACARS messages the radio has heard.</span>
    {:else if acars.supported === false}
      <span>This radio's Ferrite ({radio.hello?.firmware || "older"}) can't share its ACARS messages yet: it needs Ferrite 0.9.15. Update it in Firmware › Update.</span>
    {:else if acars.busy}
      <span>{acars.busy}…</span>
    {:else if head}
      <span data-listening={head.listening ? 1 : 0}>
        {#if head.listening}
          <span class="dot on" aria-hidden="true"></span>Listening on {mhz(head.hz)} MHz. The slots aren't received while ACARS listens.
        {:else}
          <span class="dot" aria-hidden="true"></span>Not listening{head.hz ? ` (${mhz(head.hz)} MHz picked)` : ""}. Open ACARS on the radio (MENU 0 3 8) to hear messages; the list stays until it's turned off.
        {/if}
        <span class="dim">
          {acars.rows.length} {acars.rows.length === 1 ? "message" : "messages"}{acars.textOnly ? `, ${withText} with text` : ""}, read {ago(acars.readAt, now)}{live ? " · live" : ""}.
        </span>
      </span>
    {:else}
      <span>Reading…</span>
    {/if}
  </div>
  {#if acars.error}<div class="pg-banner">{acars.error}</div>{/if}

  {#if acars.supported !== false && (acars.readAt || acars.rows.length)}
    <div class="split" class:open={!!sel}>
      <div class="pg-scroll">
        <table class="tbl" aria-label="ACARS messages">
          <thead>
            <tr>
              <th>Heard</th>
              <th>Flight</th>
              <th>Registration</th>
              <th>Label</th>
              <th>Text</th>
            </tr>
          </thead>
          <tbody>
            {#each rows as m (m.key)}
              <tr class="row" class:picked={picked === m.key} data-acars={m.key} aria-selected={picked === m.key} onclick={() => (picked = picked === m.key ? null : m.key)}>
                <td class="nowrap" title={when(m.at)}>{ago(m.at, now)}</td>
                <td class="nowrap">
                  <!-- a button for the keyboard: its click is the row's -->
                  <button class="link mono" aria-label={`${who(m)}: show the message`}>{m.flight || "—"}</button>
                  {#if airlineOf(m, acars.airlines)}<span class="dim small air">{airlineOf(m, acars.airlines)}</span>{/if}
                </td>
                <td class="nowrap mono">{m.reg || "—"}</td>
                <td class="nowrap" title={`${m.meaning} (${m.label})`}>
                  <span class="tag" class:blue={hasWords(m)}>{m.tag}</span>
                  <span class="mono dim">{m.label}</span>
                  <span class="dim" title={dir(m)} aria-label={dir(m)}>{m.up ? "↓" : "↑"}</span>
                </td>
                <td class="text" class:dim={!hasWords(m)}>
                  {rowText(m)}
                  {#if !m.crc_ok}<span class="tag amber">CRC failed</span>{/if}
                  {#if m.repeats}<span class="dim small">heard {m.repeats + 1} times</span>{/if}
                </td>
              </tr>
            {:else}
              <tr>
                <td colspan="5" class="empty">
                  {acars.rows.length ? 'None with text: turn off "Only messages with text" to see them all.' : "No ACARS messages yet. Messages the radio hears from aircraft show here."}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
        {#if acars.rows.length}
          <p class="dim foot">The radio keeps the last 16 in its memory until it's turned off. Times are this computer's, from each message's age.</p>
        {/if}
      </div>

      {#if sel}
        <aside class="detail" aria-label="ACARS message" data-detail>
          <div class="dhead">
            <h2>
              <span class="mono">{who(sel)}</span>
              {#if airlineOf(sel, acars.airlines)}<span class="dim air">{airlineOf(sel, acars.airlines)}</span>{/if}
            </h2>
            <div class="grp">
              {#if sel.text_len}<button class="btn quiet" onclick={() => copy(sel!)}>Copy</button>{/if}
              <button class="btn quiet" aria-label="Close" onclick={() => (picked = null)}>✕</button>
            </div>
          </div>
          {#if sel.text_len}
            <pre class="msg" data-k="text">{sel.text}</pre>
            {#if sel.cut}<p class="dim small">Cut: the joined blocks ran past what the radio keeps.</p>
            {:else if sel.gaps}<p class="dim small">Blocks are missing: one was skipped, or the last never came.</p>{/if}
          {/if}
          <dl>
            <dt>Label</dt>
            <dd>{sel.data && sel.kind ? sel.kind : sel.meaning} <span class="mono dim">({sel.label})</span></dd>
            {#if sel.flight}<dt>Flight</dt><dd class="mono">{sel.flight}</dd>{/if}
            {#if sel.reg}<dt>Registration</dt><dd class="mono">{sel.reg}</dd>{/if}
            {#if sel.msgno}<dt>Message number</dt><dd class="mono">{sel.msgno}</dd>{/if}
            <dt>Direction</dt>
            <dd>{dir(sel)}</dd>
            <dt>Heard</dt>
            <dd>{when(sel.at)} ({ago(sel.at, now)}{sel.repeats ? `, ${sel.repeats + 1} times` : ""})</dd>
            <dt>Frequency</dt>
            <dd>{mhz(sel.hz)} MHz</dd>
            {#if sel.blocks > 1}<dt>Blocks joined</dt><dd>{sel.blocks}</dd>{/if}
            {#if sel.mode}<dt>Mode</dt><dd class="mono">{sel.mode}</dd>{/if}
            {#if sel.block}<dt>Block</dt><dd class="mono">{sel.block}</dd>{/if}
            <dt>CRC</dt>
            <dd>{sel.crc_ok ? "Good" : "Failed"}</dd>
            {#if sel.parity}<dt>Bad characters</dt><dd>{sel.parity}</dd>{/if}
            <dt>Text</dt>
            <dd>{sel.text_len} {sel.text_len === 1 ? "character" : "characters"}</dd>
          </dl>
        </aside>
      {/if}
    </div>
  {/if}
</div>

<style>
  .check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    cursor: pointer;
  }
  .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 6px;
    border-radius: 50%;
    background: var(--sub);
    vertical-align: middle;
  }
  .dot.on {
    background: var(--green);
  }
  .split {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    align-items: start;
  }
  .split.open {
    grid-template-columns: minmax(0, 1fr) minmax(280px, 380px);
  }
  .row {
    cursor: pointer;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .row:hover td {
    background: var(--surface);
  }
  .row.picked td {
    background: var(--raised);
  }
  .mono {
    font-family: "JetBrains Mono", ui-monospace, monospace;
  }
  .small {
    font-size: 11px;
  }
  .air {
    margin-left: 6px;
  }
  .text {
    word-break: break-word;
  }
  .text .tag,
  .text .small {
    margin-left: 6px;
  }
  .foot {
    font-size: 12px;
    margin: 0;
    padding: 8px 10px;
  }
  .detail {
    position: sticky;
    top: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
  }
  .dhead {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .dhead h2 {
    margin: 0;
    font-size: 15px;
  }
  .dhead .grp {
    display: flex;
    gap: 4px;
  }
  .msg {
    margin: 0;
    padding: 10px;
    max-height: 320px;
    overflow: auto;
    border-radius: 6px;
    background: var(--bg);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 12.5px;
    white-space: pre-wrap;
    word-break: break-word;
    user-select: text;
  }
  dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 12px;
    margin: 0;
    font-size: 13px;
  }
  dt {
    color: var(--sub);
  }
  dd {
    margin: 0;
  }
  @media (max-width: 800px) {
    .split.open {
      grid-template-columns: 1fr;
    }
    .detail {
      position: static;
    }
  }
</style>
