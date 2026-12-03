<script lang="ts">
  // S18.13: *Cite*. The document's references, found by author, title and year as `\cite{` completion finds
  // them; Enter cites the one marked. The same field takes a DOI, arXiv number or ISBN, looked up as a paste.
  import { bibliography } from '../lib/bibliography.svelte';
  import { modalFocus } from '../lib/dialog';
  import { citeLabel } from '../lib/editor/cite';
  import { searchEntries } from '../lib/editor/format/cite-insert';
  import { citeAsk, citeFormsOffered, citeKey, citeTyped, closeCite } from '../lib/format-controller.svelte';
  import { citeExamples } from '../lib/references-controller.svelte';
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

  // S21.8: the two forms and a page, where the document has them; beside each form, the marked reference as the
  // document's style prints it.
  const offered = $derived(citeAsk.open && citeFormsOffered());
  let examples = $state<{ parens: string | null; name: string | null }>({ parens: null, name: null });
  $effect(() => {
    const key = found[marked]?.key;
    const page = citeAsk.page;
    if (!offered || key === undefined) {
      examples = { parens: null, name: null };
      return;
    }
    let current = true;
    void citeExamples(key, page).then((made) => {
      if (current) examples = made;
    });
    return () => {
      current = false;
    };
  });

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    // The arrows move through the list from the search field; on the forms they choose a form, as a radio's do.
    const inList = event.target instanceof HTMLInputElement && event.target.type !== 'radio';
    if (event.key === 'Escape') closeCite();
    else if (event.key === 'ArrowDown' && inList) marked = Math.min(found.length - 1, marked + 1);
    else if (event.key === 'ArrowUp' && inList) marked = Math.max(0, marked - 1);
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
        {#if citeAsk.replacing}<p class="replacing">{words.references.replacing(citeAsk.replacing.name)}</p>{/if}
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
      <!-- In place of a key, the citation keeps its own form and page: only the key changes. -->
      {#if !citeAsk.replacing}
      <div class="how">
        {#if offered}
          <div class="forms" role="radiogroup" aria-labelledby="cite-how">
            <span class="label" id="cite-how">{said.how}</span>
            <div class="choices">
            <label>
              <input type="radio" name="cite-form" value="parens" bind:group={citeAsk.form} />
              {said.parens}
              {#if examples.parens}<span class="example">{examples.parens}</span>{/if}
            </label>
            <label>
              <input type="radio" name="cite-form" value="name" bind:group={citeAsk.form} />
              {said.name}
              {#if examples.name}<span class="example">{examples.name}</span>{/if}
            </label>
            </div>
          </div>
        {/if}
        <label class="page">
          <span class="label">{said.page}</span>
          <input type="text" bind:value={citeAsk.page} placeholder={said.pageHint} spellcheck="false" autocomplete="off" />
        </label>
      </div>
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
  .how {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 14px 12px;
    border-top: 1px solid var(--border);
  }
  .forms {
    display: flex;
    align-items: flex-start;
    gap: 6px;
  }
  .choices {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .forms label,
  .page {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .label {
    min-width: 3.5em;
    color: var(--fg-muted);
  }
  .example {
    color: var(--fg-muted);
  }
  .page input {
    width: 8em;
  }
  .replacing {
    margin: 0;
    color: var(--fg-muted);
  }
  .title {
    color: var(--fg-muted);
  }
  .none {
    padding: 8px;
    color: var(--fg-muted);
  }
</style>
