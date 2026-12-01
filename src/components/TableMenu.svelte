<script lang="ts">
  // S19.9: *Table ▾*. A grid of 10 rows by 8 columns: the pointer or the arrows mark a size, which is shown and
  // read aloud, and a click or Enter writes it. *Other size…* below opens a window for any size.
  import FormatMenu from './FormatMenu.svelte';
  import { gridMove, GRID } from '../lib/editor/format/table';
  import { insertTableOf } from '../lib/format-controller.svelte';
  import type { MenuGroup } from '../lib/format-bar';
  import { handledByInputMethod } from '../lib/keys';
  import { words } from '../lib/words';

  interface Props {
    groups: MenuGroup[];
    tabindex: number;
    title?: string;
    grey?: string | null;
    onfocus?: () => void;
  }
  let { groups, tabindex, title, grey = null, onfocus }: Props = $props();

  let size = $state({ rows: 1, columns: 1 });
  const rows = Array.from({ length: GRID.rows }, (_, k) => k + 1);
  const columns = Array.from({ length: GRID.columns }, (_, k) => k + 1);
  const cellId = (row: number, column: number): string => `table-grid-${row}-${column}`;

  function write(close: (giveBack: boolean) => void): void {
    const { rows: r, columns: c } = size;
    close(true);
    size = { rows: 1, columns: 1 };
    insertTableOf(r, c);
  }

  function onkeydown(event: KeyboardEvent, close: (giveBack: boolean) => void): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Enter' || event.key === ' ') {
      write(close);
    } else {
      const next = gridMove(size, event.key);
      // Down from the last row goes on to the lines below, as the menu takes it.
      if (next === size || (next.rows === size.rows && next.columns === size.columns && event.key === 'ArrowDown')) return;
      size = next;
    }
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<FormatMenu label={words.format.table} {groups} stop="table" {tabindex} {title} {grey} {onfocus}>
  {#snippet button()}{words.format.table}{/snippet}
  {#snippet top(close: (giveBack: boolean) => void)}
    <div
      class="grid"
      role="grid"
      tabindex="-1"
      data-first
      aria-label={words.format.tableGrid}
      aria-activedescendant={cellId(size.rows, size.columns)}
      onkeydown={(event) => onkeydown(event, close)}
    >
      {#each rows as row (row)}
        <div class="row" role="row">
          {#each columns as column (column)}
            <!-- svelte-ignore a11y_click_events_have_key_events (the grid takes the keys: arrows, Enter) -->
            <div
              id={cellId(row, column)}
              class="cell"
              class:marked={row <= size.rows && column <= size.columns}
              role="gridcell"
              tabindex="-1"
              aria-selected={row === size.rows && column === size.columns}
              aria-label={words.format.tableSizeSaid(row, column)}
              onpointerenter={() => (size = { rows: row, columns: column })}
              onmousedown={(event) => event.preventDefault()}
              onclick={() => {
                size = { rows: row, columns: column };
                write(close);
              }}
            ></div>
          {/each}
        </div>
      {/each}
    </div>
    <p class="size" aria-hidden="true">{words.format.tableSize(size.rows, size.columns)}</p>
  {/snippet}
</FormatMenu>

<style>
  .grid {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 8px 8px 0;
    width: max-content;
  }
  .grid:focus {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .row {
    display: flex;
    gap: 3px;
  }
  .cell {
    width: 22px;
    height: 22px;
    border: 1px solid var(--border);
    border-radius: 2px;
    background: var(--bg-editor);
    cursor: pointer;
  }
  .cell.marked {
    background: var(--bg-selected);
    border-color: var(--accent);
  }
  .size {
    margin: 6px 8px 2px;
    text-align: center;
  }
</style>
