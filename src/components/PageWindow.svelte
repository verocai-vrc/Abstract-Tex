<script lang="ts">
  // S18.17: *Page*. The letters, size, spacing, paper and margins of the whole document, as its settings say
  // them now. What the class does not have is not drawn; what the document says its own way shows where,
  // with none of the choices taken; *Use these* is grey until something is changed.
  import { modalFocus } from '../lib/dialog';
  import { closePage, pageAsk, usePage } from '../lib/format-controller.svelte';
  import type { Letters, Page, Paper, Place, Reading, Spacing } from '../lib/ipc';
  import { handledByInputMethod } from '../lib/keys';
  import { pageChange, startingChoices, type PageChoices } from '../lib/page';
  import { isTabStop, radioArrows } from '../lib/radios';
  import { words } from '../lib/words';

  const said = words.format.pageWindow;
  const SIZES = [10, 11, 12] as const;
  const SPACINGS: readonly Spacing[] = ['single', 'oneAndAHalf', 'double'];
  const PAPERS: readonly Paper[] = ['a4', 'letter'];
  const LETTERS: readonly Letters[] = ['times', 'palatino', 'helvetica'];
  const SIDES = ['left', 'right', 'top', 'bottom'] as const;

  let choices = $state<PageChoices | null>(null);
  const page = $derived(pageAsk.page);
  const change = $derived(page && choices ? pageChange(page, choices) : null);

  $effect(() => {
    choices = page ? startingChoices(page) : null;
  });

  const offered = (reading: Reading<unknown>): boolean => reading.how !== 'notOffered';
  const ownPlace = (reading: Reading<unknown>): Place | null => (reading.how === 'own' ? reading.place : null);
  const strangerPlace = (of: Page): Place | null => (of.knownClass ? null : ownPlace(of.size));

  /** The letters' list has no value for none taken: it shows a line that cannot be chosen again. */
  let lettersValue = $derived(choices?.letters === undefined ? '' : (choices.letters ?? 'class'));
  function chooseLetters(event: Event): void {
    if (!choices) return;
    const value = (event.currentTarget as HTMLSelectElement).value;
    choices.letters = value === 'class' ? null : (value as Letters);
  }

  function use(): void {
    if (change) void usePage(change);
  }

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closePage();
  }
</script>

{#snippet setIn(reading: Reading<unknown>)}
  {@const place = ownPlace(reading)}
  {#if place}
    <p class="own">{said.setIn(place.file, place.line)}</p>
  {/if}
{/snippet}

{#if pageAsk.open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closePage()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-label={said.title} tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header>
        <span>{said.title} <span class="whole">({said.whole})</span></span>
        <button class="ghost" onclick={closePage} aria-label={said.close}>✕</button>
      </header>
      <div class="body">
        {#if !page || !choices}
          <p class="muted">{said.reading}</p>
        {:else if strangerPlace(page)}
          {@const place = strangerPlace(page)!}
          <p>{said.stranger(place.file, place.line)}</p>
        {:else}
          {#if offered(page.letters)}
            <div class="row">
              <label class="name" for="page-letters">{said.letters}</label>
              <div>
                <select id="page-letters" value={lettersValue} onchange={chooseLetters}>
                  {#if choices.letters === undefined}<option value="" disabled>{said.noneTaken}</option>{/if}
                  <option value="class">{said.asItHas}</option>
                  {#each LETTERS as letters (letters)}<option value={letters}>{said.lettersNames[letters]}</option>{/each}
                </select>
                {@render setIn(page.letters)}
              </div>
            </div>
          {/if}
          {#if offered(page.size)}
            <div class="row" role="radiogroup" aria-labelledby="page-size" tabindex="-1" onkeydown={radioArrows}>
              <span class="name" id="page-size">{said.size}</span>
              <div>
                <div class="choices">
                  {#each SIZES as size (size)}
                    <label><input type="radio" name="page-size" value={size} bind:group={choices.size} tabindex={isTabStop(size, choices?.size, SIZES) ? 0 : -1} /> {size}</label>
                  {/each}
                </div>
                {@render setIn(page.size)}
              </div>
            </div>
          {/if}
          {#if offered(page.spacing)}
            <div class="row" role="radiogroup" aria-labelledby="page-spacing" tabindex="-1" onkeydown={radioArrows}>
              <span class="name" id="page-spacing">{said.spacing}</span>
              <div>
                <div class="choices">
                  {#each SPACINGS as spacing (spacing)}
                    <label><input type="radio" name="page-spacing" value={spacing} bind:group={choices.spacing} tabindex={isTabStop(spacing, choices?.spacing, SPACINGS) ? 0 : -1} /> {said.spacingNames[spacing]}</label>
                  {/each}
                </div>
                {@render setIn(page.spacing)}
              </div>
            </div>
          {/if}
          {#if offered(page.paper)}
            <div class="row" role="radiogroup" aria-labelledby="page-paper" tabindex="-1" onkeydown={radioArrows}>
              <span class="name" id="page-paper">{said.paper}</span>
              <div>
                <div class="choices">
                  {#each PAPERS as paper (paper)}
                    <label><input type="radio" name="page-paper" value={paper} bind:group={choices.paper} tabindex={isTabStop(paper, choices?.paper, PAPERS) ? 0 : -1} /> {said.paperNames[paper]}</label>
                  {/each}
                </div>
                {@render setIn(page.paper)}
              </div>
            </div>
          {/if}
          {#if offered(page.margins)}
            <div class="row" role="group" aria-labelledby="page-margins">
              <span class="name" id="page-margins">{said.margins}</span>
              <div>
                <div class="choices">
                  {#each SIDES as side (side)}
                    <label class="side">
                      {said.sides[side]}
                      <input type="number" min="0" step="0.1" inputmode="decimal" bind:value={choices.margins[side]} />
                    </label>
                  {/each}
                  <span>{said.cm}</span>
                </div>
                {#if page.margins.how === 'default'}<p class="muted">{said.asTheClass}</p>{/if}
                {@render setIn(page.margins)}
              </div>
            </div>
          {/if}
        {/if}
      </div>
      <footer>
        <button onclick={closePage}>{said.cancel}</button>
        <button class="primary" disabled={change === null} onclick={use}>{said.use}</button>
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
    padding-top: 8vh;
  }
  .dialog-box {
    width: min(620px, 94vw);
    max-height: 84vh;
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
  .whole {
    font-weight: normal;
    color: var(--fg-muted);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 14px;
    overflow-y: auto;
  }
  .row {
    display: grid;
    grid-template-columns: 7em 1fr;
    align-items: start;
    gap: 10px;
  }
  .name {
    padding: 4px 0 0;
    font-weight: 600;
  }
  .choices {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 18px;
  }
  .choices label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
  }
  .side input {
    width: 5em;
  }
  select,
  input[type='number'] {
    font: inherit;
    min-height: 32px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-editor);
    color: var(--fg);
  }
  /* On WebKitGTK the closed list was drawn by the GTK theme, dark and faint in the light look, whatever the
     colours above said. Without the native look it takes them, and its arrow is drawn here, in the text colour. */
  select {
    appearance: none;
    padding-right: 28px;
    background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
    background-position: calc(100% - 15px) 50%, calc(100% - 10px) 50%;
    background-size: 5px 5px;
    background-repeat: no-repeat;
  }
  select option {
    background: var(--bg-editor);
    color: var(--fg);
  }
  .own,
  .muted {
    margin: 4px 0 0;
    color: var(--fg-muted);
  }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 10px 14px;
    border-top: 1px solid var(--border);
  }
</style>
