<script lang="ts">
  // A write of another radio's setup (moved.ts): one line, before anything is written.
  import { modelNamed } from "../core";
  import { movedNote } from "../moved";
  import { radio } from "../radio.svelte";

  let { what, from, left = [], more = "" }: { what: string; from: string; left?: string[]; more?: string } = $props();
</script>

{#if from && radio.model && from !== radio.model.slug}
  <p class="moved" data-k="moved">{movedNote(what, modelNamed(from), radio.model.name, left)}{more && ` ${more}`}</p>
{/if}

<style>
  .moved {
    border-left: 3px solid var(--amber);
    padding-left: 10px;
  }
</style>
