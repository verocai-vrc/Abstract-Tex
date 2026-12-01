<script lang="ts">
  // S20.6: the word count's window, opened from the status bar or the palette. It shows what Rust
  // counted after the last save (`word-count.svelte.ts`); it counts nothing itself.
  import { modalFocus } from '../lib/dialog';
  import { handledByInputMethod } from '../lib/keys';
  import { app } from '../lib/state.svelte';
  import { compare } from '../lib/compare.svelte';
  import { closeWordCount, wordCount } from '../lib/word-count.svelte';
  import { formatCount } from '../lib/word-count';
  import { words } from '../lib/words';

  const said = words.wordCount;
  const counted = $derived(wordCount.document);
  const selected = $derived(wordCount.selection);
  // The pages of the PDF on show: the document's own only when it is the whole document's latest, not an
  // older version being compared, nor a one-chapter draft.
  const pagesOfDocument = $derived(app.pdfPages !== null && !compare.mode && app.pdfDraftOf === null);

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeWordCount();
  }
</script>

{#if wordCount.windowOpen}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeWordCount()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-label={said.title} tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header>{said.title}</header>
      <div class="body">
        <table>
          {#if selected}
            <thead>
              <tr>
                <td></td>
                <th scope="col">{counted?.wholeDocument === false ? said.thisFile : said.document}</th>
                <th scope="col">{said.selection}</th>
              </tr>
            </thead>
          {/if}
          <tbody>
            <tr>
              <th scope="row">{said.words}</th>
              <td>{counted ? formatCount(counted.total.words) : said.noPages}</td>
              {#if selected}<td>{formatCount(selected.words)}</td>{/if}
            </tr>
            <tr>
              <th scope="row">{said.withSpaces}</th>
              <td>{counted ? formatCount(counted.total.charactersWithSpaces) : said.noPages}</td>
              {#if selected}<td>{formatCount(selected.charactersWithSpaces)}</td>{/if}
            </tr>
            <tr>
              <th scope="row">{said.noSpaces}</th>
              <td>{counted ? formatCount(counted.total.charactersWithoutSpaces) : said.noPages}</td>
              {#if selected}<td>{formatCount(selected.charactersWithoutSpaces)}</td>{/if}
            </tr>
            <tr>
              <th scope="row">{said.pages}</th>
              <td>{pagesOfDocument && app.pdfPages !== null ? formatCount(app.pdfPages) : said.noPages}</td>
              {#if selected}<td></td>{/if}
            </tr>
          </tbody>
        </table>
        {#if counted && counted.chapters.length > 0}
          <table class="chapters">
            <tbody>
              {#each counted.chapters as chapter, index (index)}
                <tr>
                  <th scope="row" class:muted={chapter.title === null}>{chapter.title ?? said.beforeFirstHeading}</th>
                  <td>{formatCount(chapter.words)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
        {#if counted && counted.notRead.length > 0}
          <p class="note">{said.notRead(counted.notRead)}</p>
        {/if}
        {#if counted && counted.notFollowed.length > 0}
          <p class="note">{said.notFollowed(counted.notFollowed)}</p>
        {/if}
        <p class="note">{said.notCounted}</p>
      </div>
      <footer>
        <span class="spacer"></span>
        <button class="primary" onclick={closeWordCount}>{said.close}</button>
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
    padding-top: 10vh;
  }
  .dialog-box {
    width: min(460px, 92vw);
    max-height: 80vh;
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
  .body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px 14px;
    overflow-y: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th,
  td {
    padding: 3px 0;
  }
  th[scope='row'] {
    text-align: left;
    font-weight: normal;
  }
  th[scope='col'] {
    text-align: right;
    font-weight: 600;
    padding-left: 16px;
  }
  td {
    text-align: right;
    padding-left: 16px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .chapters {
    border-top: 1px solid var(--border);
    padding-top: 6px;
  }
  .chapters th {
    overflow-wrap: anywhere;
  }
  .muted {
    color: var(--fg-muted);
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
