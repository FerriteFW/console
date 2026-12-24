<script lang="ts">
  import { modal } from "../modal";
  // The welcome on every visit (as NeonPlug's start-up): Console's first question is which way to reach the radio.
  // Open while nothing is connected and the visitor hasn't closed it; it closes itself once a radio answers. The
  // bar at the top still connects and disconnects as before.
  import { radio } from "../radio.svelte";
  import type { TransportKind } from "../transport";
  import { DEV_TOOLS } from "../devtools";
  import { RM08_BUILD } from "../rm08build";
  import RadioGrid from "./RadioGrid.svelte";
  import { RADIOS, radioCard } from "../radios";
  import { radioPick } from "../radiopick.svelte";
  import Wordmark from "./Wordmark.svelte";
  import NativePicker from "./NativePicker.svelte";
  import { picker } from "../picker.svelte";
  import { isTauri } from "../transport/native";
  import { rm08wizard } from "../rm08wizard.svelte";
  import { rm08touch } from "../rm08touch.svelte";
  import Rm08BootChoice from "./Rm08BootChoice.svelte";

  let { onclose }: { onclose: () => void } = $props();

  const avail = $derived(radio.available());
  let pin = $state("");

  // Step one: the radio (radios.ts); step two: its ways to connect. A radio picked before (radiopick.svelte.ts, kept
  // on this computer) opens at step two; "Other radio" goes back to step one.
  const kept = radioPick.kept;
  let chosen = $state(kept && !radioCard(kept)?.soon ? kept : "");
  const card = $derived(radioCard(chosen));
  function choose(slug: string) {
    radio.error = "";
    chosen = slug;
    radioPick.pick(slug);
  }

  const WAYS: Record<string, { name: string; line: string }> = {
    cable: { name: "Cable", line: "The programming cable. Everything works over it, firmware updates too." },
    bluetooth: { name: "Bluetooth", line: "No cable: Live View, channels, settings and APRS." },
    // The RM-08's USB-C DATA port (WebHID, or the desktop app's hidapi): offered only where it can open; in the
    // RM-08 tester build only (a release build's bundle keeps none of it).
    ...(RM08_BUILD ? { usb: { name: "USB", line: "The RM-08's USB-C DATA port: Live View, reading, firmware updates." } } : {}),
    demo: { name: "Demo radio", line: "A simulated radio (developer builds)." },
  };
  const ways = $derived(
    ([...(card?.ways ?? [])] as string[])
      .filter((k) => k !== "touch" && (k !== "usb" || (RM08_BUILD && avail.usb === true)))
      .concat(DEV_TOOLS && chosen === "rt950" ? ["demo"] : [])
      .map((k) => ({ kind: k as TransportKind, ...WAYS[k] })),
  );
  const touch = $derived(!!card?.ways.includes("touch"));

  // A cable that gets no answer is most often a radio still on Radtel's firmware.
  const noAnswer = $derived(/no answer/i.test(radio.error));

  function sendPin(e: SubmitEvent) {
    e.preventDefault();
    void radio.submitPin(pin);
    pin = "";
  }

  function install() {
    radio.error = "";
    location.hash = "#/install";
    onclose();
  }

  /** An RM-08 on its stock firmware: the install wizard (it backs the radio up first; nothing starts by itself). */
  function rm08Install() {
    radio.error = "";
    location.hash = "#/install";
    if (RM08_BUILD) rm08wizard.start("install");
    onclose();
  }

  /** The bootloader's choice made: its wizard opens (at its first step). */
  function picked() {
    radio.error = "";
    if (!RM08_BUILD) return;
    location.hash = rm08wizard.kind === "update" ? "#/firmware" : rm08wizard.kind === "restore" ? "#/restore" : "#/install";
    onclose();
  }

  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape" && radio.phase === "idle") onclose();
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="overlay">
  <div class="panel" role="dialog" aria-modal="true" aria-labelledby="connect-title" use:modal>
    <div class="head">
      <Wordmark size={40} />
      <p class="sub">The companion app for Ferrite radios</p>
    </div>

    {#if radio.phase === "pin"}
      <h2 id="connect-title">The radio asks for its PIN</h2>
      <form class="pin" onsubmit={sendPin}>
        <input aria-label="PIN" type="password" inputmode="numeric" pattern="[0-9]{'{4,6}'}" maxlength="6" bind:value={pin} autocomplete="off" />
        <button class="btn primary" type="submit">Unlock</button>
        <button class="btn" type="button" onclick={() => radio.disconnect()}>Cancel</button>
      </form>
      {#if radio.pinError}<p class="err" role="alert">{radio.pinError}</p>{/if}
    {:else if isTauri() && picker.kind}
      <!-- The desktop app: the ports or radios in place of the two ways (Cancel goes back to them). -->
      <NativePicker inline />
    {:else}
      <h2 id="connect-title">Connect your radio</h2>
      {#if !card}
        <p class="step">Which radio is it?</p>
        <RadioGrid radios={RADIOS} value="" compact onpick={choose} />
      {:else}
        <p class="step" data-k="radio-chosen">{card.name} <button class="link" onclick={() => (chosen = "")}>Other radio</button></p>
        <div class="ways">
          {#each ways as w (w.kind)}
            {@const ok = avail[w.kind] === true}
            <button class="way" class:primary={w.kind === "cable"} disabled={!ok || radio.phase === "connecting"} onclick={() => radio.connect(w.kind)}>
              <span class="name">{w.name}</span>
              <span class="line">{ok ? w.line : String(avail[w.kind])}</span>
            </button>
          {/each}
          {#if RM08_BUILD}
            {#if touch}
              <!-- The RM-08 on a Ferrite Touch panel's USB, over the network: its own dialog (address, access code) -->
              <button class="way" disabled={radio.phase === "connecting"} onclick={() => (rm08touch.open = true)}>
                <span class="name">Ferrite Touch</span>
                <span class="line">An RM-08 on a Ferrite Touch panel, over your network.</span>
              </button>
            {/if}
          {/if}
        </div>
      {/if}
      {#if radio.phase === "connecting"}<p class="busy" role="status">Connecting…</p>{/if}
      {#if RM08_BUILD && radio.usbFound && radio.phase === "idle"}
        <div class="found" role="alert" data-k="usb-found">
          {#if radio.usbFound.firmware === "stock"}
            <p><strong>This RM-08 runs its stock firmware.</strong> Console let it go from the programming mode the connection put it in.</p>
            <p>Install backs up the whole radio first, then installs Ferrite. Nothing is written until you start a step.</p>
            <button class="btn primary" onclick={rm08Install}>Install Ferrite…</button>
          {:else}
            <Rm08BootChoice onpick={picked} />
            <p class="sub">Is the radio off? Switch it on and connect again.</p>
          {/if}
        </div>
      {:else if radio.error}
        <div class="err" role="alert">
          <p>{radio.error}</p>
          {#if noAnswer}<p>Still on its stock firmware? <button class="link" onclick={install}>Install Ferrite</button> first.</p>{/if}
        </div>
      {/if}
    {/if}

    <div class="more">
      <p>New radio, still on its stock firmware? <button class="link" onclick={install}>Install Ferrite</button></p>
      <p><a href="https://manual.ferritefw.dev" target="_blank" rel="noopener">User guide ↗</a></p>
    </div>

    {#if radio.phase === "idle"}
      <button class="btn quiet skip" onclick={onclose}>Look around without a radio</button>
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
    max-width: 440px;
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding: 28px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    box-shadow: var(--shadow);
  }
  .head {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    text-align: center;
  }
  .sub {
    margin: 0;
    color: var(--sub);
    font-size: 13px;
    text-wrap: balance;
  }
  h2 {
    margin: 0;
    font-size: 16px;
    text-align: center;
  }
  .found {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    border: 1px solid var(--amber);
    border-radius: 8px;
  }
  .found p {
    margin: 0;
  }
  .found .btn {
    align-self: flex-start;
  }
  .step {
    margin: 0;
    text-align: center;
    color: var(--sub);
  }
  .step .link {
    margin-left: 8px;
  }
  .ways {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .way {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    padding: 14px 16px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--raised);
    color: var(--text);
    text-align: left;
    cursor: pointer;
    font: inherit;
  }
  .way:hover:not(:disabled) {
    border-color: var(--blue);
  }
  .way.primary {
    border-color: var(--blue);
  }
  .way:disabled {
    cursor: default;
    opacity: 0.7;
  }
  .way .name {
    font-size: 17px;
    font-weight: 600;
  }
  .way.primary .name {
    color: var(--blue);
  }
  .way .line {
    color: var(--sub);
    font-size: 13px;
  }
  .busy {
    margin: 0;
    text-align: center;
    color: var(--sub);
  }
  .err {
    padding: 10px 12px;
    border: 1px solid var(--red);
    border-radius: 8px;
    font-size: 13px;
  }
  .err p {
    margin: 0;
  }
  .err p + p {
    margin-top: 6px;
  }
  .pin {
    display: flex;
    gap: 8px;
    justify-content: center;
  }
  .pin input {
    width: 8em;
  }
  .more {
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: center;
    font-size: 13px;
    color: var(--sub);
  }
  .more p {
    margin: 0;
    text-align: center;
    text-wrap: balance;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--blue);
    font: inherit;
    cursor: pointer;
    text-decoration: underline;
  }
  .skip {
    align-self: center;
  }
</style>
