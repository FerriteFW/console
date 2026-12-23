<script lang="ts">
  // The last visit's unwritten settings, offered again (console#255), as the lists' are: write them, or let them go.
  import { radio } from "../radio.svelte";

  let { store, busy }: { store: { restored: number; startWrite(): Promise<void>; revert(): void; lengthOk: boolean }; busy: boolean } = $props();
  const connected = $derived(radio.phase === "connected");
</script>

{#if store.restored}
  <div class="restored" aria-live="polite" data-k="restored">
    <span>Restored {store.restored} unwritten {store.restored === 1 ? "change" : "changes"} from your last visit.</span>
    <button class="btn primary" disabled={!connected || busy || !store.lengthOk || !!radio.writeRefusal} onclick={() => void store.startWrite()} title={radio.writeRefusal ?? (connected ? "" : "Connect a radio to write")}>Write</button>
    <button class="btn" disabled={busy} onclick={() => store.revert()}>Discard</button>
  </div>
{/if}

<style>
  .restored {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
    padding: 8px 12px;
    border: 1px solid var(--amber);
    border-radius: 8px;
  }
</style>
