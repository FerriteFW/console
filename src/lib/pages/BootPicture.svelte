<script lang="ts">
  // The boot picture (ferrite manual BOOT-20): a picture from a file, cropped to the radio's screen, previewed as the
  // radio will show it, and written over the cable; the one on the radio read back, or removed.
  import WritesNote from "../components/WritesNote.svelte";
  import { bootPicture, canBoot } from "../bootpicture.svelte";
  import { BOOT_PICTURE_FROM, cropRect, screenOf } from "../bootpic";
  import { radio } from "../radio.svelte";
  import { fromRgb565, toRgb565 } from "../sstv";

  const connected = $derived(radio.phase === "connected");
  const busy = $derived(!!bootPicture.busy || !!radio.busy);
  const size = $derived(screenOf(radio.model?.screen));
  const supported = $derived(!connected || canBoot());
  $effect(() => bootPicture.look(radio.connectedLink));

  // the picture picked, not written yet, and the part of it shown
  let picked = $state.raw<{ bmp: ImageBitmap; name: string } | null>(null);
  let zoom = $state(1);
  let cx = $state(0.5);
  let cy = $state(0.5);
  let pickError = $state("");
  const crop = $derived(picked && cropRect(picked.bmp.width, picked.bmp.height, size, zoom, cx, cy));

  /** The crop at the screen's size, as the radio holds it (RGB565). */
  const px = $derived.by(() => {
    if (!picked || !crop) return null;
    const c = document.createElement("canvas");
    c.width = size.w;
    c.height = size.h;
    const g = c.getContext("2d")!;
    g.imageSmoothingQuality = "high";
    // a picture with see-through parts goes on black, as the radio's screen is behind it
    g.fillRect(0, 0, size.w, size.h);
    g.drawImage(picked.bmp, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, size.w, size.h);
    return toRgb565(g.getImageData(0, 0, size.w, size.h).data);
  });

  async function pick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = "";
    if (!f) return;
    pickError = "";
    try {
      const bmp = await createImageBitmap(f);
      drop();
      picked = { bmp, name: f.name };
    } catch {
      pickError = `${f.name} didn't open: pick a PNG or JPEG picture.`;
    }
  }

  function drop() {
    picked?.bmp.close();
    picked = null;
    [zoom, cx, cy] = [1, 0.5, 0.5];
  }

  async function write() {
    if (!px) return;
    await bootPicture.write(px);
    if (!bootPicture.error) drop();
  }

  // the crop moved by dragging the preview, or with the arrow keys on it
  let from: { x: number; y: number; cx: number; cy: number } | null = null;
  function move(dx: number, dy: number, at = { cx, cy }) {
    if (!picked || !crop) return;
    const { width, height } = picked.bmp;
    const inside = (v: number, part: number, all: number) => Math.min(Math.max(v, part / all / 2), 1 - part / all / 2);
    cx = inside(at.cx - (dx * crop.sw) / width, crop.sw, width);
    cy = inside(at.cy - (dy * crop.sh) / height, crop.sh, height);
  }
  function drag(e: PointerEvent) {
    const c = e.currentTarget as HTMLCanvasElement;
    if (e.type === "pointerdown") {
      c.setPointerCapture(e.pointerId);
      from = { x: e.clientX, y: e.clientY, cx, cy };
    } else if (from) {
      const r = c.getBoundingClientRect();
      move((e.clientX - from.x) / r.width, (e.clientY - from.y) / r.height, from);
      if (e.type !== "pointermove") from = null;
    }
  }
  function nudge(e: KeyboardEvent) {
    const d = { ArrowLeft: [0.02, 0], ArrowRight: [-0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02] }[e.key];
    if (!d) return;
    e.preventDefault();
    move(d[0], d[1]);
  }

  function paint(node: HTMLCanvasElement, a: { px: Uint8Array; w: number; h: number }) {
    const draw = ({ px, w, h }: typeof a) => {
      if (px.length !== w * h * 2) return;
      node.width = w;
      node.height = h;
      node.getContext("2d")!.putImageData(new ImageData(fromRgb565(px), w, h), 0, 0);
    };
    draw(a);
    return { update: draw };
  }

  const pct = $derived(bootPicture.total ? Math.round((100 * bootPicture.done) / bootPicture.total) : 0);
  const why = $derived(radio.writeRefusal ?? (connected && !radio.wired ? "Connect by the cable: a boot picture isn't written over Bluetooth" : null));
  const blocked = $derived(!connected || !supported || busy || !!why);
</script>

<div class="pg">
  <WritesNote />
  <div class="pg-bar" role="toolbar" aria-label="Boot picture">
    <div class="grp">
      <button class="btn" disabled={!connected || !supported || busy} onclick={() => bootPicture.read()} title="Read the boot picture on the radio">Read from radio</button>
    </div>
  </div>

  <div class="pg-status" aria-live="polite" data-status>
    {#if bootPicture.busy}
      <span>{bootPicture.busy}… {pct} %</span> <progress max="100" value={pct} aria-label={bootPicture.busy}></progress>
    {:else if !connected}
      <span>Connect a radio to write a boot picture to it.</span>
    {/if}
  </div>
  {#if !supported}<div class="pg-banner warn" data-k="needs-version">A boot picture needs Ferrite {BOOT_PICTURE_FROM} or newer.</div>{/if}
  {#if bootPicture.error}<div class="pg-banner" role="alert">{bootPicture.error}</div>{/if}
  {#if pickError}<div class="pg-banner" role="alert">{pickError}</div>{/if}
  {#if bootPicture.notice}<div class="pg-banner ok" aria-live="polite">{bootPicture.notice}</div>{/if}

  <p class="sub small">
    A picture of your own, shown after the Ferrite logo when the radio switches on. It stays through updates; a reset of the radio clears it. Writing
    goes over the cable only. To show it, set <a href="#/settings">Boot screen</a> (MENU 0 7 3 3) to Picture; Picture time below it is how long it stays.
  </p>

  <div class="two">
    <section class="card" aria-label="New picture">
      <h3>New picture</h3>
      {#if picked && px}
        <canvas
          class="screen drag"
          use:paint={{ px, ...size }}
          tabindex="0"
          role="application"
          aria-label="Preview: drag it, or use the arrow keys, to move the crop"
          onpointerdown={drag}
          onpointermove={drag}
          onpointerup={drag}
          onpointercancel={drag}
          onkeydown={nudge}
        ></canvas>
        <div class="cap"><b>{picked.name}</b> <span class="tag amber">not written</span></div>
        <label class="zoom">Zoom <input type="range" min="1" max="4" step="0.05" bind:value={zoom} disabled={busy} /></label>
      {:else}
        <div class="screen empty" style:aspect-ratio={`${size.w} / ${size.h}`}>{size.w} x {size.h}</div>
      {/if}
      <div class="acts">
        <label class="btn" class:disabled={busy}
          >Pick a picture…<input type="file" accept="image/png,image/jpeg" hidden disabled={busy} aria-label="Boot picture file" onchange={pick} /></label
        >
        {#if picked}
          <button class="btn primary" disabled={blocked} title={why ?? "Write this picture to the radio"} onclick={write}>Write to radio</button>
          <button class="btn quiet" disabled={busy} onclick={drop}>Cancel</button>
        {/if}
      </div>
      {#if picked && why}<p class="sub small" data-k="why">{why}.</p>{/if}
    </section>

    <section class="card" aria-label="On the radio">
      <h3>On the radio</h3>
      {#if bootPicture.stored}
        <canvas class="screen" use:paint={{ px: bootPicture.stored, ...size }} aria-label="Picture on the radio"></canvas>
      {:else}
        <div class="screen empty" style:aspect-ratio={`${size.w} / ${size.h}`}>{bootPicture.stored === null ? "No picture" : "Not read yet"}</div>
      {/if}
      <div class="acts">
        <button class="btn" disabled={blocked || bootPicture.stored === null} title={why ?? "Erase the boot picture on the radio"} onclick={() => bootPicture.remove()}>Remove</button>
      </div>
    </section>
  </div>
</div>

<style>
  h3 {
    margin: 0;
    font-size: 15px;
  }
  .small {
    font-size: 12px;
  }
  .two {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
  }
  .screen {
    width: 240px;
    border-radius: 4px;
    background: var(--bg);
  }
  .drag {
    cursor: move;
    touch-action: none;
  }
  .empty {
    display: grid;
    place-items: center;
    color: var(--dim);
    border: 1px dashed var(--line);
    box-sizing: border-box;
  }
  .cap {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: baseline;
    max-width: 240px;
    overflow-wrap: anywhere;
    font-size: 13px;
  }
  .zoom {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 13px;
  }
  .zoom input {
    flex: 1;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  label.btn.disabled {
    opacity: 0.5;
    pointer-events: none;
  }
  .pg-banner.ok {
    border-color: var(--green);
    color: var(--text);
  }
</style>
