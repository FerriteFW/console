<script lang="ts">
  // Decoders › Pager names (DEC-24, LINK-75, decision 514): up to sixteen capcodes, each with a name of up to 12
  // characters, shown on the radio in the capcode's place (DEC-24.1); Named only (MENU 0 4 2 6) keeps only their
  // pages. Checked as the radio keeps them (ferrite's own link session says why not); a capcode named once.
  import ListPage from "../components/ListPage.svelte";
  import ListDetail from "../components/ListDetail.svelte";
  import { pager } from "../lists.svelte";
  import { loadCore, type PagerName } from "../core";

  let coreUp = $state(false);
  void loadCore().then(() => (coreUp = true));

  type Row = { i: number; n: PagerName | null };
  const rows = $derived<Row[]>(pager.items.map((n, i) => ({ i, n })));
  const changed = $derived(new Set(pager.changes.map((c) => Number(c.label.replace("Name ", "")) - 1)));
  let picked = $state<string | null>(pager.focus);
  let notice = $state<{ text: string; undo: boolean } | null>(null);
  const twice = (r: Row) => !!r.n && pager.items.some((m, j) => j < r.i && m?.capcode === r.n!.capcode);
  const problem = (r: Row) => (r.n ? (twice(r) ? `capcode ${r.n.capcode} is named already` : pager.problem(r.n)) : undefined);
  const used = $derived(rows.filter((r) => r.n).length);

  function clear(r: Row) {
    pager.clear(r.i);
    notice = { text: `Cleared name ${r.i + 1}${r.n?.name ? ` "${r.n.name}"` : ""}.`, undo: true };
  }
  function capcode(r: Row, v: string) {
    const c = v.trim() === "" ? 0 : Number(v.trim());
    pager.edit(r.i, { capcode: Number.isFinite(c) ? c : -1 });
  }
</script>

<ListPage store={pager} label="Pager names" bind:notice>
  {#if coreUp}
  <ListDetail
    title="Pager names"
    count={`${used}/16`}
    items={rows}
    id={(r) => String(r.i)}
    bind:picked
    detailLabel={(r) => `Name ${r.i + 1}`}
    rowClass={(r) => (changed.has(r.i) ? (pager.base?.[r.i] ? "changed" : "added") : "")}
    empty="Read the radio to see its pager names, or open a file."
    pick="Choose a place."
  >
    {#snippet row(r)}
      <span class="num">{r.i + 1}</span>
      <span class="nm">{r.n ? r.n.name || "(no name)" : ""}{#if !r.n}<span class="free">empty</span>{/if}</span>
      {#if problem(r)}<span class="warn" title={problem(r)}>!</span>{/if}
      <span class="side mono">{r.n?.capcode || ""}</span>
    {/snippet}
    {#snippet header(r)}
      <button class="btn danger" disabled={!r.n} aria-label={`Clear name ${r.i + 1}`} title="Clear the capcode and the name (undoable)" onclick={() => clear(r)}
        >Clear</button
      >
    {/snippet}
    {#snippet detail(r)}
      {#if problem(r)}<p class="problem" role="alert">{problem(r)}</p>{/if}
      {#key r.i}
        <div class="form">
          <label>
            <span>Capcode</span>
            <input
              class="mono"
              value={r.n?.capcode || ""}
              inputmode="numeric"
              maxlength="7"
              autocomplete="off"
              placeholder="e.g. 1234567"
              onchange={(e) => capcode(r, e.currentTarget.value)}
              aria-label="Capcode"
            />
          </label>
          <label>
            <span>Name</span>
            <input value={r.n?.name ?? ""} maxlength="12" placeholder="e.g. Fire hall 3" onchange={(e) => pager.edit(r.i, { name: e.currentTarget.value })} aria-label="Pager name" />
          </label>
        </div>
      {/key}
      <p class="sub small">Capcode: 1 to 2097151, each named once. Name: 1 to 12 characters. The radio shows the name in place of the capcode on its pages.</p>
      <p class="sub small">On the radio: MENU 0 4 2 6 Named only keeps only these capcodes' pages. The names are set here; the radio has no editor for them yet.</p>
    {/snippet}
  </ListDetail>
  {/if}
</ListPage>

<style>
  .problem {
    margin: 10px 0 0;
    padding: 6px 10px;
    border: 1px solid var(--red);
    border-radius: 6px;
    color: var(--red);
  }
  .form {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 10px;
    margin-top: 12px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  label > span {
    color: var(--sub);
    font-size: 11px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  input {
    height: 32px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    min-width: 0;
  }
  .mono {
    font-family: "JetBrains Mono", monospace;
  }
  .free {
    color: var(--dim);
  }
  .small {
    font-size: 12px;
    margin: 6px 0 0;
  }
  .btn.danger {
    color: var(--red);
  }
  .btn.danger:hover:not(:disabled) {
    border-color: var(--red);
  }
</style>
