<script lang="ts">
  import { modal } from "../modal";
  // Connect through Ferrite Touch (rm08touch.svelte.ts): the panel's address and access code, kept on this computer;
  // in the desktop app the panels found on the network to pick from. A browser has no way to look (no mDNS), so it
  // offers the saved address and says why there's no list; a page from https (or anywhere but this computer) can't
  // open the panel's ws:// at all, and says so in place of the form.
  import { radio } from "../radio.svelte";
  import { rm08touch as T, type FoundPanel } from "../rm08touch.svelte";
  import { codeProblem, parseAddress, shownAddress, TOUCH_DEFAULT, TOUCH_PATH } from "../rm08touch";
  import { CONSOLE_DOWNLOADS } from "../updates.svelte";

  let address = $state(T.address);
  let code = $state(T.code);
  let error = $state("");
  let busy = $state(false);
  const blocked = T.blocked;
  const codeWhy = $derived(codeProblem(code));

  if (!blocked && T.canLook) void T.look();

  /** The panel's own link pasted (its QR code's, with `#t=` the code): the address, and the code when none is typed. */
  function tidy() {
    const a = parseAddress(address);
    if ("error" in a) return;
    if (a.code && !code.trim()) code = a.code;
    address = shownAddress(a);
  }

  /** The panel picked from the list: its address as filled in, and the relay path it announced. */
  let picked: { address: string; path: string } | null = null;
  function pick(p: FoundPanel) {
    // the address the panel answered from: a .local name the system may not resolve (Linux without nss-mdns)
    const v4 = p.addrs.find((x) => !x.includes(":"));
    address = shownAddress({ host: v4 ?? p.host, port: p.port === 80 ? null : p.port, code: "" });
    picked = { address, path: p.path || TOUCH_PATH };
  }

  async function connect(e: SubmitEvent) {
    e.preventDefault();
    tidy();
    if ("error" in parseAddress(address)) return void (error = (parseAddress(address) as { error: string }).error);
    if (codeWhy) return;
    const typed = address.trim() || TOUCH_DEFAULT;
    // the picked panel's path; the saved one for the same address; else /bridge
    T.path = picked?.address === address ? picked.path : typed === T.address ? T.path : TOUCH_PATH;
    T.address = typed;
    T.code = code.trim();
    T.save();
    error = "";
    busy = true;
    try {
      await radio.connectTouch(T.address, T.code);
    } finally {
      busy = false;
    }
    // connected, or the RM-08 found on stock or in its bootloader (the welcome and Firmware take it from here)
    if (radio.phase !== "idle" || radio.usbFound) T.open = false;
    else {
      error = radio.error;
      radio.error = "";
    }
  }

  function close() {
    if (!busy) T.open = false;
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape") close();
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="overlay">
  <div class="panel" role="dialog" aria-modal="true" aria-labelledby="touch-title" use:modal data-k="touch">
    <div class="top">
      <h2 id="touch-title">Connect through Ferrite Touch</h2>
      <button class="btn quiet x" aria-label="Close" disabled={busy} onclick={close}>✕</button>
    </div>
    <p class="sub">The RM-08 on a Ferrite Touch panel's USB, over your network: Live View, reading, firmware updates.</p>

    {#if blocked}
      <p class="note" role="alert" data-k="touch-blocked">{blocked}</p>
      <div class="row">
        <a class="btn primary" href={CONSOLE_DOWNLOADS} target="_blank" rel="noopener">Get the desktop app</a>
        <button class="btn" onclick={close}>Close</button>
      </div>
    {:else}
      {#if T.canLook}
        <div class="found" aria-label="Panels on your network">
          <div class="found-head">
            <span>Panels on your network</span>
            <button class="btn quiet" disabled={T.looking} onclick={() => T.look()}>{T.looking ? "Looking…" : "Look again"}</button>
          </div>
          {#each T.found as p (p.host)}
            <button class="pick" type="button" onclick={() => pick(p)} data-k="touch-found">
              <span data-k="touch-found-label">{p.label || p.name}</span>
              <span class="sub">{p.host}{p.addrs.length ? ` · ${p.addrs[0]}` : ""}</span>
            </button>
          {:else}
            <p class="sub">{T.looking ? "Looking…" : T.lookError ? `Couldn't look: ${T.lookError}` : "None found. Type the panel's address below."}</p>
          {/each}
        </div>
      {:else}
        <p class="sub" data-k="touch-nolook">A browser can't look for panels on your network, so type the panel's address: {TOUCH_DEFAULT}, or the IP address on the panel under Settings, Connect.</p>
      {/if}

      <form onsubmit={connect}>
        <label>
          <span>Panel address</span>
          <input name="touch-address" bind:value={address} onblur={tidy} placeholder={TOUCH_DEFAULT} autocomplete="off" spellcheck="false" />
        </label>
        <label>
          <span>Access code</span>
          <input name="touch-code" bind:value={code} placeholder="K7MQ-29XD" autocomplete="off" spellcheck="false" aria-invalid={!!codeWhy} />
        </label>
        <p class="sub">On the panel: Settings, Connect. Leave it empty if the panel's code is off. Console keeps both on this computer.</p>
        {#if codeWhy}<p class="err" role="alert">{codeWhy}</p>{/if}
        {#if error}<p class="err" role="alert" data-k="touch-error">{error}</p>{/if}
        <div class="row">
          <button class="btn" type="button" disabled={busy} onclick={close}>Cancel</button>
          <button class="btn primary" type="submit" disabled={busy || !!codeWhy}>{busy ? "Connecting…" : "Connect"}</button>
        </div>
      </form>
    {/if}
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 65;
    display: flex;
    justify-content: center;
    overflow-y: auto;
    padding: 16px;
    background: rgb(0 0 0 / 0.75);
  }
  .panel {
    margin: auto 0;
    width: 100%;
    max-width: 520px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 24px;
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
  p {
    margin: 0;
  }
  .sub {
    color: var(--sub);
  }
  .x {
    padding: 4px 10px;
  }
  .note {
    padding: 10px 12px;
    border: 1px solid var(--amber);
    border-radius: 8px;
  }
  .found {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .found-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-weight: 500;
  }
  .pick {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .pick:hover {
    border-color: var(--blue);
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  input {
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }
  .err {
    color: var(--red);
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
