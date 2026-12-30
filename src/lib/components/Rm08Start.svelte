<script lang="ts">
  // The RM-08's Install and Back to stock tabs: what the job does and the button that opens its wizard
  // (Rm08Wizard.svelte), as the RT-950 Pro's Install tab opens InstallWizard. The steps are all in the wizard.
  import { rm08install as R } from "../rm08install.svelte";
  import { rm08wizard as W } from "../rm08wizard.svelte";
  import { rm08Firmware } from "../rm08panel.svelte";
  import Rm08BootChoice from "./Rm08BootChoice.svelte";

  let { kind }: { kind: "install" | "restore" } = $props();
  void R.load();
  const fw = $derived(rm08Firmware());
  const started = $derived(kind === "install" ? R.ferriteIn || R.backupFrom !== "" || R.step.install !== "idle" : R.step.restore !== "idle" || !!R.restoreAt);
</script>

<div class="page">
  {#if kind === "install"}
    <section class="card" aria-label="RM-08 install">
      <h1>Install Ferrite on the RM-08</h1>
      <p>
        Over the RM-08's USB-C DATA port: Console backs up the whole radio first (its SPI flash, and the MCU's flash with
        stock's menu icons) through a read-only reader image, and nothing is written until you have saved that backup.
        Then Ferrite's image goes in through Radtel's bootloader, and its SPI parts once it runs.
      </p>
      <p class="sub">Each time the bootloader finishes, the radio switches itself off: Console beeps and says when to press and hold its power key (until the boot screen shows).</p>
      <div class="row">
        <button class="btn primary" onclick={() => W.start("install")}>{started && R.step.install !== "done" ? "Continue install…" : "Start install…"}</button>
      </div>
      {#if fw === "ferrite"}<p class="sub">This radio runs Ferrite already: use <a href="#/firmware">Update</a>.</p>{/if}
      <p class="sub">To take Ferrite off a radio, see <a href="#/restore">Back to stock</a>.</p>
    </section>
  {:else}
    <section class="card" aria-label="RM-08 back to stock">
      <h1>Back to stock (RM-08)</h1>
      <p>
        Console puts the restorer on the radio through Radtel's bootloader, writes your whole-chip backup back where Ferrite
        may have written (never calibration, the bootloader's fonts or the update area) and reads it back, then installs
        Radtel's firmware with stock's menu icons (from the stock file for V0.16 and later, else from your backup). Console doesn't include Radtel's firmware: use the .binX
        for your radio from Radtel.
      </p>
      <div class="row">
        <button class="btn primary" onclick={() => W.start("restore")}>{started && R.step.restore !== "done" ? "Continue Back to stock…" : "Start Back to stock…"}</button>
      </div>
    </section>
  {/if}
  {#if fw === "silent"}
    <section class="card"><Rm08BootChoice /></section>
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
  p {
    margin: 6px 0;
  }
  .sub {
    color: var(--sub);
  }
  .row {
    display: flex;
    gap: 8px;
    margin: 12px 0;
  }
</style>
