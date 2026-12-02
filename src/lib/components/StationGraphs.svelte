<script lang="ts">
  // Decision 397: a heard station's speed, altitude and weather over time, from what Console recorded while
  // connected (history.svelte.ts): one small chart a measure, only those the station sends.
  import { history, type Sample } from "../history.svelte";
  import LineChart from "./LineChart.svelte";
  import { altIn, aprs, rainIn, speedIn, tempIn } from "../aprs.svelte";

  let { call }: { call: string } = $props();

  type Conv = (v: number, units: number) => [number, string];
  const same = (unit: string): Conv => (v) => [v, unit];
  // console#155: in the radio's Units (0 6 4), as the radio shows them
  const SERIES: { k: keyof Sample; title: string; conv: Conv; digits?: number }[] = [
    { k: "speed", title: "Speed", conv: speedIn },
    { k: "alt", title: "Altitude", conv: altIn },
    { k: "temp", title: "Temperature", conv: tempIn, digits: 1 },
    { k: "wind", title: "Wind", conv: speedIn, digits: 1 },
    { k: "gust", title: "Gusts", conv: speedIn, digits: 1 },
    { k: "hum", title: "Humidity", conv: same("%") },
    { k: "hpa", title: "Pressure", conv: same("hPa"), digits: 1 },
    { k: "rain", title: "Rain, last hour", conv: rainIn, digits: 1 },
  ];
  const samples = $derived(history.of(call));
  const charts = $derived(
    SERIES.map((s) => ({
      ...s,
      unit: s.conv(0, aprs.units)[1],
      points: samples.flatMap((p) => (p[s.k] === null ? [] : [{ t: p.t, v: s.conv(p[s.k] as number, aprs.units)[0] }])),
    })).filter((s) => s.points.length > 0),
  );
</script>

<div class="graphs" data-k="graphs">
  {#if samples.length < 2}
    <p class="sub">
      {samples.length ? "One reading so far." : "No readings yet."} The radio keeps only the latest; Console records each one it sees while it is connected,
      for 3 days, and draws them here.
    </p>
  {/if}
  {#if samples.length}
    <div class="grid">
      {#each charts as c (c.k)}<LineChart title={c.title} unit={c.unit} digits={c.digits ?? 0} points={c.points} />{/each}
    </div>
  {/if}
</div>

<style>
  .graphs {
    padding: 8px 4px 12px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 14px 20px;
  }
</style>
