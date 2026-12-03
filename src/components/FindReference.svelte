<script lang="ts">
  // S21.10: *Find by DOI…*, under a citation whose key has no reference. The field takes a DOI, an ISBN or an arXiv
  // number; nothing is looked up until *Find* is chosen, and the sentence above it says so. What is found is added
  // under the key already written: the controller's.
  import { modalFocus } from '../lib/dialog';
  import { handledByInputMethod } from '../lib/keys';
  import { closeFind, findAsk, findTyped } from '../lib/format-controller.svelte';
  import { words } from '../lib/words';

  const said = words.references;
  let typed = $state('');
  const key = $derived(findAsk.replacing?.name ?? '');

  $effect(() => {
    if (findAsk.open) typed = '';
  });

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Escape') closeFind();
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && typed.trim() !== '') void findTyped(typed);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

{#if findAsk.open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeFind()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-label={said.findTitle(key)} tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header>{said.findTitle(key)}</header>
      <div class="field">
        <label for="find-identifier">{said.findField}</label>
        <input
          id="find-identifier"
          type="text"
          placeholder={said.findExample}
          bind:value={typed}
          oninput={() => (findAsk.problem = null)}
          spellcheck="false"
          autocomplete="off"
        />
        {#if findAsk.problem}<p class="problem" role="alert">{findAsk.problem}</p>{/if}
        <p class="note">{said.findWhy(key)}</p>
      </div>
      <footer>
        <span class="spacer"></span>
        <button onclick={closeFind}>{said.cancel}</button>
        <button class="primary" disabled={typed.trim() === ''} onclick={() => void findTyped(typed)}>{said.find}</button>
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
    gap: 6px;
    padding: 12px 14px;
  }
  label {
    margin-top: 4px;
  }
  .note {
    margin: 0;
    font-size: 0.9em;
    color: var(--fg-muted);
  }
  .problem {
    margin: 0;
    color: var(--error);
  }
  input {
    font: inherit;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-editor);
    color: var(--fg);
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
