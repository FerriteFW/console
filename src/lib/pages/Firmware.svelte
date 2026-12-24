<script lang="ts">
  import RadioPick from "../components/RadioPick.svelte";
  import { radioPick } from "../radiopick.svelte";
  import { RM08_BUILD } from "../rm08build";
  // Tools › Firmware Update: a Ferrite update file (.ffw, ferrite decision 335) or a bare .btf into a radio already on
  // Ferrite, over the cable. The checks and the
  // bootloader's frames are the core's (tools/btf.py and tools/flash.py, ported); the flow is firmware.svelte.ts.
  import { firmware } from "../firmware.svelte";
  import { radio } from "../radio.svelte";
  import { signatureText } from "../signature";
  import { bridgeEnabled } from "../transport/bridge";
  import UpdateWizard from "../components/UpdateWizard.svelte";
  import Rm08Firmware from "../components/Rm08Firmware.svelte";
  import { rm08install } from "../rm08install.svelte";
  import ReleaseNotes from "../components/ReleaseNotes.svelte";
  import { appUpdate, CONSOLE_DOWNLOADS } from "../updates.svelte";
  import { isTauri } from "../transport/native";
  import { olderThan } from "../version";
  import SsbCard from "../components/SsbCard.svelte";
  import { untrack } from "svelte";
  import { flavourStage, flavourName } from "../flavours";
  import FlavourGrid from "../components/FlavourGrid.svelte";

  let fileInput: HTMLInputElement;
  let wizard = $state(false);
  const bridge = bridgeEnabled();

  // A radio on another link protocol (decision 385) is connected for this page alone.
  const connected = $derived(radio.phase === "connected" || radio.phase === "outdated");
  const onCable = $derived(connected && radio.kind === "cable");
  const holding = $derived(radio.phase === "updating");
  const check = $derived(firmware.check);
  const ok = $derived(!!check && check.problems.length === 0);

  async function pick(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const files = Array.from(el.files ?? []);
    el.value = "";
    if (files.length) await firmware.pick(files);
  }

  // An update under way (or stuck in the bootloader) always shows in the wizard.
  $effect(() => {
    if (firmware.running || (firmware.stage === "failed" && holding)) wizard = true;
  });
  const bare = (v: string) => v.trim().replace(/^v/i, "");
  const mine = $derived(radio.info?.firmware ?? radio.hello?.firmware ?? "");
  const latest = $derived(firmware.check?.version ?? firmware.bundled?.version ?? "");
  // A file chosen here (not the bundled release): Advanced stays open to show its checks.
  // a file chosen by hand (Advanced), not a release Update offers: a flavour's release (ferrite-xl-tx.ffw) isn't one, so
  // picking Ferrite XL keeps the flavour cards and their way back to Standard (Alex, Dec 17, 2026)
  const chosen = $derived(firmware.byHand && !!firmware.fileName);
  // UPD-37: the same version in another flavour is a switch, not "Up to date"
  const current = $derived(!!mine && !!latest && bare(mine).startsWith(bare(latest)) && (firmware.target ?? firmware.radioFlavour) === firmware.radioFlavour);
  // UPD-37 (Alex, Dec 17, 2026): an update keeps the radio's flavour. Another is behind "Change flavour…" (the same
  // cards as Install), offered when there is a choice for this radio or none of the flavour it runs; it stays open
  // while another flavour is picked. A file chosen by hand says its own flavour instead.
  const flavours = $derived(firmware.flavours);
  const missing = $derived(!!radio.hello && firmware.flavour === null && flavours.length > 0);
  const canChange = $derived(!chosen && (flavours.length > 1 || missing));
  let changing = $state(false);
  // the flavours other than the radio's, named on the closed Change flavour panel
  const others = $derived(flavours.filter((f) => f !== firmware.radioFlavour));
  const showFlavours = $derived(canChange && (changing || (firmware.flavour !== null && firmware.flavour !== firmware.radioFlavour)));
  // Back to the radio's own flavour (when there is a release of it) and the cards put away.
  const keepable = $derived(flavours.includes(firmware.radioFlavour));
  function keep() {
    if (keepable) firmware.setFlavour(firmware.radioFlavour);
    changing = false;
  }
  // Another radio connected, or another flavour picked: a release loaded for the old one is put away.
  $effect(() => {
    void firmware.flavour;
    untrack(() => firmware.syncRelease());
  });
  // Ferrite 0.9.4 and earlier could leave some radios' memory chips (Macronix) stuck mid-write; only a power-off clears
  // a chip, and an update's restart doesn't cut its power. So a radio on one of those is turned off and on first, and
  // Update waits for the owner to say so (ferrite SAFE-1.3, Nov 20, 2026).
  const needsPowerCycle = $derived(connected && !!mine && olderThan(mine, "0.9.5"));
  let powerCycled = $state(false);
  // UPD-25.1: a release older than the radio's Ferrite is refused; an older file chosen by hand is a downgrade, noted.
  const down = $derived(firmware.downgrade);

  void firmware.loadBundled();
  // UPD-30 (Alex, Nov 27, 2026): firmware updates only from the latest Console, so a radio never runs a Ferrite newer
  // than the Console that talks to it. A newer Console out (the desktop updater's or the feed's word): Update waits.
  // Offline or the feed unread: nothing known, nothing held. A failed update's recovery is never held.
  void appUpdate.check();
  const consoleFirst = $derived(appUpdate.version);

  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;

</script>

<!-- The RM-08 (connected, or found over USB on stock or in its bootloader): a .binX through its USB bootloader. -->
<RadioPick compact busy={wizard || firmware.running} />
<!-- the page's own steps: once a radio is picked (or connected), and not a locked one; always while its job has
     started (the pick never hides a running backup, its save, an install or an update) -->
{#if radioPick.ready || wizard || firmware.running}
{#if RM08_BUILD && (radio.shownModel?.update === "binx" || (!radio.shownModel && !radio.cableSession && (rm08install.holds || rm08install.chosen)))}
<Rm08Firmware />
{:else}
{#if wizard}<UpdateWizard onclose={() => (wizard = false)} />{/if}

<div class="page">
  <section class="card intro">
    <h1>Update Ferrite</h1>
    <dl class="facts">
      <dt>Your radio</dt>
      <dd data-k="now">{connected ? mine || "?" : "not connected"}{connected && firmware.radioFlavour ? ` (${flavourName(firmware.radioFlavour)})` : ""}</dd>
      {#if connected && (flavours.length > 1 || firmware.radioFlavour)}
        <!-- UPD-37: which flavour the radio runs and whether the update keeps it, said for the standard one too -->
        <dt>Flavour</dt>
        <dd data-k="flavour-now">
          {#if firmware.target !== null && firmware.target !== firmware.radioFlavour}
            <span class="fl">{flavourName(firmware.radioFlavour)}</span> → <span class="fl new">{flavourName(firmware.target)}</span>{#if flavourStage(firmware.target)} <span class="fm-stage">{flavourStage(firmware.target)}</span>{/if}
          {:else}
            <span class="fl">{flavourName(firmware.radioFlavour)}</span>{#if flavourStage(firmware.radioFlavour)} <span class="fm-stage">{flavourStage(firmware.radioFlavour)}</span>{/if} <span class="stays">· stays {flavourName(firmware.radioFlavour)}</span>
          {/if}
        </dd>
      {/if}
      <dt>{chosen && firmware.check ? "Chosen file" : "Latest"}</dt>
      <dd data-k="latest">{latest || (missing ? "none of this flavour in this copy of Console" : "none in this copy of Console: choose a file under Advanced")}{!chosen && latest && firmware.flavour ? ` (${flavourName(firmware.flavour)})` : ""}{!chosen && firmware.bundled?.url ? " (downloaded from ferritefw.dev)" : ""}{chosen && firmware.ffwSummary ? ` (${flavourName(firmware.ffwSummary.ui ?? "")})` : ""}</dd>
    </dl>
    {#if missing}
      <p class="sub" data-k="flavour-missing">This copy of Console has no {flavourName(firmware.radioFlavour)} release, so there is nothing to update it with. To put another flavour on the radio, use Change flavour; or choose a file under Advanced.</p>
    {/if}
    {#if showFlavours}
      <h2 class="pick">Change flavour</h2>
      <p class="sub">The same Ferrite, drawn another way. Your channels and settings stay.</p>
      <FlavourGrid flavours={flavours} value={firmware.flavour} mine={connected ? firmware.radioFlavour : null} disabled={firmware.running} onpick={(f) => firmware.setFlavour(f)} />
      {#if keepable || firmware.flavour === null}
      <div class="row">
        <button class="btn quiet" data-k="flavour-keep" disabled={firmware.running} onclick={keep}>{keepable && firmware.flavour !== firmware.radioFlavour ? `Keep ${flavourName(firmware.radioFlavour)}` : "Done"}</button>
      </div>
      {/if}
    {:else if canChange}
      <!-- UPD-37 (Alex, Dec 17, 2026): in view but not in the way: a closed panel naming what else there is; open, the cards -->
      <button class="flavour-more" data-k="flavour-change" disabled={firmware.running} onclick={() => (changing = true)} aria-expanded="false">
        <span class="fm-title">Change flavour <span class="fm-chev" aria-hidden="true">▾</span></span>
        <span class="fm-line">Also for this radio:{#each others as f (f)}<span class="fm-item"><strong>{flavourName(f)}</strong>{#if flavourStage(f)}<span class="fm-stage">{flavourStage(f)}</span>{/if}</span>{/each}</span>
      </button>
    {/if}
    {#if firmware.switchLine}
      <p class="note" role="status" data-k="flavour-switch">{firmware.switchLine}</p>
    {/if}
    {#if firmware.needsConsole && !consoleFirst}<!-- UPD-30's "Update Console first" says it when it is up -->
      <p class="sub" data-k="needs-console">Ferrite {firmware.needsConsole} is out; it needs a newer Console. <a href={CONSOLE_DOWNLOADS} target="_blank" rel="noopener">Get it</a>.</p>
    {/if}
    {#if needsPowerCycle}
      <div class="power" role="alert" data-k="power-cycle">
        <strong>Turn the radio off and on before updating.</strong>
        <p>Ferrite {mine} can leave some radios' memory chip stuck, and only switching the radio off clears it (an update's restart doesn't). Turn the radio off with the knob, wait 10 seconds, turn it on, connect again here, then update. After the update, write your channels again.</p>
        <label><input type="checkbox" bind:checked={powerCycled} data-k="power-cycled" /> I turned the radio off for 10 seconds and back on</label>
      </div>
    {/if}
    {#if consoleFirst}
      <div class="power" role="alert" data-k="console-first">
        <strong>Update Console first.</strong>
        <p>Console {consoleFirst} is out. Ferrite updates only from the latest Console, so the radio and Console always speak the same version.{isTauri() ? "" : " On the web, reload this page."}</p>
        {#if appUpdate.installable}
          <button class="btn primary" disabled={appUpdate.busy} onclick={() => appUpdate.install()}>{appUpdate.busy ? "Updating Console…" : `Install Console ${consoleFirst} and restart`}</button>
          {#if appUpdate.error}<p class="sub">{appUpdate.error}</p>{/if}
        {:else if isTauri()}
          <a class="btn primary" href={CONSOLE_DOWNLOADS} target="_blank" rel="noopener">Download Console {consoleFirst}</a>
        {:else}
          <button class="btn primary" onclick={() => location.reload()}>Reload</button>
        {/if}
      </div>
    {/if}
    <div class="row">
      <button class="btn primary" disabled={!!consoleFirst || !latest || (!!check && !ok) || (!!down && "refuse" in down) || (needsPowerCycle && !powerCycled)} onclick={() => (wizard = true)}>{current ? "Install again…" : "Update…"}</button>
      {#if connected && current}<span class="sub">Up to date.</span>{/if}
    </div>
    {#if down}
      <p class={"refuse" in down ? "err" : "note"} role="alert" data-k="downgrade">{"refuse" in down ? down.refuse : down.note}</p>
    {/if}
    <p class="sub hint">Channels and settings stay. Over the cable only. A radio still on its stock firmware: use the <a href="#/install">Install</a> tab.</p>
  </section>

  <ReleaseNotes notes={firmware.notes} running={connected ? mine : ""} offered={latest} byHand={chosen} />

  <SsbCard />

  <details class="card" aria-label="Advanced" open={chosen || undefined}>
    <summary>Advanced: install an update file (.ffw)</summary>
    <div class="row">
      <button class="btn" disabled={firmware.running} onclick={() => fileInput.click()}>Choose a file…</button>
      <input bind:this={fileInput} type="file" accept=".ffw,.FFW" hidden aria-label="Firmware file" onchange={pick} />
      {#if firmware.fileName}<span class="fname">{firmware.fileName}</span>{/if}
      {#if firmware.bundled}
        <button class="btn quiet" disabled={firmware.running} onclick={() => firmware.useBundled()}>Back to the latest release</button>
      {/if}
    </div>
    <p class="sub hint">A Ferrite update file (.ffw: the firmware and its SPI parts, signed inside), such as an earlier release's. Update then installs it. Not a .btf: the stock firmware goes back with <a href="#/restore">Back to stock</a>, and SSB with Add SSB above.</p>
    <label class="opt"><input type="checkbox" checked={firmware.devUnsigned} disabled={firmware.running} onchange={(e) => firmware.setDevUnsigned((e.currentTarget as HTMLInputElement).checked)} aria-label="Allow unsigned files" /> Allow unsigned files (developer: your own builds of Ferrite)</label>
    {#if check}
      <dl class="facts" aria-label="File checks">
        <dt>Version</dt>
        <dd data-k="version">{check.version ?? "not found in the image"}</dd>
        <dt>Size</dt>
        <dd data-k="size">{kb(check.file_len)} file, {kb(check.image_len)} image</dd>
        <dt>Blocks</dt>
        <dd data-k="blocks">{check.blocks}</dd>
        <dt>CRC-32</dt>
        <dd data-k="crc">{check.crc32}</dd>
        {#if firmware.signature}
          <dt>Signature</dt>
          <dd data-k="signature" class:signed={firmware.signature.kind === "signed"} class:bad={firmware.signature.kind === "bad"}>
            {firmware.signature.kind === "bad" ? "Doesn't verify" : signatureText(firmware.signature)}
          </dd>
        {/if}
        {#if firmware.ffwSummary}
          <dt>Flavour</dt>
          <dd data-k="file-flavour">{flavourName(firmware.ffwSummary.ui ?? "")}</dd>
          <dt>SPI parts</dt>
          <dd data-k="parts">{firmware.ffwSummary.parts.map((p) => `${p.file.replace(/^spi\//, "")} (${kb(p.size)})`).join(", ") || "none"}</dd>
        {/if}
        {#if check.describe}
          <dt>Image</dt>
          <dd class="mono">{check.describe}</dd>
        {/if}
      </dl>
      {#if !ok}
        <div class="banner" role="alert" aria-label="File refused">
          <strong>Console won't flash this file.</strong>
          <ul>
            {#each check.problems as p, i (i)}<li>{p}</li>{/each}
          </ul>
        </div>
      {/if}
    {/if}
    {#if firmware.error && !wizard}<div class="banner" role="alert" aria-label="Update error">{firmware.error}</div>{/if}
  </details>

  {#if !connected && !holding && ok}
    <section class="card" aria-label="Recover">
      <h2>Radio waiting in the bootloader?</h2>
      <p class="sub">After a failed update the radio stays in its bootloader (blank screen). Console can send the image again without connecting first.</p>
      <div class="row">
        <button class="btn" onclick={() => firmware.openAndResume("cable")} disabled={radio.available().cable !== true}>Open the cable and resume</button>
        {#if bridge}<button class="btn" onclick={() => firmware.openAndResume("bridge")}>Resume over the bridge</button>{/if}
      </div>
    </section>
  {/if}
</div>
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
    margin: 0 0 10px;
    font-size: 15px;
  }
  ul {
    margin: 0;
    padding-left: 18px;
  }
  li {
    margin: 2px 0;
  }
  .pick {
    margin: 16px 0 0;
    font-size: 16px;
  }
  .row {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .opt {
    display: flex;
    gap: 6px;
    align-items: center;
    margin-top: 8px;
    color: var(--sub);
  }
  .fname {
    font-family: var(--mono, monospace);
  }
  .facts {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 4px 14px;
    margin: 12px 0 0;
  }
  dt {
    color: var(--sub);
  }
  dd {
    margin: 0;
  }
  .mono {
    font-family: var(--mono, monospace);
    font-size: 12px;
    word-break: break-word;
  }
  .sub {
    color: var(--sub);
  }
  .flavour-more {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    width: 100%;
    margin: 12px 0 4px;
    padding: 10px 14px;
    border: 1px dashed var(--blue);
    border-radius: 8px;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .flavour-more:hover:not(:disabled) {
    border-style: solid;
    background: color-mix(in srgb, var(--blue) 8%, transparent);
  }
  .flavour-more:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .fm-title {
    font-weight: 600;
    color: var(--blue);
  }
  .fm-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    color: var(--sub);
    font-size: 14px;
  }
  .fm-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text);
  }
  .fm-stage {
    display: inline-block;
    font-size: 11px;
    line-height: 16px;
    padding: 0 7px;
    border: 1px solid var(--amber);
    border-radius: 999px;
    color: var(--amber);
    vertical-align: 1px;
    white-space: nowrap;
  }
  .fl {
    font-weight: 600;
  }
  .fl.new {
    color: var(--blue);
  }
  .stays {
    color: var(--sub);
  }
  .note {
    color: var(--amber);
    margin: 8px 0 0;
  }
  .err {
    color: var(--red);
    margin: 8px 0 0;
  }
  .hint {
    margin: 6px 0 0;
    font-size: 13px;
  }
  dd.signed {
    color: var(--green);
  }
  dd.bad {
    color: var(--red);
  }
  .power {
    margin: 12px 0 4px;
    padding: 14px 16px;
    border: 2px solid var(--red);
    border-radius: 8px;
    background: color-mix(in srgb, var(--red) 12%, transparent);
  }
  .power strong {
    display: block;
    color: var(--red);
    font-size: 17px;
  }
  .power p {
    margin: 6px 0 10px;
  }
  .power label {
    font-weight: 600;
    cursor: pointer;
  }
  .banner {
    margin-top: 10px;
    padding: 10px 14px;
    border: 1px solid var(--red);
    border-radius: 8px;
    color: var(--red);
  }
  .banner ul {
    margin-top: 6px;
  }
  summary {
    cursor: pointer;
    color: var(--sub);
  }
  details[open] summary {
    margin-bottom: 8px;
  }
</style>
