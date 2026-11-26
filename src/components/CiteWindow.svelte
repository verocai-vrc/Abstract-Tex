<script lang="ts">
  // S18.13: *Cite*. The document's references, found by author, title and year as `\cite{` completion finds
  // them; Enter cites the one marked. The same field takes a DOI, arXiv number or ISBN, looked up as a paste.
  import { bibliography } from '../lib/bibliography.svelte';
  import { modalFocus } from '../lib/dialog';
  import { citeLabel } from '../lib/editor/cite';
  import { searchEntries } from '../lib/editor/format/cite-insert';
  import { citeAsk, citeKey, citeTyped, closeCite } from '../lib/format-controller.svelte';
  import { handledByInputMethod } from '../lib/keys';
  import { words } from '../lib/words';

  const said = words.format.citeWindow;
  let typed = $state('');
  let marked = $state(0);
  const all = $derived([...bibliography.entries.values()]);
  const found = $derived(searchEntries(all, typed).slice(0, 200));

  $effect(() => {
    if (citeAsk.open) typed = '';
  });
  $effect(() => {
    void typed;
    marked = 0;
  });

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Escape') closeCite();
    else if (event.key === 'ArrowDown') marked = Math.min(found.length - 1, marked + 1);
    else if (event.key === 'ArrowUp') marked = Math.max(0, marked - 1);
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) void citeTyped(typed, found[marked]?.key ?? null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

{#if citeAsk.open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeCite()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-label={said.title} tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header>
        <span>{said.title}</span>
        <button class="ghost" onclick={closeCite} aria-label={said.close}>✕</button>
      </header>
      <div class="search">
        <label for="cite-search">{said.search}</label>
        <input id="cite-search" type="search" placeholder={said.searchExample} bind:value={typed} spellcheck="false" autocomplete="off" />
      </div>
      <ul class="list" role="listbox" aria-label={said.title}>
        {#each found as entry, index (entry.key)}
          <li role="option" aria-selected={index === marked}>
            <button
              class:marked={index === marked}
              onmousedown={(event) => event.preventDefault()}
              onmouseenter={() => (marked = index)}
              onclick={() => citeKey(entry.key)}
            >
              <span class="who">{citeLabel(entry) || entry.key}</span>
              <span class="title">{entry.title ?? ''}</span>
            </button>
          </li>
        {:else}
          <li class="none">{all.length === 0 ? said.empty : said.none}</li>
        {/each}
      </ul>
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
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    width: 100%;
    padding: 6px 8px;
    border-color: transparent;
    text-align: left;
  }
  .list button.marked {
    background: var(--bg-selected);
    border-color: var(--accent);
  }
  .who {
    font-weight: 600;
  }
  .title {
    color: var(--fg-muted);
  }
  .none {
    padding: 8px;
    color: var(--fg-muted);
  }
</style>
