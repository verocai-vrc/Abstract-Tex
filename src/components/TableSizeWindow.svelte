<script lang="ts">
  // S19.9: *Table ▸ Other size…*: rows and columns as numbers, up to 200 rows and 20 columns.
  import { modalFocus } from '../lib/dialog';
  import { handledByInputMethod } from '../lib/keys';
  import { cancelTable, insertTableOf, tableAsk } from '../lib/format-controller.svelte';
  import { words } from '../lib/words';

  const said = words.format.tableWindow;
  let rows = $state(3);
  let columns = $state(3);

  $effect(() => {
    if (!tableAsk.open) return;
    rows = 3;
    columns = 3;
  });

  const fits = (n: number, most: number): boolean => Number.isInteger(n) && n >= 1 && n <= most;
  const ready = $derived(fits(rows, 200) && fits(columns, 20));

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Escape') cancelTable();
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && ready) insertTableOf(rows, columns);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

{#if tableAsk.open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && cancelTable()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-label={said.title} tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header>{said.title}</header>
      <div class="field">
        <div class="numbers">
          <label>{said.rows} <input type="number" min="1" max="200" data-first-answer bind:value={rows} onfocus={(event) => event.currentTarget.select()} /></label>
          <label>{said.columns} <input type="number" min="1" max="20" bind:value={columns} onfocus={(event) => event.currentTarget.select()} /></label>
        </div>
        <p class="note">{said.limits}</p>
      </div>
      <footer>
        <span class="spacer"></span>
        <button onclick={cancelTable}>{said.cancel}</button>
        <button class="primary" disabled={!ready} onclick={() => insertTableOf(rows, columns)}>{said.insert}</button>
      </footer>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: rgba(0, 0, 0, 0.18);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 12vh;
  }
  .dialog-box {
    width: min(460px, 92vw);
    display: flex;
    flex-direction: column;
    background: var(--bg-panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.25);
  }
  header {
    padding: 12px 14px;
    border-bottom: 1px solid var(--border);
    font-weight: 600;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
  }
  .numbers {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  input {
    width: 6em;
    min-height: 32px;
    font: inherit;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-editor);
    color: var(--fg);
  }
  .note {
    margin: 0;
    font-size: 0.9em;
    color: var(--fg-muted);
  }
  footer {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    border-top: 1px solid var(--border);
  }
  footer .spacer {
    flex: 1;
  }
</style>
