<script lang="ts">
  import WritesNote from "../components/WritesNote.svelte";
  // Decoders › Pager (DEC-22.1, decision 491): the pages in the radio's event log (DEC-22: source Pager, LINK-42), newest first, with new ones
  // as the radio logs them (LINK-57); the capcodes heard with their counts, one clicked to see only its pages; and
  // the pager's settings (MENU 0 4 2: DEC-4, DEC-20, DEC-23), edited and written as Radio Settings' are (the same
  // record, edits and write). The log is the Event Log's (one read, one live subscription), its CSV the same.
  import { activity } from "../activity.svelte";
  import { ago, when } from "../aprs.svelte";
  import { radio } from "../radio.svelte";
  import { settings } from "../settings.svelte";
  import SettingRows from "../components/SettingRows.svelte";
  import SettingsWriteDialog from "../components/SettingsWriteDialog.svelte";
  import { capcodeCounts, filterPages, pagerGroups, pagesOf } from "../pager";
  import { pager as names } from "../lists.svelte";

  let capcode = $state<number | null>(null);
  let search = $state("");
  let now = $state(Date.now());

  const connected = $derived(radio.phase === "connected");
  $effect(() => activity.use());
  $effect(() => {
    if (connected) activity.ensure();
  });
  const live = $derived((radio.subMask & 8) !== 0);
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(t);
  });

  const pages = $derived(pagesOf(activity.shown));
  const counts = $derived(capcodeCounts(pages));
  const rows = $derived(filterPages(pages, capcode, search));

  // The settings: read with the page when there's nothing yet, as Radio Settings does.
  const busy = $derived(!!settings.busy || (!!settings.write && settings.write.step !== "review" && settings.write.step !== "done"));
  const groups = $derived(pagerGroups(settings.view?.groups ?? []));
  const dirty = $derived(settings.dirty);
  let autoRead = false;
  $effect(() => {
    if (connected && settings.ready && !settings.record && !settings.busy && !autoRead) {
      autoRead = true;
      void settings.read();
    }
    if (!connected) autoRead = false;
  });
  async function read() {
    if (settings.pending && !confirm("Read from the radio and drop the unwritten edits?")) return;
    await settings.read();
  }
  // DEC-24: the pager names (Decoders › Pager names) beside the capcodes, read with the page when there are none
  $effect(() => names.ensure());
  const nameOf = (c: number) => names.nameOf(c);
  function nameIt(c: number) {
    if (names.place(c) < 0) {
      alert("All 16 pager names are taken: clear one on Pager names first.");
      return;
    }
    location.hash = "#/decoders-pager-names";
  }
  const toSettings = () => document.getElementById("pager-settings")?.scrollIntoView({ behavior: "smooth", block: "start" });
</script>

<div class="pg">
  <WritesNote />
  <div class="pg-bar" role="toolbar" aria-label="Pages">
    <div class="grp">
      <button class="btn" disabled={!connected || !!activity.busy} onclick={() => activity.refresh()}>Refresh</button>
      <button class="btn" disabled={!rows.length} onclick={() => activity.csv(rows, "pages")} title="The pages shown, as a CSV file">Export CSV</button>
      <button class="btn quiet" onclick={toSettings}>Pager settings ↓</button>
    </div>
    <div class="grp">
      <input type="search" placeholder="Find" aria-label="Find a page" bind:value={search} />
    </div>
  </div>

  <div class="pg-status" aria-live="polite" data-status>
    {#if activity.busy}
      <span>{activity.busy}…</span>
    {:else if activity.readAt}
      <span>
        {pages.length} {pages.length === 1 ? "page" : "pages"} in the event log, read {ago(activity.readAt, now)}{rows.length !== pages.length ? ` · ${rows.length} shown` : ""}{live ? " · live" : ""}.
        Times are this computer's, from each page's age.
      </span>
    {:else if connected}
      <span>Reading…</span>
    {:else}
      <span>Connect to read the pages the radio has heard.</span>
    {/if}
  </div>
  {#if activity.error}<div class="pg-banner">{activity.error}</div>{/if}

  {#if activity.readAt || pages.length}
    <div class="split">
      <nav class="caps" aria-label="Capcodes">
        <button class="cap" class:active={capcode === null} aria-pressed={capcode === null} onclick={() => (capcode = null)}>
          <span>All capcodes</span><span class="n">{pages.length}</span>
        </button>
        {#each counts as c (c.capcode)}
          <button class="cap" class:active={capcode === c.capcode} aria-pressed={capcode === c.capcode} data-capcode={c.capcode} onclick={() => (capcode = c.capcode)}>
            <span class="num">{c.capcode}{#if nameOf(c.capcode)}<span class="cname">{nameOf(c.capcode)}</span>{/if}</span><span class="n">{c.count}</span>
          </button>
        {/each}
      </nav>
      <div class="pg-scroll">
        {#if capcode !== null}
          <p class="named" data-named>
            {#if nameOf(capcode)}Capcode {capcode} is named “{nameOf(capcode)}” on the radio's pages.{:else}Capcode {capcode} has no name.{/if}
            <button class="btn quiet" onclick={() => nameIt(capcode!)}>{nameOf(capcode) ? "Rename…" : "Name it…"}</button>
          </p>
        {/if}
        <table class="tbl" aria-label="Pages">
          <thead>
            <tr>
              <th>Time</th>
              <th>Capcode</th>
              <th>Text</th>
              <th title="The page's function bits, 0 to 3 (the text is read by what it holds: DEC-4.1)">Function</th>
              <th>Baud</th>
            </tr>
          </thead>
          <tbody>
            {#each rows as r (r.seq)}
              <tr data-seq={r.seq}>
                <td class="nowrap" title={r.at === null ? "Stored before a restart, without GPS time: the radio doesn't know when" : ago(r.at, now)}>
                  {r.at === null ? "Before restart" : when(r.at)}
                  {#if r.unread}<span class="tag blue" title="Unread on the radio">new</span>{/if}
                </td>
                <td class="num">
                  <button class="link" title="Only this capcode's pages" onclick={() => (capcode = r.id)}>{nameOf(r.id) ?? r.id}</button>
                  {#if nameOf(r.id)}<span class="dim small">{r.id}</span>{/if}
                </td>
                <td class="text">{r.text}</td>
                <td class="num">{r.y}</td>
                <td class="num">{r.x}</td>
              </tr>
            {:else}
              <tr><td colspan="5" class="empty">{pages.length ? "No page matches." : "No pages yet."}</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {/if}

  <section class="settings" id="pager-settings" aria-label="Pager settings">
    <div class="pg-bar" role="toolbar" aria-label="Pager settings">
      <div class="grp">
        <h2>Pager settings</h2>
      </div>
      <div class="grp">
        <button class="btn" disabled={!connected || busy} onclick={read} title="Read the settings record from the radio">Read from radio</button>
        <button
          class="btn primary"
          disabled={!connected || busy || !settings.record || !settings.lengthOk || !!radio.writeRefusal}
          onclick={() => settings.startWrite()}
          title={radio.writeRefusal ?? "Reads the radio's settings first (the copy is kept until Console closes), shows what changes, then writes on your OK"}
        >
          Write to radio…
        </button>
        <button class="btn quiet" disabled={!settings.pending || busy} onclick={() => settings.revert()} title="Back to what was read">Undo edits</button>
      </div>
    </div>
    <div class="pg-status">
      {#if settings.busy}
        <span>{settings.busy}…</span>
      {:else if settings.source}
        <span>{settings.source}</span>
        {#if settings.pending}<span class="dirty">· not written: {settings.pendingText} (here or in Radio Settings)</span>{/if}
      {:else if connected}
        <span>Read from radio to see the pager's settings.</span>
      {:else}
        <span>Connect to see the pager's settings.</span>
      {/if}
    </div>
    {#if settings.error}<div class="pg-banner">{settings.error}</div>{/if}
  {#if settings.lengthNote}<div class="pg-banner" data-k="length-note">{settings.lengthNote}</div>{/if}
    {#if groups.length}
      <SettingRows {groups} {dirty} refused={settings.refused} {busy} index={false} change={(id, v) => settings.change(id, v)} />
      <p class="dim foot">Decode on puts slot C in Pager mode, in place of APRS. The same settings are in Radio Settings, MENU 0 4 2.</p>
    {/if}
  </section>
</div>

<SettingsWriteDialog />

<style>
  .split {
    display: grid;
    grid-template-columns: 180px minmax(0, 1fr);
    gap: 12px;
    align-items: start;
  }
  .caps {
    display: flex;
    flex-direction: column;
    gap: 1px;
    max-height: calc(100vh - 230px);
    overflow-y: auto;
  }
  .cap {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--sub);
    font: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }
  .cap:hover {
    background: var(--surface);
    color: var(--text);
  }
  .cap.active {
    background: var(--raised);
    color: var(--text);
    font-weight: 600;
  }
  .cap .num,
  .cap .n {
    font-variant-numeric: tabular-nums;
  }
  .cap .n {
    color: var(--sub);
  }
  .cname {
    display: block;
    color: var(--sub);
    font-weight: 400;
    font-size: 12px;
  }
  .named {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 8px;
    font-size: 13px;
  }
  .small {
    font-size: 11px;
    margin-left: 4px;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--blue);
    font: inherit;
    cursor: pointer;
  }
  .text {
    word-break: break-word;
  }
  .settings {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 12px;
    scroll-margin-top: 64px;
  }
  .settings h2 {
    margin: 0;
    font-size: 15px;
  }
  .dirty {
    color: var(--amber);
  }
  .foot {
    font-size: 12px;
    margin: 0;
  }
  @media (max-width: 700px) {
    .split {
      grid-template-columns: 1fr;
    }
    .caps {
      flex-direction: row;
      flex-wrap: wrap;
      max-height: none;
    }
  }
</style>
