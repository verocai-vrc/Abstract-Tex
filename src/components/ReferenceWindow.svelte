<script lang="ts">
  // S18.14: *Cross-reference*. The headings, figures, tables and numbered formulas of every file of the
  // document, found by their words; Enter or a click writes `Section~\ref{…}` where the cursor is.
  import { modalFocus } from '../lib/dialog';
  import { fuzzyMatch } from '../lib/fuzzy';
  import { closeReference, referenceAsk, referTo } from '../lib/format-controller.svelte';
  import { handledByInputMethod } from '../lib/keys';
  import { words } from '../lib/words';

  const said = words.format.referenceWindow;
  let typed = $state('');
  let marked = $state(0);
  const found = $derived(
    referenceAsk.found.filter(({ target }) =>
      typed
        .trim()
        .split(/\s+/)
        .every((word) => word === '' || fuzzyMatch(word, `${said.kinds[target.kind]} ${target.title}`) !== null),
    ),
  );

  $effect(() => {
    if (referenceAsk.open) typed = '';
  });
  $effect(() => {
    void typed;
    marked = 0;
  });

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Escape') closeReference();
    else if (event.key === 'ArrowDown') marked = Math.min(found.length - 1, marked + 1);
    else if (event.key === 'ArrowUp') marked = Math.max(0, marked - 1);
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && found[marked]) void referTo(found[marked]!);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

{#if referenceAsk.open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeReference()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-label={said.title} tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header>
        <span>{said.title}</span>
        <button class="ghost" onclick={closeReference} aria-label={said.close}>✕</button>
      </header>
      <div class="search">
        <label for="reference-search">{said.search}</label>
        <input id="reference-search" type="search" placeholder={said.searchExample} bind:value={typed} spellcheck="false" autocomplete="off" />
        {#if referenceAsk.replacing}<p class="replacing">{words.references.replacing(referenceAsk.replacing.name)}</p>{/if}
      </div>
      <ul class="list" role="listbox" aria-label={said.title}>
        {#each found as item, index (`${item.file}:${item.target.line}:${item.target.kind}`)}
          <li role="option" aria-selected={index === marked}>
            <button
              class:marked={index === marked}
              onmousedown={(event) => event.preventDefault()}
              onmouseenter={() => (marked = index)}
              onclick={() => void referTo(item)}
            >
              <span class="kind">{said.kinds[item.target.kind]}</span>
              <span class="title">{item.target.title}</span>
              <span class="file">{item.file}</span>
            </button>
          </li>
        {:else}
          <li class="none">{referenceAsk.reading ? said.reading : referenceAsk.found.length === 0 ? said.empty : said.none}</li>
        {/each}
      </ul>
      {#if referenceAsk.unread.length > 0}
        <p class="unread">{said.unread(referenceAsk.unread.join(', '))}</p>
      {/if}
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
    padding-top: 8vh;
  }
  .dialog-box {
    width: min(620px, 94vw);
    max-height: 76vh;
    display: flex;
    flex-direction: column;
    background: var(--bg-panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.25);
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 14px;
    border-bottom: 1px solid var(--border);
    font-weight: 600;
  }
  .search {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 14px 8px;
  }
  input {
    font: inherit;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-editor);
    color: var(--fg);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0 8px 10px;
    overflow-y: auto;
  }
  .list button {
    display: grid;
    grid-template-columns: 6.5em 1fr auto;
    gap: 10px;
    align-items: baseline;
    width: 100%;
    padding: 6px 8px;
    border-color: transparent;
    text-align: left;
  }
  .list button.marked {
    background: var(--bg-selected);
    border-color: var(--accent);
  }
  .kind {
    color: var(--fg-muted);
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file {
    color: var(--fg-muted);
    font-size: 0.9em;
  }
  .replacing {
    margin: 0;
    color: var(--fg-muted);
  }
  .none,
  .unread {
    padding: 8px;
    margin: 0;
    color: var(--fg-muted);
  }
  .unread {
    padding: 0 16px 12px;
  }
</style>
