<script lang="ts">
  import { modal } from "../modal";
  import { videos } from "../videos.svelte";
  // While the update runs (about two minutes), a feature video from ferritefw.dev, muted: the one the website's video
  // list names for updates (videos.svelte.ts), so each release can change it. Offline or none: nothing shows.
  let videoOk = $state(true);
  void videos.load();
  let videoSkipped = $state(false);
  // Firmware Update as a focused modal (Alex, Oct 29: the wizard): Check (versions, signature) → Update (progress,
  // keep the cable in) → Done. The flow itself is firmware.svelte.ts; the image is the bundled release unless a file
  // was chosen under Advanced. It can't be closed while the radio is in the middle of it.
  import { firmware } from "../firmware.svelte";
  import { devOpts } from "../devopts.svelte";
  import { migrate } from "../migrate.svelte";
  import MigrateProgress from "./MigrateProgress.svelte";
  import { Eta, etaText } from "../eta";
  import { radio } from "../radio.svelte";
  import { signatureText } from "../signature";
  import { batteryAllows, powerCheck } from "../batteryGuard";
  import { appUpdate } from "../updates.svelte";
  import { versionsLine } from "../flavours";

  let { onclose }: { onclose: () => void } = $props();

  const check = $derived(firmware.check);
  const ok = $derived(!!check && check.problems.length === 0);
  const onCable = $derived((radio.phase === "connected" || radio.phase === "outdated") && radio.kind === "cable");
  const step = $derived(firmware.stage === "done" ? 3 : firmware.running || firmware.stage === "failed" ? 2 : 1);
  const busy = $derived(firmware.running || radio.phase === "updating");

  // UPD-29 (decision 477): the battery, read when the wizard opens and again on asking; below 50% a warning to
  // accept, below 30% refused. A fixed supply (the RM-08): its volts, refused below 11.7 V.
  let power = $state<{ pct: number; mv: number } | null>(null);
  let reading = $state(false);
  let goOn = $state(false);
  async function readBattery() {
    reading = true;
    power = await radio.power();
    reading = false;
  }
  $effect(() => {
    if (onCable && step === 1) void readBattery();
  });
  const battery = $derived(powerCheck(radio.model?.supply, power, "updating"));
  const charged = $derived(batteryAllows(battery, goOn));

  // UPD-37: the flavour in the summary once either side isn't the standard one: named once in front when it stays
  // ("Ferrite XL 0.9.15 → 0.9.16"), on each side for a switch
  const versions = $derived(versionsLine(firmware.radioFlavour, firmware.target, radio.info?.firmware ?? radio.hello?.firmware ?? "?", firmware.check?.version ?? "?"));
  // Open with nothing chosen: the bundled release (of the flavour offered: the radio's, or the one picked).
  $effect(() => {
    if (!firmware.check && firmware.bundled && !firmware.running) void firmware.useBundled();
  });

  function close() {
    if (busy) return;
    if (firmware.stage === "done") firmware.clearFile();
    if (firmware.stage === "failed") firmware.again();
    onclose();
  }

  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape") close();
  }
  /** Seconds left beside the percentage. */
  const eta = new Eta();
  const left = $derived(eta.left(firmware.done, firmware.blocks));
</script>

<svelte:window onkeydown={keydown} />

<div class="overlay">
  <div class="panel" role="dialog" aria-modal="true" aria-labelledby="upd-title" use:modal>
    <h2 id="upd-title">Update Ferrite</h2>
    <ol class="steps" aria-label="Steps">
      {#each ["Check", "Update", "Done"] as name, i (name)}
        <li class:on={step === i + 1} class:past={step > i + 1}>{name}</li>
      {/each}
    </ol>

    {#if step === 1}
      {#if check}
        <div class="versions">
          {#if versions.lead}<span data-k="lead">{versions.lead}</span>{/if}
          <span data-k="now">{versions.now}</span>
          <span class="arrow">→</span>
          <span class="to" data-k="new">{versions.next}</span>
        </div>
        {#if firmware.switchLine}
          <p class="switch" role="status" data-k="flavour-switch"><strong>{firmware.switchLine}</strong></p>
        {/if}
        {#if firmware.signature}
          <p class="sig" class:signed={firmware.signature.kind === "signed"} class:bad={firmware.signature.kind === "bad"}>
            {signatureText(firmware.signature)}
          </p>
        {/if}
        {#if ok}
          <ul class="notes">
            <li>Your channels and settings stay. Calibration is never touched.</li>
            <li>About {Math.max(30, Math.ceil(check.blocks / 8))} s. Keep the cable in and don't transmit.</li>
            <li>A firmware that stores your data in a new layout gets it moved as part of the update: Console backs it up first.</li>
            {#if firmware.ffwSummary?.parts.length}
              <li>Then its SPI parts ({firmware.ffwSummary.parts.map((p) => p.file.replace(/^spi\//, "")).join(", ")}) go in, and the radio restarts once more.</li>
            {/if}
          </ul>
          <label class="opt"><input type="checkbox" bind:checked={migrate.saveFile} /> If the data moves, save its backup to a file too (Console keeps a copy either way)</label>
          {#if firmware.ffwSummary?.parts.length}
            <label class="opt"><input type="checkbox" bind:checked={devOpts.reloadAll} data-k="reload-all" /> Reload all of Ferrite's own data (text, logo, symbols), not only what changed. Slower; your channels and settings aren't touched.</label>
          {/if}
        {:else}
          <div class="err" role="alert">
            <strong>Console won't install this file.</strong>
            <ul>{#each check.problems as p, i (i)}<li>{p}</li>{/each}</ul>
          </div>
        {/if}
      {:else if !firmware.error}
        <p class="sub">Getting the release ready…</p>
      {/if}
      {#if firmware.error}<div class="err" role="alert" aria-label="Update error">{firmware.error}</div>{/if}
      {#if !onCable}
        <p class="warn">{radio.phase === "connected" || radio.phase === "outdated" ? "Updates need the cable: disconnect, then connect with the cable." : "Connect the radio with the cable first."}</p>
      {/if}
      {#if onCable && !reading && battery.level !== "ok"}
        <div class={battery.level === "refuse" ? "err" : "warn"} role="alert" data-k="battery">
          <p>{battery.text}</p>
          {#if battery.level === "warn"}
            <label><input type="checkbox" bind:checked={goOn} data-k="battery-go-on" /> Update at {battery.pct}% anyway</label>
          {/if}
          {#if battery.level !== "unknown"}<button class="btn quiet" onclick={() => void readBattery()}>Check again</button>{/if}
        </div>
      {/if}
      <div class="row">
        <button class="btn" onclick={close}>Cancel</button>
        <button class="btn primary" disabled={!ok || !onCable || reading || !charged || !!appUpdate.version} onclick={() => firmware.start()}>Update</button>
      </div>
    {:else if step === 2}
      <p class="msg" aria-live="polite">{firmware.message || "Starting…"}</p>
      {#if firmware.stage === "sending"}
        <progress max={firmware.blocks} value={firmware.done} aria-label="Sent"></progress>
        <p class="sub">{firmware.pct}%{etaText(left)}</p>
      {:else if firmware.stage === "migrating"}
        <MigrateProgress />
      {:else if firmware.stage === "parts"}
        <progress max={firmware.partsTotal} value={firmware.partsDone} aria-label="SPI parts"></progress>
      {/if}
      {#if firmware.running}
        <p class="warn">Keep the cable in until this says done.</p>
        {#if videoOk && !videoSkipped && videos.playable && videos.update}
          <figure class="feature" data-k="update-video">
            <video src={videos.mp4(videos.update)} poster={videos.poster(videos.update)} autoplay muted loop playsinline controls onerror={() => (videoOk = false)} aria-label="While you wait: a Ferrite feature"></video>
            <figcaption>While you wait <button class="link" onclick={() => (videoSkipped = true)}>Hide</button></figcaption>
          </figure>
        {/if}
      {/if}
      {#if firmware.error}<div class="err" role="alert" aria-label="Update error">{firmware.error}</div>{/if}
      {#if firmware.stage === "failed" && !firmware.running}
        {#if radio.phase === "updating"}
          <p class="sub">The radio is waiting in its bootloader (a blank screen). It's safe: send the image again.</p>
        {:else if migrate.stage === "failed"}
          <p class="sub">The new firmware runs; your data waits safely in the old layout. Finish the update (the banner) tries again.</p>
        {/if}
        <div class="row">
          {#if radio.phase === "updating"}
            <button class="btn" onclick={() => firmware.release()}>Give up and disconnect</button>
            {#if firmware.canResume && ok}<button class="btn primary" onclick={() => firmware.resume()}>Try again</button>{/if}
          {:else}
            <button class="btn" onclick={close}>Close</button>
            {#if ok}<button class="btn primary" onclick={() => firmware.again()}>Install again</button>{/if}
          {/if}
        </div>
      {/if}
    {:else}
      <div class="done" role="region" aria-label="Update done">
        <p class="big">Done</p>
        <p>The radio runs <span data-k="after">{firmware.after?.firmware ?? "the new firmware"}</span>{firmware.after?.build ? ` (${firmware.after.build})` : ""}.</p>
        {#if migrate.stage === "done" && migrate.summary}
          <MigrateProgress />
        {/if}
        {#if check?.version && firmware.after && check.version !== firmware.after.firmware}
          <p class="warn">The file said {check.version}: check the radio's About page (MENU 0 9 8).</p>
        {/if}
      </div>
      <div class="row">
        <button class="btn primary" onclick={close}>Close</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: flex;
    justify-content: center;
    overflow-y: auto;
    padding: 16px;
    background: rgb(0 0 0 / 0.75);
  }
  .panel {
    margin: auto 0;
    width: 100%;
    max-width: 460px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 24px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    box-shadow: var(--shadow);
  }
  h2 {
    margin: 0;
    font-size: 17px;
  }
  .steps {
    display: flex;
    gap: 18px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
    color: var(--sub);
  }
  .steps li::before {
    content: "○ ";
  }
  .steps li.past::before {
    content: "✓ ";
  }
  .steps li.on {
    color: var(--text);
    font-weight: 600;
  }
  .steps li.on::before {
    content: "● ";
    color: var(--blue);
  }
  .versions {
    display: flex;
    gap: 14px;
    align-items: baseline;
    justify-content: center;
    flex-wrap: wrap;
    font-size: 22px;
    font-weight: 600;
  }
  .arrow {
    color: var(--sub);
  }
  .to {
    color: var(--blue);
  }
  .switch {
    margin: 10px 0 0;
    text-align: center;
    color: var(--amber);
  }
  .sig {
    margin: 0;
    text-align: center;
    font-size: 13px;
    color: var(--sub);
  }
  .sig.signed {
    color: var(--green);
  }
  .sig.bad {
    color: var(--red);
  }
  .opt {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    font-size: 13px;
    color: var(--sub);
  }
  .notes {
    margin: 0;
    padding-left: 18px;
    color: var(--sub);
    font-size: 13px;
  }
  .row {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .sub,
  .msg {
    margin: 0;
    color: var(--sub);
  }
  .msg {
    color: var(--text);
  }
  .warn {
    margin: 0;
    color: var(--amber);
    font-size: 13px;
  }
  .err {
    padding: 10px 12px;
    border: 1px solid var(--red);
    border-radius: 8px;
    font-size: 13px;
  }
  .err ul {
    margin: 6px 0 0;
    padding-left: 18px;
  }
  progress {
    width: 100%;
  }
  .done {
    text-align: center;
  }
  .done p {
    margin: 4px 0;
  }
  .big {
    font-size: 22px;
    font-weight: 600;
    color: var(--green);
  }
  .feature {
    margin: 12px 0 0;
  }
  .feature video {
    display: block;
    width: 100%;
    border-radius: 6px;
    background: #000;
  }
  .feature figcaption {
    margin-top: 4px;
    font-size: 13px;
    color: var(--sub);
  }
  .feature .link {
    background: none;
    border: 0;
    padding: 0 0 0 8px;
    color: var(--accent, inherit);
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }
</style>
