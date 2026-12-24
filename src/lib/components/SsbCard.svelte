<!-- SSB receive on the Firmware page (INST-10.2), both radios': whether the connected radio has the patch, and Add SSB
     from the owner's own file. The RM-08's page (Rm08Firmware) shows it too: there from its backup or its .binX. -->
<script lang="ts">
  import { untrack } from "svelte";
  import { firmware } from "../firmware.svelte";
  import { radio } from "../radio.svelte";
  import { RM08_BUILD } from "../rm08build";
  import { ssb } from "../ssb.svelte";

  // INST-10.2: whether the connected radio has SSB, asked once a connection is up (and again after an update).
  let ssbInput = $state<HTMLInputElement>();
  const live = $derived(radio.phase === "connected");
  const rm08Ssb = $derived(RM08_BUILD && radio.shownModel?.update === "binx");
  $effect(() => {
    if (live && !firmware.running) untrack(() => void ssb.refresh());
    else if (!live) ssb.forget();
  });
  async function ssbPicked(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const f = el.files?.[0];
    el.value = "";
    if (f) await ssb.add(f);
  }
</script>

{#if live}
  <section class="card" aria-label="SSB">
    <h2>SSB receive</h2>
    {#if ssb.held === true}
      <p data-k="ssb-held">This radio has SSB: USB, LSB and CW work in HF mode.</p>
    {:else if ssb.tooOld}
      <p data-k="ssb-held">Update Ferrite first, then you can add SSB here.</p>
    {:else if ssb.held === false}
      <p data-k="ssb-held">This radio has no SSB yet, so USB, LSB and CW are hidden in HF mode. Add it from {rm08Ssb ? "the backup Console took before Ferrite went in (.fbin), or Radtel's stock firmware for the RM-08 (.binX, or its zip)" : "your stock firmware file (.BTF, from the radio maker's website)"}. Console takes the part it needs from the file, here on this computer.</p>
    {/if}
    {#if ssb.held === false && !ssb.tooOld}
      <div class="row">
        <button class="btn" disabled={!!ssb.total || firmware.running || !!radio.busy} onclick={() => ssbInput?.click()}>Add SSB…</button>
        <input bind:this={ssbInput} type="file" accept={rm08Ssb ? ".fbin,.binX,.binx,.zip" : ".btf,.BTF"} hidden aria-label="Stock firmware for SSB" onchange={ssbPicked} />
        {#if ssb.total}<span class="sub" data-k="ssb-progress">Sending… {Math.round((ssb.done * 100) / ssb.total)}%{radio.kind === "cable" ? "" : " (slower over Bluetooth)"}</span>{/if}
      </div>
    {/if}
    {#if ssb.notice}<p class="note" data-k="ssb-notice">{ssb.notice}</p>{/if}
    {#if ssb.error}<p class="err" role="alert" data-k="ssb-error">{ssb.error}</p>{/if}
  </section>
{/if}

<style>
  h2 {
    margin: 0 0 10px;
    font-size: 15px;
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
  }
  .note {
    color: var(--amber);
    margin: 8px 0 0;
  }
  .err {
    color: var(--red);
    margin: 8px 0 0;
  }
</style>
