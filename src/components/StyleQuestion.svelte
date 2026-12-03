<script lang="ts">
  // S21.7: the first time *Cite* opens in a document with no reference style, which style it is to have.
  import { modalFocus } from '../lib/dialog';
  import { handledByInputMethod } from '../lib/keys';
  import { cancelStyle, chooseStyle, styleAsk } from '../lib/references-controller.svelte';
  import { family } from '../lib/format-controller.svelte';
  import type { DocumentStyle } from '../lib/editor/format/references-style';
  import { words } from '../lib/words';

  const said = words.references;
  const STYLES = ['abnt', 'apa', 'ieee'] as const;
  let chosen = $state<DocumentStyle | null>(null);

  $effect(() => {
    if (styleAsk.open) chosen = null;
  });

  function onContinue(): void {
    if (chosen !== null) void chooseStyle(chosen, family());
  }

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Escape') cancelStyle();
    // On a button, Enter is that button's own: *Cancel* must cancel.
    else if (event.key === 'Enter' && chosen !== null && !(event.target instanceof HTMLButtonElement)) onContinue();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

{#if styleAsk.open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && cancelStyle()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-labelledby="style-question" tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header id="style-question">{said.styleTitle}</header>
      <div class="choices" role="radiogroup" aria-labelledby="style-question">
        {#each STYLES as style, index (style)}
          <label>
            <input type="radio" name="reference-style" value={style} bind:group={chosen} data-first-answer={index === 0 ? '' : undefined} />
            <span class="name">{said.styles[style].name}</span>
            <span class="example">{said.styles[style].example}</span>
          </label>
        {/each}
        {#if styleAsk.offerOwn}
          <label>
            <input type="radio" name="reference-style" value="own" bind:group={chosen} />
            <span class="name own">{said.keepOwn}</span>
          </label>
        {/if}
      </div>
      <footer>
        <span class="note">{said.later}</span>
        <span class="spacer"></span>
        <button onclick={cancelStyle}>{said.cancel}</button>
        <button class="primary" disabled={chosen === null} onclick={onContinue}>{said.continue}</button>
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
    width: min(480px, 92vw);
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
  .choices {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 14px;
  }
  label {
    display: grid;
    grid-template-columns: auto 5em 1fr;
    align-items: center;
    gap: 8px;
    min-height: 32px;
  }
  .name.own {
    grid-column: 2 / 4;
  }
  .example {
    color: var(--fg-muted);
  }
  footer {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    border-top: 1px solid var(--border);
  }
  .note {
    font-size: 0.9em;
    color: var(--fg-muted);
  }
  footer .spacer {
    flex: 1;
  }
</style>
