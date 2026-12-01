<script module lang="ts">
  /** The last request for the focus that was answered. Outside the component: hiding the bar unmakes it. */
  let answered = 0;
</script>

<script lang="ts">
  // The toolbar (S18.5): one row over the panes, with what Word has in the same order. What does not fit
  // goes into More, from the right. A press says nothing about LaTeX; the edits are in `lib/editor/format`.
  import FormatMenu from './FormatMenu.svelte';
  import TableMenu from './TableMenu.svelte';
  import { activeEditor } from '../lib/editor/active-view.svelte';
  import { headingChoices, type Heading } from '../lib/editor/format/heading';
  import { INLINE, type Inline } from '../lib/editor/format/reader';
  import { PICTURE_SIZE_CHOICES } from '../lib/editor/format/picture';
  import { rove, whatFits, whyGrey, type Entry, type MenuGroup, type Submenu } from '../lib/format-bar';
  import {
    ALIGN_CHOICES,
    BAR_GROUPS,
    MORE_ITEMS,
    family,
    FORMULA_KINDS,
    format,
    FORMAT_KEYS,
    headingName,
    nameOf,
    SIZE_CHOICES,
    toggleToolbar,
    where,
    type FormatId,
    type Slot,
  } from '../lib/format-controller.svelte';
  import { handledByInputMethod } from '../lib/keys';
  import { app } from '../lib/state.svelte';
  import { words } from '../lib/words';

  /** Drawn on a grid of 16, as lines. */
  const ICONS: Partial<Record<FormatId, string>> = {
    undo: 'M6 2.5 2.5 6 6 9.5M2.5 6h7a3.75 3.75 0 0 1 0 7.5H6',
    redo: 'M10 2.5 13.5 6 10 9.5M13.5 6h-7a3.75 3.75 0 0 0 0 7.5H10',
    bold: 'M4.5 2.5H8.5a2.6 2.6 0 0 1 0 5.2h-4zM4.5 7.7h4.75a2.9 2.9 0 0 1 0 5.8H4.5z',
    italic: 'M7 2.5h5M4 13.5h5M9.5 2.5l-3 11',
    underline: 'M4.5 2v5a3.5 3.5 0 0 0 7 0V2M3.5 14h9',
    bullets: 'M6.5 3.5H14M6.5 8H14M6.5 12.5H14M2.5 3.5h1M2.5 8h1M2.5 12.5h1',
    numbers: 'M6.5 3.5H14M6.5 8H14M6.5 12.5H14M2 2.5l1.2-1v4.2M1.8 10.6c.4-1 2.2-.9 2.2.3 0 .9-1.6 1.6-2.2 2.8h2.4',
  };
  const GROUPS = BAR_GROUPS;
  /** Buttons that say what they do in words, as Word's own do on its Insert tab. */
  const WORDED: ReadonlySet<FormatId> = new Set(['cite', 'footnote', 'link', 'reference', 'comment', 'find', 'page']);

  const here = $derived(where());
  const greyOf = (id: FormatId): string | null => {
    const reason = whyGrey(id, here);
    return reason === null ? null : words.format.reasons[reason];
  };
  const pressedOf = (id: FormatId): boolean | undefined => {
    const { inline, list, quotation } = activeEditor.facts;
    if (id === 'bullets') return list === 'itemize';
    if (id === 'numbers') return list === 'enumerate';
    if (id === 'quotation') return quotation;
    if (id.startsWith('picture:') && id !== 'picture:file' && id !== 'picture:replace')
      return activeEditor.facts.picture?.size === id.slice('picture:'.length);
    return id in INLINE ? inline[id as Inline] : undefined;
  };
  const tooltip = (id: FormatId, grey: string | null): string =>
    grey === null
      ? words.format.tooltip(nameOf(id), FORMAT_KEYS[id])
      : words.format.greyTooltip(nameOf(id), grey);
  const entry = (id: FormatId): Entry => ({
    label: nameOf(id),
    run: () => format(id),
    grey: greyOf(id),
    ...(FORMAT_KEYS[id] ? { key: FORMAT_KEYS[id] } : {}),
    ...(pressedOf(id) === undefined ? {} : { checked: pressedOf(id)! }),
  });

  function hide(): void {
    toggleToolbar();
    activeEditor.view?.focus(); // the button that had the focus is gone
  }

  /** What a button is in More. */
  const folded = (id: Slot): Entry | Submenu =>
    id === 'style'
      ? { label: words.format.style, entries: styles.flat() }
      : id === 'formula'
        ? { label: words.format.formula, entries: formulas }
        : id === 'picture'
          ? { label: words.format.picture, entries: pictures.flat() }
          : id === 'table'
            ? { label: words.format.table, entries: [...tableChanges.flat(), entry('table:size')] }
            : entry(id);

  const formulas = $derived<Entry[]>(FORMULA_KINDS.map((kind) => entry(`formula:${kind}`)));
  const formulaGrey = $derived(greyOf('formula:line'));
  // The sizes and Replace only on a picture; From a file… always.
  const pictures = $derived<Entry[][]>(
    activeEditor.facts.picture
      ? [PICTURE_SIZE_CHOICES.map((size) => entry(`picture:${size}`)), [entry('picture:replace')], [entry('picture:file')]]
      : [[entry('picture:file')]],
  );
  const pictureGrey = $derived(greyOf('picture:file'));
  // Above the grid, in a table: its rows and columns. Under it: a table of any size, in a window.
  const tableChanges = $derived<Entry[][]>(
    activeEditor.facts.table
      ? [
          [entry('table:rowAbove'), entry('table:rowBelow')],
          [entry('table:columnLeft'), entry('table:columnRight')],
          [entry('table:deleteRow'), entry('table:deleteColumn')],
        ]
      : [],
  );
  const tables = $derived<Entry[][]>([[{ ...entry('table:size'), label: words.format.tableOther }]]);
  const tableGrey = $derived(greyOf('table:size'));

  // The line's heading; what the document's own menu has no line for (a \part) is named all the same.
  const heading = $derived((here.facts.heading ?? 'none') as Heading | 'none');
  const styleName = $derived(heading === 'none' ? words.format.normalText : headingName(heading, family()));
  const styleGrey = $derived(greyOf('heading:none'));
  const style = (name: Heading | 'none'): Entry => ({ ...entry(`heading:${name}`), checked: name === heading, radio: true });
  const styles = $derived<Entry[][]>(
    [
      [style('none'), ...headingChoices(family()).filter((name) => name !== 'slide').map(style)],
      headingChoices(family()).includes('slide') ? [entry('heading:slide')] : [],
      [{ ...entry('headingNumber'), checked: here.facts.unnumbered }],
    ].filter((group) => group.length > 0),
  );

  let bar: HTMLDivElement | undefined = $state();
  let fitting = $state(GROUPS.length);
  const sizes = $derived<Entry[]>(
    SIZE_CHOICES.map((size) => ({ ...entry(`size:${size}`), radio: true, checked: (here.facts.size ?? 'normal') === size })),
  );
  const aligns = $derived<Entry[]>(
    ALIGN_CHOICES.map((align) => ({ ...entry(`align:${align}`), radio: true, checked: (here.facts.align ?? 'rest') === align })),
  );
  const more = $derived<MenuGroup[]>([
    ...GROUPS.slice(fitting).map((group) => group.map(folded)),
    MORE_ITEMS[0]!.map(entry),
    MORE_ITEMS[1]!.map(entry),
    [{ label: words.format.size, entries: sizes }, { label: words.format.align, entries: aligns }, ...MORE_ITEMS[2]!.map(entry)],
    MORE_ITEMS[3]!.map(entry),
    MORE_ITEMS[4]!.map(entry),
    [{ label: words.format.hide, run: hide, grey: null }],
  ]);

  // Measured, not fixed: a system's letters are as wide as they are, and the text can be at 200%. A group
  // that does not fit is still laid out, out of sight, to be measured when there is room again.
  $effect(() => {
    if (!bar) return;
    const row = bar;
    const parts = [...row.querySelectorAll<HTMLElement>('[data-group]')];
    const rest = row.querySelector<HTMLElement>('[data-more]')!;
    const measure = (): void => {
      if (row.clientWidth === 0) return; // not drawn, beside a pane that is not the text
      const { paddingLeft, paddingRight } = getComputedStyle(row);
      const room = row.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      fitting = whatFits(parts.map((part) => part.offsetWidth), room, rest.offsetWidth);
    };
    const observer = new ResizeObserver(measure);
    for (const each of [row, rest, ...parts]) observer.observe(each);
    return () => observer.disconnect();
  });

  // One Tab stop, which the arrows move. What it was on can have gone into More.
  let last = $state<string>(GROUPS[0]![0]!);
  const stops = $derived<string[]>([...GROUPS.slice(0, fitting).flat(), 'more']);
  const current = $derived(stops.includes(last) ? last : stops[0]!);
  const focusOn = (stop: string): void => bar?.querySelector<HTMLElement>(`[data-stop="${stop}"]`)?.focus();

  $effect(() => {
    const request = app.toolbarFocusRequest;
    if (request === answered) return;
    answered = request;
    // After what closed on the way here has given the focus back.
    const frame = requestAnimationFrame(() => focusOn(current));
    return () => cancelAnimationFrame(frame);
  });

  function onkeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    if (event.key === 'Escape') {
      activeEditor.view?.focus();
    } else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      focusOn(stops[rove(stops.length, stops.indexOf(current), event.key)]!);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function press(id: FormatId): void {
    const grey = greyOf(id);
    if (grey === null) format(id);
    else app.notice = grey;
  }
</script>

<div bind:this={bar} class="format-bar" role="toolbar" tabindex="-1" aria-label={words.format.toolbar} {onkeydown}>
  {#each GROUPS as group, index (index)}
    <div class="group" class:folded={index >= fitting} data-group>
      {#each group as id (id)}
        {#if id === 'style'}
          <FormatMenu
            label={words.format.styleIs(styleName)}
            groups={styles}
            stop="style"
            tabindex={current === 'style' ? 0 : -1}
            title={styleGrey === null ? words.format.styleIs(styleName) : words.format.greyTooltip(words.format.style, styleGrey)}
            grey={styleGrey}
            onfocus={() => (last = 'style')}
          >
            {#snippet button()}<span class="style">{styleName}</span>{/snippet}
          </FormatMenu>
        {:else if id === 'picture'}
          <FormatMenu
            label={words.format.picture}
            groups={pictures}
            stop="picture"
            tabindex={current === 'picture' ? 0 : -1}
            title={pictureGrey === null ? undefined : words.format.greyTooltip(words.format.picture, pictureGrey)}
            grey={pictureGrey}
            onfocus={() => (last = 'picture')}
          >
            {#snippet button()}{words.format.picture}{/snippet}
          </FormatMenu>
        {:else if id === 'table'}
          <TableMenu
            groups={tables}
            lead={tableChanges}
            tabindex={current === 'table' ? 0 : -1}
            title={tableGrey === null ? undefined : words.format.greyTooltip(words.format.table, tableGrey)}
            grey={tableGrey}
            onfocus={() => (last = 'table')}
          />
        {:else if id === 'formula'}
          <FormatMenu
            label={words.format.formula}
            groups={[formulas]}
            stop="formula"
            tabindex={current === 'formula' ? 0 : -1}
            title={formulaGrey === null ? undefined : words.format.greyTooltip(words.format.formula, formulaGrey)}
            grey={formulaGrey}
            onfocus={() => (last = 'formula')}
          >
            {#snippet button()}{words.format.formula}{/snippet}
          </FormatMenu>
        {:else}
          {@const grey = greyOf(id)}
          <button
            data-stop={id}
            tabindex={current === id ? 0 : -1}
            aria-label={nameOf(id)}
            aria-pressed={pressedOf(id)}
            aria-disabled={grey !== null}
            title={WORDED.has(id) && grey === null ? undefined : tooltip(id, grey)}
            onfocus={() => (last = id)}
            onmousedown={(event) => event.preventDefault()}
            onclick={() => press(id)}
          >
            {#if WORDED.has(id)}
              <span class="worded">{nameOf(id)}</span>
            {:else}
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d={ICONS[id]} class:heavy={id === 'bold'} /></svg>
            {/if}
          </button>
        {/if}
      {/each}
    </div>
  {/each}
  <div class="more" data-more>
    <FormatMenu
      label={words.format.more}
      groups={more}
      stop="more"
      tabindex={current === 'more' ? 0 : -1}
      onfocus={() => (last = 'more')}
    >
      {#snippet button()}{words.format.more}{/snippet}
    </FormatMenu>
  </div>
</div>

<style>
  .format-bar {
    position: relative;
    display: flex;
    align-items: center;
    padding: 4px 8px;
    overflow: hidden;
    background: var(--bg-panel);
    border-bottom: 1px solid var(--border);
  }
  .group,
  .more {
    flex: none;
    display: flex;
    gap: 2px;
    width: max-content;
    padding: 0 8px;
    border-right: 1px solid var(--border);
  }
  .more {
    border-right: none;
  }
  .folded {
    position: absolute;
    visibility: hidden;
  }
  .style {
    width: 11.5em;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: left;
  }
  .group > button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 36px;
    min-height: 32px;
    padding: 0 6px;
    border-color: transparent;
  }
  /* Not `:focus-visible`: the mouse never gives these the focus, and a key that brings it here after a
     click elsewhere must be seen to. */
  .group > button:focus {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .group > [aria-pressed='true'] {
    background: var(--bg-selected);
    border-color: var(--accent);
    box-shadow: inset 0 -2px 0 var(--accent);
  }
  .group > [aria-disabled='true'] {
    color: var(--fg-muted);
    cursor: default;
  }
  .worded {
    padding: 0 4px;
  }
  [aria-disabled='true'] .worded {
    text-decoration: underline dotted;
  }
  svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .heavy {
    stroke-width: 2.1;
  }
  [aria-disabled='true'] svg {
    stroke-dasharray: 1.6 1.6;
  }
</style>
