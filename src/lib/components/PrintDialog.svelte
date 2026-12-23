<script lang="ts">
  import { modal } from "../modal";
  // Print (console#243, #49): the table's channels as a printed list, one compact table per zone, to take along.
  // Pick the zones, see the page, then the system's print dialog: window.print() in a browser; in the desktop app on
  // macOS Tauri's own window.print (the webview's print operation; core:webview:allow-print in the capabilities).
  // The sheet is moved to the end of <body> while the dialog is open, and the print styles show only it.
  import { untrack } from "svelte";
  import { channelTx, type Channel, type ChannelSet } from "../core";
  import { printGroups, zoneChoices, type ZoneKey } from "../printlist";
  import { radio } from "../radio.svelte";

  let { set, onclose }: { set: ChannelSet; onclose: () => void } = $props();

  const choices = $derived(zoneChoices(set));
  // Every zone picked to start with.
  let picked = $state<ZoneKey[]>(untrack(() => zoneChoices(set).map((z) => z.key)));
  let compact = $state(false);
  let power = $state(false);
  const call = radio.info?.callsign?.trim() ?? "";
  let title = $state(call ? `${call} channels` : "Channels");
  let error = $state("");

  const groups = $derived(printGroups(set, picked, (c: Channel) => channelTx(c)));
  const count = $derived(groups.reduce((n, g) => n + g.rows.length, 0));
  const date = new Date().toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" });

  function toggle(k: ZoneKey, on: boolean) {
    picked = on ? [...picked.filter((p) => p !== k), k] : picked.filter((p) => p !== k);
  }

  /** The node moved to the end of <body> (where the print styles find it), and taken away with the dialog. */
  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }

  async function print() {
    error = "";
    try {
      // Tauri's window.print on macOS returns a promise that rejects when the print command isn't allowed.
      await (window.print() as unknown as Promise<void> | undefined);
    } catch (e) {
      error = `The print dialog didn't open: ${(e as Error)?.message ?? e}`;
    }
  }

  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
</script>

<svelte:window onkeydown={(e) => e.key === "Escape" && onclose()} />

{#snippet sheet()}
  <div class="sheet" class:compact>
    <header>
      <h1>{title}</h1>
      <span>{date} · {plural(count, "channel")}{groups.length > 1 ? ` in ${plural(groups.length, "zone")}` : ""}</span>
    </header>
    {#each groups as g (g.key)}
      <section>
        <h2>{g.title}</h2>
        <table>
          <thead>
            <tr>
              <th class="n">Ch</th>
              <th class="name">Name</th>
              <th class="f">RX MHz</th>
              <th class="f">{compact ? "Shift / TX" : "Offset / TX"}</th>
              <th class="t">Tone</th>
              {#if !compact}<th class="m">Mode</th>{/if}
              {#if power && !compact}<th class="p">Power</th>{/if}
            </tr>
          </thead>
          <tbody>
            {#each g.rows as r (r.number)}
              <tr>
                <td class="n">{r.number}</td>
                <td class="name">{r.name}</td>
                <td class="f">{r.rx}</td>
                <td class="f">{r.tx}</td>
                <td class="t">{r.tone}</td>
                {#if !compact}<td class="m">{r.mode}</td>{/if}
                {#if power && !compact}<td class="p">{r.power}</td>{/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/each}
  </div>
{/snippet}

<div class="overlay" role="presentation">
  <div class="dialog card" role="dialog" aria-modal="true" aria-labelledby="print-title" use:modal>
    <div class="side">
      <h2 id="print-title">Print channels</h2>
      <label class="field">
        Title
        <input bind:value={title} maxlength="60" />
      </label>
      <fieldset>
        <legend>Zones</legend>
        <div class="quick">
          <button class="btn quiet" onclick={() => (picked = choices.map((z) => z.key))}>All</button>
          <button class="btn quiet" onclick={() => (picked = [])}>None</button>
        </div>
        <ul class="zones" aria-label="Zones to print">
          {#each choices as z (z.key)}
            <li>
              <label>
                <input type="checkbox" checked={picked.includes(z.key)} onchange={(e) => toggle(z.key, e.currentTarget.checked)} />
                <span class="zl">{z.label}</span>
                <span class="cnt">{z.count}</span>
              </label>
            </li>
          {/each}
        </ul>
      </fieldset>
      <label class="opt"><input type="checkbox" bind:checked={compact} /> Pocket card: smaller, fewer columns</label>
      <label class="opt" class:off={compact}><input type="checkbox" bind:checked={power} disabled={compact} /> Power column</label>
      {#if error}<p class="err" role="alert">{error}</p>{/if}
      <div class="actions">
        <button class="btn" onclick={onclose}>Cancel</button>
        <button class="btn primary" disabled={!count} onclick={print}>Print…</button>
      </div>
    </div>
    <div class="preview" aria-label="Print preview">
      {#if count}{@render sheet()}{:else}<p class="empty">Pick a zone to print.</p>{/if}
    </div>
  </div>
</div>

<div class="print-out" use:portal aria-hidden="true">{@render sheet()}</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.55);
    display: grid;
    place-items: center;
    z-index: 30;
    padding: 16px;
  }
  .dialog {
    width: min(1080px, 100%);
    height: min(760px, calc(100vh - 32px));
    display: grid;
    grid-template-columns: 280px minmax(0, 1fr);
    gap: 16px;
  }
  .side {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
  }
  .side h2 {
    margin: 0;
    font-size: 17px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    color: var(--sub);
  }
  .field input {
    font: inherit;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 4px 8px;
  }
  fieldset {
    border: 1px solid var(--line);
    border-radius: 8px;
    margin: 0;
    padding: 6px 8px 8px;
    min-height: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  legend {
    font-size: 13px;
    color: var(--sub);
    padding: 0 4px;
  }
  .quick {
    display: flex;
    gap: 6px;
  }
  .zones {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow: auto;
    min-height: 0;
    flex: 1;
  }
  .zones label {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 2px 0;
    font-size: 13px;
  }
  .zl {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cnt {
    color: var(--dim);
    font-variant-numeric: tabular-nums;
  }
  .opt {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 13px;
  }
  .opt.off {
    opacity: 0.6;
  }
  .err {
    margin: 0;
    color: var(--red);
    font-size: 13px;
  }
  .actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .preview {
    background: #8a9099;
    border-radius: 8px;
    overflow: auto;
    padding: 16px;
    min-height: 0;
  }
  .preview .sheet {
    background: #fff;
    max-width: 760px;
    margin: 0 auto;
    padding: 28px 32px;
    box-shadow: 0 2px 12px rgb(0 0 0 / 0.35);
  }
  .empty {
    color: #fff;
    text-align: center;
    margin-top: 40px;
  }
  @media (max-width: 760px) {
    .dialog {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
      height: calc(100vh - 32px);
    }
  }

  /* The page itself: black on white, one compact table per zone. */
  .sheet {
    color: #000;
    font: 10pt/1.25 system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  .sheet header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    border-bottom: 1.5pt solid #000;
    padding-bottom: 4pt;
    margin-bottom: 8pt;
  }
  .sheet h1 {
    margin: 0;
    font-size: 14pt;
  }
  .sheet header span {
    font-size: 9pt;
  }
  .sheet section {
    margin-bottom: 10pt;
  }
  .sheet h2 {
    margin: 0 0 2pt;
    font-size: 11pt;
    break-after: avoid;
  }
  .sheet table {
    width: 100%;
    border-collapse: collapse;
  }
  .sheet thead {
    display: table-header-group;
  }
  .sheet th {
    text-align: left;
    font-size: 8pt;
    font-weight: 600;
    border-bottom: 0.75pt solid #000;
    padding: 1pt 4pt;
  }
  .sheet td {
    border-bottom: 0.5pt solid #bbb;
    padding: 1.5pt 4pt;
    white-space: nowrap;
  }
  /* Fixed widths, so every zone's table lines up; the name takes the rest. */
  .sheet table {
    table-layout: fixed;
  }
  .sheet th,
  .sheet td {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sheet .n {
    width: 3.2em;
  }
  .sheet .f {
    width: 7em;
  }
  .sheet .t {
    width: 8.5em;
  }
  .sheet .m {
    width: 3.8em;
  }
  /* "Power" in the header's bold is wider than "NFM": its own width, so it isn't cut to "Po…". */
  .sheet .p {
    width: 4.8em;
  }
  .sheet tr {
    break-inside: avoid;
  }
  .sheet .n,
  .sheet .f {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  /* The pocket card: small type in two columns, to fold. */
  .sheet.compact {
    font-size: 7pt;
    column-count: 2;
    column-gap: 12pt;
  }
  .sheet.compact header {
    column-span: all;
  }
  /* A zone that fits stays in one column: no rows alone at the top of the next without their zone's name. */
  .sheet.compact section {
    break-inside: avoid;
  }
  .sheet.compact h1 {
    font-size: 10pt;
  }
  .sheet.compact h2 {
    font-size: 8pt;
  }
  .sheet.compact th {
    font-size: 6.5pt;
    padding: 0.5pt 2pt;
  }
  .sheet.compact td {
    padding: 0.5pt 2pt;
  }

  .print-out {
    display: none;
  }
  @media print {
    @page {
      margin: 12mm;
    }
    :global(html),
    :global(body) {
      background: #fff !important;
      color: #000 !important;
      height: auto !important;
      overflow: visible !important;
    }
    :global(body > :not(.print-out)) {
      display: none !important;
    }
    .print-out {
      display: block;
    }
  }
</style>
