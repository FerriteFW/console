<script lang="ts">
  // The desktop app's question on closing while the radio's flash is being written (console#256).
  import { isTauri } from "../transport/native";
  import { flashing } from "../closeguard.svelte";
  import { modal } from "../modal";

  const what = $derived(flashing());
  let asked = $state(false);
  const call = async (cmd: string, args?: Record<string, unknown>) => (await import("@tauri-apps/api/core")).invoke(cmd, args);

  $effect(() => {
    if (!what) asked = false; // finished or failed while asking
    if (isTauri()) void call("close_guard", { on: !!what }).catch((e) => console.error("close_guard:", e));
  });
  $effect(() => {
    if (!isTauri()) return;
    const un = import("@tauri-apps/api/event").then(({ listen }) => listen("close-asked", () => (asked = true)));
    return () => void un.then((f) => f());
  });
</script>

{#if asked && what}
  <div class="overlay" role="presentation">
    <div class="dialog card" role="alertdialog" aria-modal="true" aria-labelledby="close-title" use:modal={() => (asked = false)}>
      <h2 id="close-title">Console is still {what}</h2>
      <p>Closing now stops it part way, and the radio may not start until it is done again. Keep Console open and the radio on.</p>
      <div class="actions">
        <button class="btn" onclick={() => void call("close_now")}>Close anyway</button>
        <button class="btn primary" onclick={() => (asked = false)}>Keep going</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.55);
    display: grid;
    place-items: center;
    z-index: 60;
    padding: 16px;
  }
  .dialog {
    width: min(460px, 100%);
    padding: 18px 20px;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 16px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 14px;
  }
</style>
