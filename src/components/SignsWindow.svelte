<script lang="ts">
  // S18.12: *Symbols…*, as Word's Symbol window: the signs in groups, found by their English name. A sign goes
  // where the cursor is and the window stays, so that several can be taken; Esc gives the text the focus.
  import { modalFocus } from '../lib/dialog';
  import { handledByInputMethod } from '../lib/keys';
  import { findSigns, SIGN_GROUPS } from '../lib/editor/format/signs';
  import { closeSigns, putSign, signsAsk } from '../lib/format-controller.svelte';
  import { words } from '../lib/words';

  const said = words.format.signsWindow;
  let typed = $state('');
  const found = $derived(findSigns(typed));
  const groups = $derived(
    SIGN_GROUPS.map((group) => ({ group, signs: found.filter((s) => s.group === group) })).filter((g) => g.signs.length > 0),
  );

  $effect(() => {
    if (signsAsk.open) typed = '';
  });

  function onKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Escape') closeSigns();
    else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && found.length > 0) putSign(found[0]!);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

{#if signsAsk.open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeSigns()}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="dialog-box" role="dialog" aria-modal="true" aria-label={said.title} tabindex="-1" use:modalFocus onkeydown={onKeydown}>
      <header>
        <span>{said.title}</span>
        <button class="ghost" onclick={closeSigns} aria-label={said.close}>✕</button>
      </header>
      <div class="search">
        <label for="signs-search">{said.search}</label>
        <input id="signs-search" type="search" placeholder={said.searchExample} bind:value={typed} spellcheck="false" autocomplete="off" />
      </div>
      <div class="groups">
        {#each groups as { group, signs } (group)}
          <h3>{said.groups[group]}</h3>
          <div class="grid">
            {#each signs as s (s.command)}
              <button
                class="sign"
                title={s.needs ? `${s.name}. ${said.needs}` : s.name}
                aria-label={s.name}
                onmousedown={(event) => event.preventDefault()}
                onclick={() => putSign(s)}>{s.sign}</button
              >
            {/each}
          </div>
        {:else}
          <p class="none">{said.none}</p>
        {/each}
      </div>
      <footer>
        <span class="spacer"></span>
        <button onclick={closeSigns}>{said.close}</button>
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
    width: min(560px, 94vw);
    max-height: 80vh;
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
    padding: 12px 14px 4px;
  }
  input {
    font: inherit;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-editor);
    color: var(--fg);
  }
  .groups {
    overflow-y: auto;
    padding: 4px 14px 12px;
  }
  h3 {
    margin: 12px 0 6px;
    font-size: 1em;
    font-weight: 600;
    color: var(--fg-muted);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(40px, 1fr));
    gap: 4px;
  }
  .sign {
    min-height: 40px;
    font-size: 1.3em;
    padding: 0;
  }
  .sign:focus {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .none {
    color: var(--fg-muted);
  }
  footer {
    display: flex;
    align-items: center;
    padding: 10px 14px;
    border-top: 1px solid var(--border);
  }
  footer .spacer {
    flex: 1;
  }
</style>
