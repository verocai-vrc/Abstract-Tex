<script lang="ts">
  // S18.11: *Link* asks for the address and the words to show, as Word's window does. What is written, and
  // the line the document needs for it, is the controller's.
  import { modalFocus } from '../lib/dialog';
  import { handledByInputMethod } from '../lib/keys';
  import { cancelLink, linkAsk, makeLink } from '../lib/format-controller.svelte';
  import { words } from '../lib/words';

  const said = words.format.linkWindow;
  let address = $state('');
  let shown = $state('');

  // Each time it opens: the address empty, the words those that were selected.
  $effect(() => {
    if (!linkAsk.open) return;
    address = '';
    shown = linkAsk.words;
  });

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Escape') cancelLink();
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && address.trim() !== '') makeLink(address, shown);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

{#if linkAsk.open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && cancelLink()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-label={said.title} tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header>{said.title}</header>
      <div class="field">
        <label for="link-address">{said.address}</label>
        <input id="link-address" type="text" placeholder={said.addressExample} bind:value={address} spellcheck="false" autocomplete="off" />
        <label for="link-shown">{said.shown}</label>
        <input id="link-shown" type="text" bind:value={shown} autocomplete="off" />
        <p class="note">{said.shownEmpty}</p>
      </div>
      <footer>
        <span class="spacer"></span>
        <button onclick={cancelLink}>{said.cancel}</button>
        <button class="primary" disabled={address.trim() === ''} onclick={() => makeLink(address, shown)}>{said.insert}</button>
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
