<script lang="ts">
  import RadioPick from "../components/RadioPick.svelte";
  import { radioPick } from "../radiopick.svelte";
  import { RM08_BUILD } from "../rm08build";
  import NotOnThisRadio from "../components/NotOnThisRadio.svelte";
  import Rm08Start from "../components/Rm08Start.svelte";
  import { radio as rm08Radio } from "../radio.svelte";
  import { RM08 } from "../core";
  import { rm08install } from "../rm08install.svelte";
  // Firmware › Back to stock: Ferrite off a radio (BACKUP-7, BACKUP-8, decision 263). The flow is install.svelte.ts's
  // restore (the backup into Ferrite's own ranges over the link, never calibration or the update area, then the
  // owner's stock .BTF through the bootloader); the plan and the ID checks are the core's.
  import { install as I } from "../install.svelte";
  import { markerWord } from "../core";
  import { Eta, etaText } from "../eta";
  import { radio } from "../radio.svelte";
  import { bridgeEnabled } from "../transport/bridge";

  const bridge = bridgeEnabled();
  void I.load();

  const elsewhere = $derived(!I.connected && radio.phase !== "idle" && radio.phase !== "updating");
  const cableOk = $derived(radio.available().cable === true);

  async function picked(kind: "stock" | "backup" | "icons", e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const files = Array.from(el.files ?? []);
    el.value = "";
    if (files.length) await I.pickFile(kind, files);
  }
  async function dropped(kind: "stock" | "backup" | "icons", e: DragEvent) {
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) await I.pickFile(kind, files);
  }
  const kb = (n: number) => `${Math.round(n / 1024)} KB`;
  /** Seconds left beside the percentage. */
  const eta = new Eta();
  const left = $derived(eta.left(I.done, I.total));
</script>

<RadioPick busy={I.running || I.connected || I.restoreStep !== "idle"} />
<!-- the page's own steps: once a radio is picked (or connected), and not a locked one; always while its job has
     started (the pick never hides a running backup, its save, an install or an update) -->
{#if radioPick.ready || I.running || I.connected || I.restoreStep !== "idle"}
{#if RM08_BUILD && (rm08Radio.shownModel?.id === RM08 || (!rm08Radio.shownModel && !rm08Radio.cableSession && (rm08install.holds || rm08install.chosen)))}
<Rm08Start kind="restore" />
{:else}
<NotOnThisRadio
  can={(m) => m.install}
  why={(m) =>
    `This page writes your backup and the stock firmware through the RT-950 Pro's bootloader on the programming cable. The ${m.name} goes back to stock with Radtel's own .binX for it (Console doesn't include stock firmware) through the Firmware page's update. Its stock settings stay in the radio: Ferrite on the ${m.name} doesn't write them.`}
  go={{ href: "#/firmware", text: "Firmware" }}>
<div class="page">
  <section class="card" aria-label="Back to stock">
    <h1>Back to stock</h1>
    <p>For a radio that should go back to its stock firmware. Console writes your backup back (never calibration or the update area), then installs your stock firmware. A radio running Ferrite does it itself; one on stock, nicFW, or a Ferrite that won't start gets a small restorer through the bootloader first (“Start from the bootloader”).</p>

    <h2>1. Your files</h2>
    <div class="two">
      <label class="drop" ondragover={(e) => e.preventDefault()} ondrop={(e) => dropped("backup", e)}>
        <input type="file" accept=".fbin,.bin" hidden aria-label="Backup file" onchange={(e) => picked("backup", e)} />
        <span class="what">Your backup (.fbin, or an older .bin)</span>
        <span>{I.restoreBackup ? I.restoreBackup.name : "Drop it here, or click to choose"}</span>
      </label>
      <label class="drop" ondragover={(e) => e.preventDefault()} ondrop={(e) => dropped("stock", e)}>
        <input type="file" accept=".btf,.BTF" hidden aria-label="Stock firmware for Back to stock" onchange={(e) => picked("stock", e)} />
        <span class="what">The stock firmware (.BTF)</span>
        <span>{I.stock ? I.stock.name : I.restoreStockVersion ? `Choose ${I.restoreStockVersion}, from the radio maker's website` : "From the radio maker's website: drop it here, or click"}</span>
      </label>
    </div>
    <!-- BACKUP-17: the stock version this backup is from. Another one works too, so it's a hint, never a refusal. -->
    {#if I.restoreBackup}
      <p class={I.restoreStockSame === false ? "warn" : "sub"} data-k="restore-stock-version">
        {#if I.restoreStockSame}
          The stock firmware you chose is the one this backup is from{I.stockFile?.version ? ` (${I.stockFile.version})` : ""}.
        {:else if I.restoreStockSame === false}
          This backup is from {I.restoreStockVersion ? `stock ${I.restoreStockVersion}` : "another stock version"}; the file you chose is {I.stockFile?.version ?? "a different one"}. It still works, but the radio won't be on the version it had.
        {:else if I.restoreStockVersion}
          This backup is from a radio on stock <strong>{I.restoreStockVersion}</strong>: choose that .BTF to get back what it had.
        {:else}
          This backup doesn't say which stock version the radio had. Any stock .BTF for the RT-950 Pro works; the newest is a good choice.
        {/if}
      </p>
    {/if}
    <label class="drop icons" ondragover={(e) => e.preventDefault()} ondrop={(e) => dropped("icons", e)}>
      <input type="file" accept=".bin" hidden aria-label="Menu icons file" onchange={(e) => picked("icons", e)} />
      <span class="what">Stock's menu icons (optional)</span>
      <span data-k="restore-icons">
        {#if I.restoreIconsFrom === "backup"}
          Kept with this backup: they go back too.
        {:else if I.restoreIconsFrom === "file"}
          From the icons file: they go back too.
        {:else}
          Not with this backup (an older .bin, or a radio that had Ferrite before it). Stock's main-menu tiles are in the radio's own flash, which every Ferrite install writes over: without an icons file (Install's "Save them as a file…", from a radio that never had Ferrite) the tiles stay blank on stock. Drop one here.
        {/if}
      </span>
    </label>
    {#if I.restoreIconsError}<p class="warn">{I.restoreIconsError}</p>{/if}
    <!-- BACKUP-12.3: Radtel's V0.30 ICON image is long enough to cover the tiles' place, so it is sent as it is with
         its own tiles (Nov 17, 2026). No link: Radtel's file, from Radtel or the dealer. -->
    <p class="sub" data-k="restore-icons-v030">
      No icons file? Radtel's V0.30 ICON firmware (<code>RT_950Pro_ICON_V0.30_261117.BTF</code>, from Radtel or your dealer) carries the menu icons itself: choose it as the stock firmware above and the tiles come back with it.
    </p>
    {#if I.restoreBackup && I.restoreBackupCheck && !I.restoreBackupCheck.problems.filter((p) => !p.startsWith("a stock phone")).length}
      <p class="sub" data-k="restore-id">
        {I.restoreBackupUid ? `Backup of radio ID ${I.restoreBackupUid}.` : "Console doesn't know which radio this backup is from: the radio's ID is asked for first."}
      </p>
      <p class="sub" data-k="restore-marker">
        {I.restoreMarker && markerWord(I.restoreMarker)
          ? `Stock's model marker ${markerWord(I.restoreMarker)} goes back too.`
          : "No stock model marker saved with this backup: stock shows its default model name."}
      </p>
    {/if}

    <h2>2. The radio</h2>
    {#if I.connected}
      <p>Connected: <span data-k="port">{I.label}</span>. Keep the cable in until this says done.</p>
      {#if !I.running && I.restoreStep !== "done"}
        <div class="row"><button class="btn quiet" onclick={() => I.disconnect()}>Disconnect</button></div>
      {/if}
    {:else if elsewhere}
      <p class="warn">Console is connected through the top bar. Back to stock holds the cable for itself: disconnect first.</p>
      <div class="row"><button class="btn" onclick={() => radio.disconnect()}>Disconnect</button></div>
    {:else}
      <p class="sub">Plug in the cable and turn the radio on.</p>
      <div class="row">
        <button class="btn primary" disabled={!cableOk || radio.phase !== "idle"} onclick={() => I.connect("cable")}>Connect cable…</button>
        {#if bridge}<button class="btn" disabled={radio.phase !== "idle"} onclick={() => I.connect("bridge")}>Bridge</button>{/if}
      </div>
      {#if !cableOk}<p class="sub">{radio.available().cable}</p>{/if}
    {/if}
    {#if I.error && I.errorAt === "connect"}<div class="banner" role="alert">{I.error}</div>{/if}

    <h2>3. Back to stock</h2>
    {#if I.restoreBlock && I.restoreStep !== "running"}<p class="sub" data-k="restore-block">{I.restoreBlock}</p>{/if}
    {#if I.restoreConfirmUid && I.restoreStep !== "running" && I.restoreStep !== "done"}
      <div class="banner warn" role="group" aria-label="Confirm the radio">
        <p>
          A backup from another radio overwrites this radio's settings and channels with that radio's. Go on only if this file is this radio's own backup.
          This radio's ID is <strong class="mono">{I.restoreConfirmUid}</strong> (Ferrite shows it under About).
        </p>
        <label class="check">Type this radio's ID: <input class="mono" type="text" autocomplete="off" spellcheck="false" aria-label="This radio's ID" bind:value={I.restoreTyped} /></label>
      </div>
    {/if}
    {#if I.restoreBattery !== null && I.restoreStep !== "running" && I.restoreStep !== "done"}
      <label class="check" data-k="restore-battery"><input type="checkbox" bind:checked={I.restoreBatteryGoOn} /> Go on anyway at {I.restoreBattery}%</label>
    {/if}
    {#if I.restoreStep !== "done" && I.restoreStep !== "running"}
      <p class="sub" data-k="restore-charge">Charge the radio to over 50% first: below 30% Console won't start.</p>
      <div class="row">
        <button class="btn primary" disabled={!!I.restoreBlock || I.running} onclick={() => I.restore()}>Back to stock</button>
      </div>
    {/if}
    {#if I.restoreSummary}<p class="sub">{kb(I.restoreSummary.bytes)} of Ferrite's storage to write back.</p>{/if}
    {#if I.restoreStep === "running"}
      <div class="progress-box" role="region" aria-label="Progress" aria-live="polite">
        <p>{I.message}</p>
        {#if I.total > 0}<progress max={I.total} value={I.done}></progress><span class="pct">{I.pct}%{etaText(left)}</span>{/if}
        <p class="warn">Keep the cable in and the radio on until this says done.</p>
      </div>
    {/if}
    {#if I.error && I.errorAt === "restore"}<div class="banner" role="alert">{I.error}</div>{/if}
    {#if I.restoreStep !== "running" && I.restoreStep !== "done"}
      <div class="row" data-k="via-restorer">
        <button class="btn" class:primary={I.restoreNoFerrite} disabled={!!I.restoreBlock || I.running || !I.connected || !I.restorerFile} onclick={() => I.restore(true)}>Start from the bootloader</button>
        <span class="sub">Not running Ferrite: turn the radio off and on when Console asks.{#if !I.restorerFile} (This copy of Console has no restorer image.){/if}</span>
      </div>
    {/if}
    <!-- BACKUP-8.1: stock alone only over ranges all written and read back, with stock already going in. -->
    {#if I.restoreStep === "failed" && I.restoreStockOnly}
      <div class="banner warn" data-k="stock-only">
        <p>Your stock data is written back and checked, and the stock firmware had started going in. Turn the radio off, hold the two lower side keys and turn it on, then:</p>
        <div class="row">
          <button class="btn" disabled={!I.connected || I.running} onclick={() => I.flashStockOnly()}>Send the stock firmware only</button>
        </div>
        <p class="sub">Or start Back to stock again: it writes and checks everything again.</p>
      </div>
    {:else if I.restoreStep === "failed" && I.restoreWrote}
      <div class="banner warn" data-k="restore-again">
        <p>Part of your stock data is written, but not all of it was written and checked. Start Back to stock again: it writes and checks everything again from your backup. If the radio doesn't start Ferrite, use “Start from the bootloader”.</p>
      </div>
    {/if}
    {#if I.restoreStep === "done"}
      <div class="good-box" role="region" aria-label="Back on stock">
        <p><strong>Done.</strong> The radio restarts on stock firmware with your stock data.</p>
      </div>
    {/if}
  </section>
</div>
</NotOnThisRadio>
{/if}
{/if}

<style>
  .page {
    display: flex;
    flex-direction: column;
    gap: 16px;
    max-width: 760px;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 18px;
  }
  h2 {
    margin: 22px 0 6px;
    font-size: 15px;
  }
  p {
    margin: 6px 0;
  }
  .row {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .mono {
    font-family: var(--mono, monospace);
    font-size: 12px;
  }
  .warn {
    color: var(--amber);
  }
  .banner {
    margin-top: 10px;
    padding: 10px 14px;
    border: 1px solid var(--red);
    border-radius: 8px;
    color: var(--red);
  }
  .banner.warn {
    border-color: var(--amber);
    color: var(--text);
  }
  .progress-box {
    margin-top: 10px;
  }
  progress {
    width: 70%;
    vertical-align: middle;
  }
  .pct {
    margin-left: 8px;
  }
  .good-box {
    margin-top: 10px;
    padding: 10px 14px;
    border: 1px solid var(--green);
    border-radius: 8px;
  }
  .drop {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 16px;
    border: 1px dashed var(--line);
    border-radius: 8px;
    text-align: center;
    cursor: pointer;
    color: var(--sub);
    overflow-wrap: anywhere;
  }
  .drop .what {
    color: var(--text);
    font-weight: 600;
  }
  .drop:hover {
    background: var(--raised);
    border-color: var(--blue);
  }
  .two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .check {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  @media (max-width: 600px) {
    .two {
      grid-template-columns: 1fr;
    }
  }
</style>
