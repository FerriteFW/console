<script lang="ts">
  import { modal } from "../modal";
  // The RM-08's install, update and way back as one wizard (rm08wizard.svelte.ts, its steps rm08steps.ts), in the
  // RT-950 Pro's wizard's look (InstallWizard.svelte): one step on screen with Next and Back, what to do now, and its
  // progress. The jobs and every gate are rm08install.svelte.ts's (BACKUP-16, UPD-34): nothing writes until the backup
  // is taken and saved, and nothing starts by itself. While a job runs the wizard can't be closed, and covers the
  // top bar and the pages: the radio is in Console's hands. When the owner must act (the power key, EXIT + BAND), a
  // beep, a large prompt here and the tab's title flashing.
  import { rm08install as R, type Job } from "../rm08install.svelte";
  import { rm08wizard as W, facts } from "../rm08wizard.svelte";
  import { STEPS, TITLES, next } from "../rm08steps";
  import { rm08Firmware } from "../rm08panel.svelte";
  import { radio } from "../radio.svelte";
  import { supplyCheck } from "../batteryGuard";
  import { bridgeEnabled } from "../transport/bridge";
  import { rm08touch } from "../rm08touch.svelte";
  import { beep, flashTitle, stopTitle } from "../attention";
  import Rm08FfwPick from "./Rm08FfwPick.svelte";
  import { onDestroy } from "svelte";

  void R.load();
  const bridge = bridgeEnabled();
  const kind = $derived(W.kind ?? "install");
  const names = $derived(STEPS[kind]);
  const at = $derived(W.at);
  const f = $derived(facts());
  const canNext = $derived(!R.running && next(kind, at, f) !== null);
  const fw = $derived(rm08Firmware());
  const busy = $derived(!!R.running);
  const avail = $derived(radio.available());

  // The owner must act: a beep (each new prompt), the title flashing until it clears.
  $effect(() => {
    if (R.prompt) {
      beep();
      flashTitle("Your radio needs you");
    } else stopTitle();
  });
  onDestroy(stopTitle);

  let supply = $state(false);
  // Update: Ferrite reads its supply's volts; stock and the bootloader can't say, so the owner confirms.
  let mv = $state<number | null>(null);
  $effect(() => {
    if (kind === "update" && fw === "ferrite" && !R.running) void radio.power().then((p) => (mv = p && p.mv > 0 ? p.mv : null));
  });
  const minMv = $derived(radio.shownModel?.supply.kind === "fixed" ? radio.shownModel.supply.amber_mv : 11700);
  const volts = $derived(supplyCheck(fw === "ferrite" ? mv : null, "updating", minMv));
  const updatePower = $derived(volts.level === "ok" || (volts.level === "unknown" && supply));

  function close() {
    if (!R.running) W.close();
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape") close();
  }
  async function picked(k: "backup" | "stock" | "image" | "ffw", e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const files = Array.from(el.files ?? []);
    el.value = "";
    if (files.length) await R.pick(k, files);
  }
  const kb = (n: number) => `${Math.round(n / 1024)} KB`;
  const jobName: Record<Exclude<Job, "">, string> = { backup: "backing up", install: "installing", update: "updating", restore: "going back to stock" };
  const radioLine = $derived(
    R.running
      ? "In Console's hands for this step."
      : R.holding
        ? `Running ${R.holding === "ferrite" ? "Ferrite" : `the ${R.holding}`}: Console keeps it for the next step.`
        : fw === "ferrite"
        ? `Running Ferrite${radio.info?.firmware ? ` ${radio.info.firmware}` : ""}.`
        : fw === "stock"
          ? "On its stock firmware."
          : fw === "silent"
            ? "Waiting in its bootloader (or not answering)."
            : "Not connected yet. Plug in its USB-C DATA cable and switch it on; Console finds it when the step starts, or connect it here.",
  );
</script>

<svelte:window onkeydown={keydown} />

{#snippet theRadio()}
  <div class="radio-row">
    <span class="sub">Your radio:</span> <span data-k="rm08-wizard-radio">{radioLine}</span>
    {#if !fw && !R.running && !R.holding && radio.phase === "idle"}
      <span class="connect">
        {#if avail.usb === true}<button class="btn" disabled={!!R.finding} onclick={() => R.detect()}>{R.finding ? "Looking…" : "Connect with USB"}</button>{/if}
        <button class="btn" disabled={!!R.finding} onclick={() => (rm08touch.open = true)}>Ferrite Touch</button>
        {#if bridge}<button class="btn" onclick={() => radio.connectBridge()}>Bridge</button>{/if}
      </span>
    {/if}
  </div>
{/snippet}

{#snippet progress(job: Exclude<Job, "">)}
  {#if R.running === job}
    <div class="progress" role="region" aria-label="Progress" aria-live="polite">
      <p class="msg" data-k="rm08-message">{R.message || "Starting…"}</p>
      {#if R.total > 0}
        <progress max={R.total} value={R.done}></progress>
        <p class="sub">{R.pct}%</p>
      {/if}
      <p class="warn">Keep the USB cable in and the 13.8 V supply on until this says done.</p>
      {#if R.waiting}
        <p class="sub">The radio is on but Console hasn't found it? Cancel the wait, then start this step again.</p>
        <p><button class="btn" data-k="rm08-cancel-wait" onclick={() => R.cancelWait()}>Cancel the wait</button></p>
      {:else if R.writing}
        <p><button class="btn" data-k="rm08-cancel-wait" onclick={() => R.cancelWait()}>Cancel</button> <span class="sub">Stops after the range being written; starting again writes the backup from the start.</span></p>
      {/if}
    </div>
  {/if}
  {#if R.running === job || R.step[job] !== "idle"}
    {#if R.lines.length}
      <details class="lines" open={R.running === job}>
        <summary>What Console did</summary>
        {#each R.lines as l, i (i)}<p class="sub line" data-k="rm08-line">{l}</p>{/each}
      </details>
    {/if}
  {/if}
  {#if R.error && R.errorAt === job && !R.running}<div class="err" role="alert" data-k="rm08-error">{R.error}</div>{/if}
{/snippet}

{#snippet restoreKept()}
  {#if R.restoreAt && !R.running}
    <div class="note good-box" role="status" data-k="rm08-restore-kept">
      {#if R.restoreAt.at === "written"}
        <p><strong>Your backup is written back; Radtel's firmware is next.</strong></p>
        <p class="sub">{R.backup && R.stockBinx ? "" : `Choose the same backup (${R.restoreAt.name}) and Radtel's firmware again: `}Console goes on from the bootloader, without writing the backup again.</p>
      {:else}
        <p><strong>Radtel's firmware is in; only the power key is left.</strong></p>
        <p class="sub">Go on: Console waits for the radio to start its stock firmware.</p>
      {/if}
      <p><button class="btn small quiet" data-k="rm08-restore-over" onclick={() => R.restoreOver()}>Start over</button></p>
    </div>
  {/if}
{/snippet}

{#snippet nav(primary?: { label: string; disabled: boolean; run: () => void })}
  <div class="row">
    {#if at > 0 && !busy}<button class="btn" onclick={() => W.back()}>Back</button>{:else if !busy}<button class="btn" onclick={close}>Cancel</button>{/if}
    {#if primary}
      <button class="btn" class:primary={!canNext} disabled={primary.disabled || busy} onclick={primary.run}>{primary.label}</button>
    {/if}
    <button class="btn" class:primary={canNext} disabled={!canNext} onclick={() => W.next()}>Next</button>
  </div>
{/snippet}

<div class="overlay">
  <div class="panel" role="dialog" aria-modal="true" aria-labelledby="rm08-wiz-title" use:modal data-k="rm08-wizard" data-kind={kind} data-step={at}>
    <div class="top">
      <h2 id="rm08-wiz-title">{TITLES[kind]}</h2>
      {#if !busy}<button class="btn quiet x" aria-label="Close the wizard" onclick={close}>✕</button>{/if}
    </div>
    <ol class="steps" aria-label="Steps">
      {#each names as name, i (name)}
        <li class:on={at === i} class:past={at > i} aria-current={at === i ? "step" : undefined}>{name}</li>
      {/each}
    </ol>

    {#if R.prompt}
      <div class="act" role="alert" data-k="rm08-power">
        <p class="act-head">Your turn</p>
        <p>{R.prompt}</p>
        {#if R.stockStuck}
          <p class="sub">Is the radio on and showing its stock screen, but Console hasn't noticed?</p>
          <p>
            <button class="btn" data-k="rm08-stock-pick" onclick={() => R.pickStock()}>Find my radio</button>
            <button class="btn quiet" data-k="rm08-stock-shown" onclick={() => R.stockShown()}>It shows stock's screen: finish</button>
          </p>
        {/if}
      </div>
    {/if}
    {#if W.resumed && R.cut && !busy}
      <div class="note warn-box" role="status" data-k="rm08-resumed">
        Console was reloaded while it was {jobName[R.cut]}. Start this step again: Console goes on from where the radio is (an image it left running is found again).
      </div>
    {/if}

    {#if kind === "install"}
      {#if at === 0}
        {#if !R.ferriteIn}
          <div class="note warn-box" role="group" aria-label="Before you install" data-k="rm08-warning">
            <p><strong>This is experimental.</strong> It may set your house on fire while chasing your cat.</p>
            <p>We're (mostly) joking about that part. These are real:</p>
            <ul class="notes">
              <li><strong>It may stop working or freeze.</strong> You may have to switch it off and on, or put stock firmware back.</li>
              <li><strong>Low power may not be low.</strong> On our RM-08 all three levels gave about 15 W on 70 cm, set that way at the factory. HF transmit has had little testing. Check yours with a power meter and a dummy load.</li>
              <li><strong>Keep the backup Console makes.</strong> It's your way back to stock.</li>
              <li><strong>Don't rely on it</strong> for emergencies, or anything else that matters.</li>
            </ul>
            <label class="tick"><input type="checkbox" checked={W.warned} onchange={(e) => W.warn(e.currentTarget.checked)} aria-label="I've read the warning" /> I've read this, and my cat has been warned.</label>
          </div>
        {/if}
        <h3>Your radio</h3>
        <ul class="notes">
          <li>Connect the RM-08's USB-C DATA port to this computer and keep it on a 13.8 V supply.</li>
          <li>Console first backs up the whole radio (its SPI flash, and the MCU's flash with stock's menu icons). To do that it puts a small reading program in place of the radio's firmware. Your channels, settings and calibration aren't touched before you have saved that backup.</li>
          <li>Each time the bootloader finishes, the radio switches itself off: Console beeps and says when to press and hold its power key (until the boot screen shows). On stock, it asks you to hold EXIT and BAND while you switch the radio on.</li>
        </ul>
        {@render theRadio()}
        {#if !R.reader}
          <p class="warn" data-k="rm08-no-reader">This copy of Console has no RM-08 reader image. Choose one (ferrite-rm08-reader.binX), or a backup you already have.</p>
        {/if}
        <details class="adv">
          <summary>Already backed up this radio, or your own reader and restorer images</summary>
          <p class="sub">A whole-chip backup (.fbin) taken on stock, before Ferrite: Install goes straight on to the install.</p>
          <label class="btn">Use a backup I have…<input type="file" accept=".fbin" hidden aria-label="RM-08 backup (.fbin)" onchange={(e) => picked("backup", e)} /></label>
          <p class="sub">The RM-08's reader and restorer images: {R.reader?.name ?? "no reader"}, {R.restorer?.name ?? "no restorer"}.</p>
          <label class="btn">Choose images…<input type="file" accept=".binX,.binx" multiple hidden aria-label="RM-08 reader or restorer" onchange={(e) => picked("image", e)} /></label>
          {#each R.fileNotes as n, i (i)}<p class="sub">{n}</p>{/each}
        </details>
        {#if R.backup && R.backupFrom === "file"}
          <dl class="facts" data-k="rm08-backup-file">
            <dt>Backup</dt><dd>{R.backup.name}</dd>
            <dt>Radio ID</dt><dd class="mono">{R.backup.uid || "not in the file"}</dd>
            <dt>SPI flash</dt><dd>{R.backup.chip || kb(R.backup.spi.length)}</dd>
          </dl>
          {#if R.backupProblems.length}<ul class="bad">{#each R.backupProblems as p, i (i)}<li>{p}</li>{/each}</ul>{/if}
        {/if}
        {#if R.error && R.errorAt === "restore"}<p class="bad">{R.error}</p>{/if}
        {#if R.ferriteIn}<p class="good" data-k="rm08-ferrite-in">Ferrite's image is in already: its SPI parts are next (Next).</p>{/if}
        {@render nav()}
      {:else if at === 1}
        <h3>Back up the whole radio</h3>
        {#if R.running !== "backup"}
          <p>The reader goes in through Radtel's bootloader (it has no write code), reads the MCU's flash twice and the whole SPI flash, and checks it against the radio's own CRC. A few minutes.</p>
          {@render theRadio()}
          <p class="sub">Saved a backup of this radio already (on stock, before Ferrite)? <label class="btn small">Use it…<input type="file" accept=".fbin" hidden aria-label="RM-08 backup (.fbin)" onchange={(e) => picked("backup", e)} /></label></p>
        {/if}
        {@render progress("backup")}
        {#if R.step.backup === "failed" && !busy}<p class="sub">Your channels, settings and calibration weren't touched. Switch the radio off and on if it doesn't answer, then try again.</p>{/if}
        {@render nav({ label: R.step.backup === "failed" ? "Try again" : "Back up", disabled: !R.reader, run: () => R.backUp() })}
      {:else if at === 2}
        <h3>Save the backup</h3>
        {#if R.backup}
          <dl class="facts" data-k="rm08-backup">
            <dt>Radio ID</dt><dd class="mono">{R.backup.uid}</dd>
            <dt>SPI flash</dt><dd>{R.backup.chip} (SHA-256 {R.check?.sha256.slice(0, 16)}…)</dd>
            <dt>MCU flash</dt><dd>{kb(R.backup.mcu.length)}, with stock's menu icons</dd>
          </dl>
          {#if R.backupProblems.length}<ul class="bad">{#each R.backupProblems as p, i (i)}<li>{p}</li>{/each}</ul>{/if}
          {#if R.leftover}<p class="warn" data-k="rm08-leftover">This chip holds an earlier Ferrite install's data: it isn't a backup of stock. Keep the backup you took before Ferrite was first installed.</p>{/if}
          <div class="save" role="group" aria-label="Save the backup">
            <p><strong>Save this file before anything else.</strong> Keep it somewhere safe, off this computer too: Back to stock needs it.</p>
            <div class="row">
              <button class="btn" class:primary={!R.saved && !R.downloaded} onclick={() => R.save()}>Save the backup…</button>
              {#if R.downloaded && !R.saved}<button class="btn primary" onclick={() => R.confirmSaved()}>I have the downloaded file</button>{/if}
            </div>
            {#if R.saved}<p class="good" data-k="rm08-saved">Saved: {R.savedAs}</p>{/if}
          </div>
        {/if}
        {@render nav()}
      {:else if at === 3}
        <h3>{R.ferriteIn ? "Finish the install" : "Install Ferrite"}</h3>
        {#if R.running !== "install"}
          {#if R.saved}<p class="good" data-k="rm08-saved-note">Backup saved: {R.savedAs}</p>{/if}
          <Rm08FfwPick />
          {#if R.leftover && !R.ferriteIn}
            <label class="tick"><input type="checkbox" bind:checked={R.eraseOk} aria-label="Erase the earlier install's data" /> Erase the earlier install's data first (settings, channels, logs; not calibration, the trims, the SSB patch or the parts), with the restorer image.</label>
          {/if}
          {#if R.installBlock}<p class="sub" data-k="rm08-install-block">{R.installBlock}</p>{/if}
          {@render theRadio()}
        {/if}
        {@render progress("install")}
        {@render nav({
          label: R.ferriteIn ? "Finish the install (its SPI parts)" : R.step.install === "failed" ? "Try again" : "Install Ferrite",
          disabled: !!R.installBlock, // no supply tick (Alex, Dec 15, 2026): the 13.8 V line is on the steps' page
          run: () => R.install(),
        })}
      {:else}
        <div class="done" role="region" aria-label="Installed">
          <p class="big">Done</p>
          <p>Ferrite runs with its SPI parts; Console connects to it.</p>
        </div>
        {#if R.ssb}<p class={R.ssb.ok ? "good" : "warn"} data-k="rm08-ssb">{R.ssb.line}</p>{/if}
        <ul class="notes">
          <li>Keep your backup file safe: it's the way back (Firmware › Back to stock).</li>
          <li>The user guide covers every screen and key: <a href="https://manual.ferritefw.dev" target="_blank" rel="noopener">manual.ferritefw.dev ↗</a></li>
        </ul>
        <div class="row">
          <button class="btn" onclick={close}>Close</button>
          <a class="btn primary" href="#/live" onclick={close}>Open Live View</a>
        </div>
      {/if}
    {:else if kind === "restore"}
      {#if at === 0}
        <h3>Your backup and Radtel's stock firmware</h3>
        {@render restoreKept()}
        {#if R.restoreAt?.at !== "stock-in"}
          <p class="sub">Console needs two files. It brings everything else itself.</p>
          <div class="two">
            <label class="drop">
              <input type="file" accept=".fbin" hidden aria-label="RM-08 backup file" onchange={(e) => picked("backup", e)} />
              <span class="what">Your whole-chip backup (.fbin)</span>
              <span class="for">The file Install saved before Ferrite went in: it puts back your channels and settings, and stock's menu icons when the stock file doesn't carry them (before V0.16).</span>
              <span data-k="rm08-restore-backup">{R.backup ? `${R.backup.name} (radio ID ${R.backup.uid})` : "Click to choose"}</span>
            </label>
            <label class="drop">
              <input type="file" accept=".binX,.binx,.zip" hidden aria-label="Radtel's stock firmware for the RM-08" onchange={(e) => picked("stock", e)} />
              <span class="what">Radtel's stock firmware (.binX, or its zip)</span>
              <span class="for">The RM-08 firmware from Radtel's website: the radio runs it again. Console doesn't include it.</span>
              <span data-k="rm08-stock-want">{R.stock ? R.stock.name : R.backup?.stock ? `Choose ${R.backup.stock}, the version your backup is from, or V0.16 or newer` : "Click to choose"}</span>
            </label>
          </div>
          {#if R.backup?.stock && !R.stockBinx}<p class="sub" data-k="rm08-stock-version">Your radio was on stock <strong>{R.backup.stock}</strong>. Choose that version's file, or V0.16 or newer: those bring their own menu icons.</p>{/if}
          {#if R.stockNotes.length}<ul class="notes" data-k="rm08-stock-notes">{#each R.stockNotes as n, i (i)}<li>{n}</li>{/each}</ul>{/if}
          {#if R.stockError}<p class="bad" data-k="rm08-stock-error">{R.stockError}</p>{/if}
          {#if R.error && R.errorAt === "restore" && !R.backup}<p class="bad">{R.error}</p>{/if}
          {#if R.filesLoaded && !R.restorerBundled && R.restoreAt?.at !== "written"}
            <details class="adv" data-k="rm08-restorer-adv">
              <summary>Advanced: the RM-08 restorer image</summary>
              <p class="sub">This copy of Console has no restorer built in. It is Ferrite's small image that writes your backup back (ferrite-rm08-restorer.binX, from Ferrite's release).</p>
              <p class="sub">Restorer: {R.restorer?.name ?? "none"}</p>
              <label class="btn">Choose the restorer…<input type="file" accept=".binX,.binx" hidden aria-label="RM-08 restorer" onchange={(e) => picked("image", e)} /></label>
              {#each R.fileNotes as n, i (i)}<p class="sub">{n}</p>{/each}
            </details>
          {/if}
          {#if R.restoreBlock && R.restoreBlock !== "Type this radio's ID to go on."}<p class="sub" data-k="rm08-restore-block">{R.restoreBlock}</p>{/if}
        {/if}
        {@render nav()}
      {:else if at === 1}
        <h3>{R.restoreAt ? "Finish Back to stock" : "Back to stock"}</h3>
        {#if R.running !== "restore"}
          {#if R.restoreAt}
            {@render restoreKept()}
          {:else}
            <p class="sub">Console puts the restorer on the radio, writes your backup back where Ferrite may have written (never calibration, the bootloader's fonts or the update area) and reads it back, then installs Radtel's firmware with stock's menu icons.</p>
          {/if}
          {@render theRadio()}
          {#if R.confirmUid}
            <div class="note warn-box" role="group" aria-label="Confirm the radio">
              <p>Console can't tell which radio this backup is from. This radio's ID is <strong class="mono">{R.confirmUid}</strong>.</p>
              <label class="tick">Type this radio's ID: <input class="mono" type="text" aria-label="This radio's ID" bind:value={R.typedUid} /></label>
            </div>
          {/if}
          <label class="tick"><input type="checkbox" bind:checked={supply} aria-label="The supply gives 13.8 V" /> The radio is on a 13.8 V supply that won't be switched off until this says done.</label>
          {#if R.restoreBlock}<p class="sub" data-k="rm08-restore-block">{R.restoreBlock}</p>{/if}
        {/if}
        {@render progress("restore")}
        {@render nav({ label: R.restoreAt ? "Finish Back to stock" : R.step.restore === "failed" ? "Try again" : "Back to stock", disabled: !!R.restoreBlock || !supply, run: () => R.restore() })}
      {:else}
        <div class="done" role="region" aria-label="Back on stock">
          <p class="big">Done</p>
          <p>The radio runs its stock firmware with your stock data and its menu icons.</p>
        </div>
        <div class="row"><button class="btn primary" onclick={close}>Close</button></div>
      {/if}
    {:else}
      {#if at === 0}
        <h3>The update file</h3>
        <p class="sub">Ferrite's update file (.ffw, one for both radios): the RM-08's image through the bootloader, then its SPI parts (texts, logo, fonts, dictionary, airline table). Channels and settings stay as they are.</p>
        <Rm08FfwPick />
        {@render nav()}
      {:else if at === 1}
        <h3>Update to Ferrite {R.ffwSummary?.version ?? ""}</h3>
        {#if R.running !== "update"}
          <p class="sub">The radio switches itself off after the image: Console beeps and says when to press and hold the power key (until the boot screen shows). After the parts it restarts; press the power key only if it switched off.</p>
          {@render theRadio()}
          {#if volts.level === "refuse"}
            <p class="bad" role="alert" data-k="rm08-supply">{volts.text}</p>
          {:else if volts.level === "ok"}
            <p class="sub" data-k="rm08-supply">Supply {volts.volts?.toFixed(1)} V: enough for the update.</p>
          {:else}
            <label class="tick" data-k="rm08-supply"><input type="checkbox" bind:checked={supply} aria-label="The supply gives 13.8 V" /> The radio is on a 13.8 V supply (at least {(minMv / 1000).toFixed(1)} V) that won't be switched off during the update.</label>
          {/if}
          {#if fw === "ferrite" && radio.kind !== "usb"}<p class="sub" data-k="rm08-not-usb">The update goes over the RM-08's USB: connect it with USB to update.</p>{/if}
        {/if}
        {@render progress("update")}
        {@render nav({
          label: R.step.update === "failed" ? "Try again" : `Update to Ferrite ${R.ffwSummary?.version ?? ""}`,
          disabled: !R.ffwSummary || !updatePower || (fw === "ferrite" && radio.kind !== "usb"),
          run: () => R.update(updatePower),
        })}
      {:else}
        <div class="done" role="region" aria-label="Updated">
          <p class="big">Done</p>
          <p data-k="rm08-updated">Updated: Console connects to the radio again.</p>
        </div>
        <div class="row"><button class="btn primary" onclick={close}>Close</button></div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    justify-content: center;
    overflow-y: auto;
    padding: 16px;
    background: rgb(0 0 0 / 0.75);
  }
  .panel {
    margin: auto 0;
    width: 100%;
    max-width: 680px;
    min-height: min(560px, calc(100vh - 32px));
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 28px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    box-shadow: var(--shadow);
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  h2 {
    margin: 0;
    font-size: 18px;
  }
  h3 {
    margin: 8px 0 0;
    font-size: 16px;
  }
  .x {
    padding: 4px 10px;
  }
  .steps {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 18px;
    margin: 0;
    padding: 0 0 14px;
    border-bottom: 1px solid var(--line);
    list-style: none;
    font-size: 13px;
    color: var(--sub);
  }
  .steps li::before {
    content: "○ ";
  }
  .steps li.past::before {
    content: "✓ ";
    color: var(--green);
  }
  .steps li.on {
    color: var(--text);
    font-weight: 600;
  }
  .steps li.on::before {
    content: "● ";
    color: var(--blue);
  }
  p {
    margin: 0;
  }
  .act {
    padding: 18px 20px;
    border: 3px solid var(--amber);
    border-radius: 10px;
    background: var(--raised);
    font-size: 19px;
    font-weight: 600;
    line-height: 1.4;
    animation: pulse 1.6s ease-in-out infinite;
  }
  .act-head {
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--amber);
    margin-bottom: 6px;
  }
  @keyframes pulse {
    50% {
      border-color: transparent;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .act {
      animation: none;
    }
  }
  .notes {
    margin: 0;
    padding-left: 18px;
    color: var(--sub);
  }
  .notes li + li {
    margin-top: 4px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    align-items: center;
    margin-top: auto;
  }
  .save .row {
    margin-top: 10px;
    justify-content: flex-start;
  }
  .radio-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 8px;
    align-items: center;
  }
  .connect {
    display: inline-flex;
    gap: 8px;
  }
  .sub,
  .line {
    color: var(--sub);
  }
  .line {
    font-size: 13px;
    margin-top: 4px;
  }
  .msg {
    color: var(--text);
  }
  .warn {
    color: var(--amber);
  }
  .good {
    color: var(--green);
  }
  .bad {
    color: var(--red);
    margin: 0;
  }
  .err {
    padding: 10px 12px;
    border: 1px solid var(--red);
    border-radius: 8px;
    color: var(--red);
  }
  .note {
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--raised);
  }
  .warn-box {
    border-color: var(--amber);
  }
  .good-box {
    border-color: var(--green);
  }
  .good-box p + p {
    margin-top: 6px;
  }
  .drop .for {
    font-size: 13px;
  }
  .save {
    padding: 12px 14px;
    border: 1px solid var(--amber);
    border-radius: 8px;
  }
  .save .good {
    margin-top: 8px;
  }
  .tick {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
  }
  .facts {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 4px 14px;
    margin: 0;
  }
  dt {
    color: var(--sub);
  }
  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .mono {
    font-family: var(--mono, monospace);
    font-size: 12px;
  }
  .progress {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  progress {
    width: 100%;
  }
  .lines summary,
  .adv summary {
    cursor: pointer;
    color: var(--sub);
  }
  .adv label.btn {
    margin: 6px 0;
  }
  .two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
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
  .drop:hover {
    background: var(--raised);
    border-color: var(--blue);
  }
  .drop .what {
    color: var(--text);
    font-weight: 600;
  }
  .done {
    text-align: center;
    margin-top: 12px;
  }
  .done p + p {
    margin-top: 6px;
  }
  .big {
    font-size: 22px;
    font-weight: 600;
    color: var(--green);
  }
  a.btn {
    text-decoration: none;
  }
  @media (max-width: 600px) {
    .two {
      grid-template-columns: 1fr;
    }
  }
  @media (max-width: 520px) {
    .panel {
      padding: 20px 16px;
    }
  }
</style>
