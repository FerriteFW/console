<script lang="ts">
  // The radios as cards to pick from (radios.ts): Console's drawing of each with Ferrite's home screen on it
  // (src/assets/radios/), its name and line. A locked radio (the RM-08 in a release build) shows its picture and its
  // coming-soon line, and can't be picked. `compact`: the welcome's smaller cards.
  import type { RadioCard } from "../radios";
  import rt950Pic from "../../assets/radios/rt950.svg?url";
  import rm08Pic from "../../assets/radios/rm08.svg?url";

  let {
    radios,
    value,
    onpick,
    compact = false,
    tag = "",
  }: {
    radios: RadioCard[];
    /** The radio chosen ("" none yet). */
    value: string;
    onpick: (slug: string) => void;
    compact?: boolean;
    /** Beside the chosen radio's name ("Connected"). */
    tag?: string;
  } = $props();

  const PICTURES: Record<string, string> = { rt950: rt950Pic, rm08: rm08Pic };
  const group = `radio-${Math.random().toString(36).slice(2, 8)}`;
</script>

<div class="grid" class:compact class:one={radios.length === 1} role="radiogroup" aria-label="Your radio" data-k="radio-grid">
  {#each radios as r (r.slug)}
    <label class="radio" class:on={value === r.slug} class:soon={!!r.soon} data-k="radio-card" data-slug={r.slug}>
      <input type="radio" name={group} value={r.slug} checked={value === r.slug} disabled={!!r.soon} onchange={() => onpick(r.slug)} />
      {#if PICTURES[r.slug]}<span class="pic"><img src={PICTURES[r.slug]} alt={`${r.name} with Ferrite`} class={r.slug} /></span>{/if}
      <span class="head">
        <strong>{r.name}</strong>
        {#if r.stage}<span class="tag stage" data-k="radio-stage">{r.stage}</span>{/if}
        {#if r.soon}<span class="tag">Coming soon</span>{:else if value === r.slug && tag}<span class="tag chosen">{tag}</span>{/if}
      </span>
      <span class="line" data-k={r.soon ? "radio-soon" : undefined}>{r.soon || r.about}</span>
    </label>
  {/each}
</div>

<style>
  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .grid.one {
    grid-template-columns: minmax(0, 432px);
  }
  .radio {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--raised);
    cursor: pointer;
    position: relative;
  }
  .radio.on {
    border-color: var(--blue);
    box-shadow: 0 0 0 1px var(--blue) inset;
  }
  .radio.soon {
    cursor: default;
  }
  .radio.soon .pic {
    opacity: 0.55;
    filter: grayscale(0.6);
  }
  .radio:focus-within {
    outline: 2px solid var(--blue);
    outline-offset: 2px;
  }
  input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .pic {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 240px;
  }
  .compact .pic {
    height: 144px;
  }
  img {
    display: block;
    max-width: 100%;
    max-height: 100%;
    height: 100%;
    width: auto;
    object-fit: contain;
  }
  /* the RM-08 is landscape: as wide as the card lets it, no taller than the handheld */
  img.rm08 {
    height: auto;
  }
  .head {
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
  .tag.chosen {
    border-color: var(--blue);
    color: var(--blue);
  }
  .line {
    color: var(--sub);
    font-size: 13px;
    line-height: 1.4;
  }
</style>
