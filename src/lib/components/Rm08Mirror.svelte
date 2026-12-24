<script lang="ts">
  // Live View's screen on the RM-08: Ferrite's screen mirror (LINK-80), over USB the radio's real pixels, over
  // Bluetooth its drawing commands (LINK-80.1), in place
  // of the readback the RT-950 Pro sends (the RM-08's Ferrite sends none). rm08screen.ts decodes; this draws what
  // changed once a frame.
  import { onDestroy, onMount } from "svelte";
  import { newScreenView } from "../core";
  import { Mirror, ViewDecoder, type MirrorLink } from "../rm08screen";
  import { debugLog } from "../debuglog";

  let { link, w = 320, h = 240 }: { link: MirrorLink; w?: number; h?: number } = $props();
  let canvas: HTMLCanvasElement | undefined = $state();
  let shown = $state(false);
  let mirror: Mirror | null = null;
  let frame = 0;
  let check: ReturnType<typeof setTimeout> | undefined;

  function paint() {
    frame = requestAnimationFrame(paint);
    const m = mirror;
    const ctx = canvas?.getContext("2d");
    if (!m || !ctx) return;
    const d = m.dec.takeDirty();
    if (!d) return;
    const [x0, y0, x1, y1] = d;
    const dw = x1 - x0 + 1;
    const dh = y1 - y0 + 1;
    const img = ctx.createImageData(dw, dh);
    const px = m.dec.px;
    let o = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = px[y * m.dec.w + x];
        img.data[o] = (((c >> 11) & 31) * 255) / 31;
        img.data[o + 1] = (((c >> 5) & 63) * 255) / 63;
        img.data[o + 2] = ((c & 31) * 255) / 31;
        img.data[o + 3] = 255;
        o += 4;
      }
    }
    ctx.putImageData(img, x0, y0);
    shown = true;
  }

  onMount(() => {
    const view = link.commands ? newScreenView() : null;
    mirror = new Mirror(link, w, h, view ? new ViewDecoder(view, w, h) : undefined);
    mirror.start();
    debugLog("rm08 mirror: started");
    frame = requestAnimationFrame(paint);
    check = setTimeout(() => debugLog(`rm08 mirror: ${mirror?.reports ?? 0} reports, ${mirror?.dec.syncs ?? 0} syncs in 3 s`), 3000);
  });
  onDestroy(() => {
    cancelAnimationFrame(frame);
    clearTimeout(check);
    mirror?.stop();
    mirror = null;
  });
</script>

<div class="wrap" style:width={`${w}px`} style:height={`${h}px`}>
  <canvas bind:this={canvas} width={w} height={h} aria-label="The radio's screen, mirrored pixel for pixel"></canvas>
  {#if !shown}<div class="wait">Reading the screen…</div>{/if}
</div>

<style>
  .wrap {
    position: relative;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    image-rendering: pixelated;
    background: #000;
  }
  .wait {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: #ccc;
    font-size: 14px;
  }
</style>
