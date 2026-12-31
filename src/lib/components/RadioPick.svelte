<script lang="ts">
  // Install, Update and Back to stock: the radio's group (radiopick.svelte.ts). Picked once: a small header with its
  // name and picture, "Other radio" for someone with both (none while one is connected: that one is the radio). With
  // nothing picked and none connected (a link straight here), or after "Other radio", the cards (radios.ts) once.
  // While the page's job runs (`busy`) the pick never takes over: the page's steps stay, whatever the connection does.
  // A kept pick that is locked (the RM-08 in a release build) shows its coming-soon line, and the page nothing more.
  import RadioGrid from "./RadioGrid.svelte";
  import { RADIOS, radioCard } from "../radios";
  import { radioPick } from "../radiopick.svelte";
  import { radio } from "../radio.svelte";
  import rt950Pic from "../../assets/radios/rt950.svg?url";
  import rm08Pic from "../../assets/radios/rm08.svg?url";

  /** Smaller cards when asking (the Update tab). `busy`: the page's job has started (a backup, its save, an install,
   *  an update; through the radio's restarts): the radio stays as it is, never the pick, no Other radio. */
  let { compact = false, busy = false }: { compact?: boolean; busy?: boolean } = $props();

  const PICTURES: Record<string, string> = { rt950: rt950Pic, rm08: rm08Pic };
  // A job started on these pages (their own flows are the RT-950 Pro's; the RM-08's run in its wizard): the pick
  // closes, and with none kept (a link straight to #install) the RT-950 Pro becomes it, so nothing flips mid-job.
  $effect(() => {
    if (!busy) return;
    if (radioPick.choosing) radioPick.choosing = false;
    if (!radioPick.known && (!radioPick.slug || radioCard(radioPick.slug)?.soon)) radioPick.pick("rt950");
  });
  const card = $derived(radioCard(radioPick.slug));
</script>

{#if radioPick.asking && !busy}
  <section class="card pick" data-k="radio-pick">
    <h2>Which radio is it?</h2>
    <RadioGrid {compact} radios={RADIOS} value={radioPick.choosing ? radioPick.slug : ""} onpick={(s) => radioPick.pick(s)} />
    {#if radioPick.choosing && radioPick.slug}
      <button class="link keep" onclick={() => (radioPick.choosing = false)}>Keep {card?.name ?? "this radio"}</button>
    {/if}
  </section>
{:else if card}
  <div class="radio" class:soon={!!card.soon} data-k="radio-header" data-slug={card.slug}>
    {#if PICTURES[card.slug]}<img src={PICTURES[card.slug]} alt="" class={card.slug} />{/if}
    <div class="what">
      <span class="name">
        <strong>{card.name}</strong>
        {#if card.stage}<span class="tag stage" data-k="radio-stage">{card.stage}</span>{/if}
        {#if radioPick.known}<span class="tag on">{radio.model ? "Connected" : "Found on USB"}</span>{:else if card.soon}<span class="tag">Coming soon</span>{/if}
      </span>
      {#if card.soon}<span class="line" data-k="radio-soon">{card.soon}</span>{/if}
    </div>
    {#if !radioPick.known && !busy}<button class="link other" onclick={() => radioPick.other()}>Other radio</button>{/if}
  </div>
{/if}

<style>
  .pick {
    max-width: 760px;
    margin-bottom: 12px;
  }
  h2 {
    margin: 0 0 10px;
    font-size: 15px;
  }
  .keep {
    margin-top: 10px;
  }
  .radio {
    max-width: 760px;
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 12px;
  }
  img {
    display: block;
    height: 52px;
    width: auto;
    flex: none;
  }
  img.rm08 {
    height: 40px;
  }
  .soon img {
    opacity: 0.55;
    filter: grayscale(0.6);
  }
  .what {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .name {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .tag {
    font-size: 12px;
    padding: 1px 8px;
    border-radius: 999px;
    border: 1px solid var(--line);
    color: var(--sub);
  }
  .tag.stage {
    border-color: var(--amber);
    color: var(--amber);
  }
  .tag.on {
    border-color: var(--blue);
    color: var(--blue);
  }
  .line {
    color: var(--sub);
    font-size: 13px;
  }
  .other {
    margin-left: auto;
    flex: none;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--sub);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
    text-decoration: underline;
  }
</style>
