<script lang="ts">
  // The Firmware page on an RM-08 (rm08panel.svelte.ts): its updates take a .binX through Radtel's USB bootloader,
  // not the RT-950 Pro's .ffw over the cable. Connected on Ferrite: the update wizard (Rm08Wizard.svelte: the update
  // file, 'U', the bootloader, its parts). On its stock firmware: the install wizard (the whole-chip backup first); one
  // place to install from. Silent (its bootloader): Console asks what it should get (Rm08BootChoice.svelte); nothing
  // starts by itself. A bare .binX is under Advanced.
  import { rm08panel, rm08Firmware } from "../rm08panel.svelte";
  import { radio } from "../radio.svelte";
  import { binxProblems, loadCore } from "../core";
  import { supplyCheck } from "../batteryGuard";
  import { rm08install as R } from "../rm08install.svelte";
  import Rm08BootChoice from "./Rm08BootChoice.svelte";
  import SsbCard from "./SsbCard.svelte";
  import { rm08wizard } from "../rm08wizard.svelte";

  void R.load();

  const fw = $derived(rm08Firmware());
  const model = $derived(radio.shownModel);
  let file = $state<Uint8Array | null>(null);
  let name = $state("");
  let problems = $state<string[]>([]);
  let input: HTMLInputElement;

  // The supply before the update (UPD-29's guard for a fixed supply): Ferrite reads its volts; stock and the
  // bootloader can't say, so the owner confirms it.
  let mv = $state<number | null>(null);
  let confirmed = $state(false);
  $effect(() => {
    if (fw === "ferrite") void radio.power().then((p) => (mv = p && p.mv > 0 ? p.mv : null));
    else mv = null;
  });
  const minMv = $derived(model?.supply.kind === "fixed" ? model.supply.amber_mv : 11500);
  const supply = $derived(supplyCheck(mv, "updating", minMv));
  const noReading = $derived(
    fw === "ferrite"
      ? supply.level === "unknown"
        ? "Ferrite didn't report the supply's volts."
        : ""
      : fw === "stock"
        ? "On its stock firmware the radio can't tell Console its supply's volts."
        : "In its bootloader the radio can't tell Console its supply's volts.",
  );
  const powerOk = $derived(supply.level === "ok" || (supply.level === "unknown" && confirmed));

  async function pick(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const f = el.files?.[0];
    el.value = "";
    if (!f) return;
    await loadCore();
    name = f.name;
    file = new Uint8Array(await f.arrayBuffer());
    problems = binxProblems(file);
  }

  const busy = $derived(!!rm08panel.busy);
  const pct = $derived(rm08panel.total ? Math.round((rm08panel.done * 100) / rm08panel.total) : 0);
  const mine = $derived(radio.info?.firmware ?? radio.hello?.firmware ?? "");
  // Connected another way (the demo radio): the update needs the radio's USB.
  const viaUsb = $derived(fw !== "ferrite" || radio.kind === "usb");
</script>

{#snippet supplyBox(k: string)}
  {#if supply.level === "refuse"}
    <p class="err" role="alert" data-k={k}>{supply.text}</p>
  {:else if supply.level === "ok"}
    <p class="sub" data-k={k}>Supply {supply.volts?.toFixed(1)} V: enough for the update.</p>
  {:else}
    <label class="confirm" data-k={k}>
      <input type="checkbox" bind:checked={confirmed} aria-label="The supply gives 13.8 V" />
      {noReading} The radio is on a 13.8 V supply (at least {(minMv / 1000).toFixed(1)} V) that won't be switched off during the update.
    </label>
  {/if}
{/snippet}

{#snippet binxUpdate()}
  <section class="card" aria-label="RM-08 update">
    <h2>{fw === "silent" ? "Update the radio waiting in its bootloader" : "Update with a .binX"}</h2>
    <p class="sub">
      {#if fw === "silent"}
        The radio answers only as its bootloader: a .binX goes straight in. Ferrite's .binX, then install its update file
        (.ffw) from Update once Ferrite runs, for its SPI parts; or Radtel's stock .binX.
      {:else}
        A bare .binX carries no SPI parts (texts, logo, fonts): the update file above does. For a test image, or Radtel's
        own stock file.
      {/if}
    </p>
    <div class="row">
      <button class="btn" disabled={busy} onclick={() => input.click()}>Choose a .binX…</button>
      <input bind:this={input} type="file" accept=".binX,.binx" hidden aria-label="RM-08 update file" onchange={pick} />
      {#if name}<span class="fname" data-k="rm08-file">{name}{file ? ` (${(file.length / 1024).toFixed(1)} KB)` : ""}</span>{/if}
    </div>
    {#if problems.length}
      <div class="banner" role="alert" aria-label="File refused">
        <strong>Not an RM-08 update.</strong>
        <ul>
          {#each problems as p, i (i)}<li>{p}</li>{/each}
        </ul>
      </div>
    {/if}
    {@render supplyBox(fw === "ferrite" ? "rm08-binx-supply" : "rm08-supply")}
    <div class="row">
      <button class="btn primary" disabled={!file || problems.length > 0 || busy || !powerOk || !viaUsb} onclick={() => file && rm08panel.update(file)}>
        {rm08panel.busy === "update" ? "Updating…" : `Update${name ? ` with ${name}` : ""}`}
      </button>
    </div>
    {#if !viaUsb}<p class="sub">The update goes over the RM-08's USB: connect it with USB to update.</p>{/if}
    {#if busy && rm08panel.total}
      <progress max="100" value={pct}></progress>
      <p class="sub" data-k="rm08-progress">{rm08panel.busy}: {pct}%</p>
    {/if}
    {#each rm08panel.lines as l, i (i)}<p class="sub line">{l}</p>{/each}
    {#if rm08panel.error}<p class="err" role="alert" data-k="rm08-error">{rm08panel.error}</p>{/if}
  </section>
{/snippet}

<div class="page">
  <section class="card" aria-label="RM-08 firmware">
    <h1>Firmware on the {model?.name ?? "RM-08"}</h1>
    <dl class="facts">
      <dt>Your radio</dt>
      <dd data-k="rm08-firmware">
        {#if fw === "ferrite"}Ferrite {mine}{:else if fw === "stock"}its stock firmware{:else if fw === "silent"}not answering: waiting in its bootloader, or off{:else}not connected{/if}
      </dd>
      <dt>Over</dt>
      <dd>{radio.label || radio.usbFound?.label || "USB"}</dd>
    </dl>
    <p class="sub hint">
      The RM-08 updates through Radtel's bootloader on its USB-C DATA port. The bootloader itself is never changed, so a
      radio left in it by a failed update can always be updated again from here.
    </p>
  </section>

  {#if fw === "ferrite"}
    <section class="card" aria-label="Ferrite update file">
      <h2>Update Ferrite</h2>
      <p class="sub">
        Ferrite's update file (.ffw, one for both radios): the RM-08's image through the bootloader, then its SPI parts (texts,
        logo, fonts, dictionary, airline table). Channels and settings stay as they are. Console walks you through it.
      </p>
      <div class="row">
        <button class="btn primary" disabled={busy || !!R.running || !!radio.busy || !viaUsb} onclick={() => rm08wizard.start("update")}>{R.step.update !== "idle" && R.step.update !== "done" ? "Continue the update…" : "Update Ferrite…"}</button>
      </div>
      {#if !viaUsb}<p class="sub" data-k="rm08-not-usb">The update goes over the RM-08's USB: connect it with USB to update.</p>{/if}
    </section>
    <SsbCard />
    <details class="card advanced" open={!!name || !!rm08panel.lines.length}>
      <summary>Advanced: update with a bare .binX</summary>
      {@render binxUpdate()}
    </details>
  {:else if fw === "silent"}
    <section class="card" aria-label="Radio in its bootloader"><Rm08BootChoice /></section>
    <details class="card advanced" open={!!name || busy || !!rm08panel.lines.length || !!rm08panel.error}>
      <summary>Advanced: send a bare .binX to the bootloader</summary>
      {@render binxUpdate()}
    </details>
  {:else if busy || rm08panel.lines.length || rm08panel.error}
    <!-- (a .binX update under way or just done keeps its card while the radio is away) -->
    {@render binxUpdate()}
  {:else if fw === "stock"}
    <section class="card" aria-label="Install Ferrite">
      <h2>Install Ferrite</h2>
      <p class="sub" data-k="rm08-install-link">
        This RM-08 runs its stock firmware. Install backs up the whole radio first (keep that file: Back to stock needs it),
        then installs Ferrite's update file with its SPI parts.
      </p>
      <div class="row"><button class="btn primary" onclick={() => rm08wizard.start("install")}>Install Ferrite…</button></div>
    </section>
  {/if}
</div>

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
  .row {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .sub {
    color: var(--sub);
    margin: 0;
  }
  .hint {
    margin-top: 6px;
    font-size: 13px;
  }
  .line {
    margin-top: 4px;
    font-size: 13px;
  }
  .fname {
    font-family: var(--mono, monospace);
  }
  .err {
    color: var(--red);
    margin: 8px 0 0;
  }
  .confirm {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin-top: 10px;
    cursor: pointer;
  }
  .advanced summary {
    cursor: pointer;
    color: var(--sub);
  }
  .advanced[open] summary {
    margin-bottom: 10px;
  }
  progress {
    width: 100%;
    margin-top: 10px;
  }
  .banner {
    margin-top: 10px;
    padding: 10px 14px;
    border: 1px solid var(--red);
    border-radius: 8px;
    color: var(--red);
  }
  ul {
    margin: 6px 0 0;
    padding-left: 18px;
  }
</style>
