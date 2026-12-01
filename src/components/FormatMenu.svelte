<script lang="ts">
  // A toolbar button that opens a menu (S18.5). A menu inside it opens in its own place, under its line:
  // there is no room beside it in a window at 200%, and nothing to aim at.
  import { tick, type Snippet } from 'svelte';
  import { rove, typeahead, type Entry, type MenuGroup, type Submenu } from '../lib/format-bar';
  import { handledByInputMethod } from '../lib/keys';
  import { app } from '../lib/state.svelte';

  interface Props {
    label: string;
    groups: MenuGroup[];
    tabindex: number;
    stop: string;
    title?: string;
    grey?: string | null;
    onfocus?: () => void;
    button: Snippet;
    /** What stands above the lines, such as *Table*'s grid; given what closes the menu. Its `[data-first]`
     * takes the focus when the menu opens, and a `[data-rove]` in it is one stop of the arrows. */
    top?: Snippet<[(giveBack: boolean) => void]>;
    /** Lines above `top`, such as the row and column buttons above *Table*'s grid. */
    lead?: MenuGroup[];
    /** Open upwards, for a button at the bottom of the window (the PDF's zoom, S20.3). */
    above?: boolean;
  }
  let { label, groups, tabindex, stop, title, grey = null, onfocus, button, top, lead = [], above = false }: Props = $props();

  let open = $state(false);
  let expanded = $state<string | null>(null);
  let place = $state({ left: 0, top: 0, height: 0 });
  let trigger: HTMLButtonElement | undefined = $state();
  let menu: HTMLDivElement | undefined = $state();
  /** What had the focus, to have it back: the text for someone with a mouse, this button for someone with keys. */
  let before: HTMLElement | null = null;
  let typed = '';
  let typedAt = 0;

  const isSubmenu = (item: Entry | Submenu): item is Submenu => 'entries' in item;
  const lines = (): HTMLElement[] => [...(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"], [data-rove]') ?? [])];

  async function show(): Promise<void> {
    if (grey !== null) {
      app.notice = grey;
      return;
    }
    before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    expanded = null;
    open = true;
    await tick();
    if (!trigger || !menu) return;
    const at = trigger.getBoundingClientRect();
    const left = Math.max(4, Math.min(at.left, window.innerWidth - menu.offsetWidth - 4));
    if (above) {
      // Measured by what it holds, not by its box: its height is still the cap of the last time it opened.
      const height = Math.min(menu.scrollHeight + 2, at.top - 6);
      place = { left, top: Math.max(4, at.top - height - 2), height };
    } else {
      const top = at.bottom + 2;
      place = { left, top, height: window.innerHeight - top - 4 };
    }
    const all = lines();
    (menu.querySelector<HTMLElement>('[data-first]') ?? all.find((line) => line.getAttribute('aria-checked') === 'true') ?? all[0])?.focus();
  }

  function close(giveBack: boolean): void {
    open = false;
    if (giveBack && before?.isConnected) before.focus();
    before = null;
  }

  function choose(entry: Entry): void {
    close(true);
    if (entry.grey === null) entry.run();
    else app.notice = entry.grey;
  }

  async function toggle(item: Submenu): Promise<void> {
    expanded = expanded === item.label ? null : item.label;
    await tick();
  }

  function onkeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    const all = lines();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const line = all[at];
    if (event.key === 'Tab') return close(false);
    if (event.key === 'Escape') {
      close(true);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      // Into a menu inside this one, and out of it.
      const owner = line?.getAttribute('aria-expanded') ? line : (line?.closest('[data-submenu]')?.previousElementSibling as HTMLElement | null);
      const isOpen = owner?.getAttribute('aria-expanded') === 'true';
      if (owner && isOpen !== (event.key === 'ArrowRight')) {
        owner.click();
        owner.focus();
      }
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      all[rove(all.length, at, event.key)]?.focus();
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      typed = event.timeStamp - typedAt > 700 ? event.key : typed + event.key;
      typedAt = event.timeStamp;
      all[typeahead(all.map((each) => each.dataset.label ?? ''), at, typed)]?.focus();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<svelte:window
  onresize={() => open && close(true)}
  onpointerdowncapture={(event) => {
    if (open && !menu?.contains(event.target as Node) && !trigger?.contains(event.target as Node)) close(false);
  }}
/>

{#snippet items(list: MenuGroup[])}
  {#each list as group, index (index)}
    {#if index > 0}<div class="rule" role="separator"></div>{/if}
    {#each group as item (item.label)}
      {#if isSubmenu(item)}
        <button
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={expanded === item.label}
          tabindex="-1"
          data-label={item.label}
          onmousedown={(event) => event.preventDefault()}
          onclick={() => void toggle(item)}
        >
          <span class="mark" aria-hidden="true">{#if expanded === item.label}▾{:else}▸{/if}</span>
          <span class="name">{item.label}</span>
        </button>
        {#if expanded === item.label}
          <div class="submenu" role="menu" aria-label={item.label} data-submenu>
            {#each item.entries as entry (entry.label)}{@render line(entry)}{/each}
          </div>
        {/if}
      {:else}
        {@render line(item)}
      {/if}
    {/each}
  {/each}
{/snippet}

{#snippet line(entry: Entry)}
  <button
    role={entry.checked === undefined ? 'menuitem' : entry.radio ? 'menuitemradio' : 'menuitemcheckbox'}
    aria-checked={entry.checked}
    aria-disabled={entry.grey !== null}
    tabindex="-1"
    data-label={entry.label}
    title={entry.grey ?? undefined}
    onmousedown={(event) => event.preventDefault()}
    onclick={() => choose(entry)}
  >
    <span class="mark" aria-hidden="true">{#if entry.checked}✓{/if}</span>
    <span class="name">{entry.label}</span>
    {#if entry.key}<span class="key">{entry.key}</span>{/if}
  </button>
{/snippet}

<button
  bind:this={trigger}
  class="trigger"
  class:open
  aria-haspopup="menu"
  aria-expanded={open}
  aria-label={label}
  aria-disabled={grey !== null}
  data-stop={stop}
  {tabindex}
  title={open ? undefined : title}
  {onfocus}
  onmousedown={(event) => event.preventDefault()}
  onclick={() => (open ? close(true) : void show())}
  onkeydown={(event) => {
    if (event.key !== 'ArrowDown' || open) return;
    event.preventDefault();
    event.stopPropagation();
    void show();
  }}
>
  {@render button()}
  <span class="arrow" aria-hidden="true">▾</span>
</button>

{#if open}
  <div
    bind:this={menu}
    class="menu"
    role="menu"
    tabindex="-1"
    aria-label={label}
    style:left="{place.left}px"
    style:top="{place.top}px"
    style:max-height="{place.height}px"
    onmousedown={(event) => event.preventDefault()}
    onfocusout={(event) => {
      const to = event.relatedTarget as Node | null;
      if (to && !menu?.contains(to)) close(false); // a window opened by its key, say
    }}
    {onkeydown}
  >
    {#if lead.length > 0}{@render items(lead)}<div class="rule" role="separator"></div>{/if}
    {#if top}{@render top(close)}<div class="rule" role="separator"></div>{/if}
    {@render items(groups)}
  </div>
{/if}

<style>
  .trigger {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 32px;
    padding: 0 9px;
    border-color: transparent;
    white-space: nowrap;
  }
  .trigger.open {
    background: var(--bg-selected);
    border-color: var(--accent);
  }
  .arrow {
    font-size: 11px;
  }
  .menu {
    position: fixed;
    z-index: 40;
    min-width: 240px;
    max-width: calc(100vw - 8px);
    overflow-y: auto;
    padding: 4px;
    background: var(--bg-editor);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.25);
  }
  .menu button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 44px;
    padding: 0 14px 0 6px;
    border: none;
    text-align: left;
    font-size: 15px;
  }
  .trigger:focus,
  .menu button:focus {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .menu button:focus {
    background: var(--bg-selected);
  }
  .menu [aria-disabled='true'],
  .trigger[aria-disabled='true'] {
    color: var(--fg-muted);
    cursor: default;
  }
  .menu [aria-disabled='true'] .name {
    font-style: italic;
  }
  .submenu {
    padding-left: 22px;
  }
  .mark {
    flex: none;
    width: 18px;
    text-align: center;
  }
  .name {
    flex: 1;
  }
  .key {
    color: var(--fg-muted);
    white-space: nowrap;
  }
  .rule {
    height: 1px;
    margin: 4px 8px;
    background: var(--border);
  }
</style>
