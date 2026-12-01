<script lang="ts">
  // The bar under the PDF's pages (S20.3): the page in view and how many there are, then −, the zoom
  // with its list, and +. It decides nothing itself: what it shows comes from the viewer through `view`,
  // and what the reader does goes back through the three callbacks.
  import FormatMenu from './FormatMenu.svelte';
  import type { MenuGroup } from '../lib/format-bar';
  import { handledByInputMethod } from '../lib/keys';
  import type { PdfView } from '../lib/pdf/viewer';
  import { formatCount } from '../lib/word-count';
  import { pageFromInput, percentOf, ZOOM_LIST, type ZoomChoice } from '../lib/pdf/zoom';
  import { words } from '../lib/words';

  interface Props {
    view: PdfView;
    onPage: (page: number) => void;
    onZoom: (choice: ZoomChoice) => void;
    onStep: (direction: 1 | -1) => void;
  }
  let { view, onPage, onZoom, onStep }: Props = $props();

  let typed = $state('');
  let editing = $state(false);
  /** A click's mouseup would put the cursor where it landed and undo the select-on-focus; the first one
   * after the focus is ignored, so typing replaces the number. */
  let justFocused = false;
  // The box follows the scroll, except while someone is typing in it.
  $effect(() => {
    if (!editing) typed = String(view.page);
  });

  function putBack(box: HTMLInputElement): void {
    typed = String(view.page);
    box.value = typed;
  }

  function onPageKeydown(event: KeyboardEvent): void {
    if (handledByInputMethod(event)) return;
    const box = event.currentTarget as HTMLInputElement;
    if (event.key === 'Enter') {
      event.preventDefault();
      const page = pageFromInput(box.value, view.pages);
      // Done typing: the box follows the scroll again, though it keeps the focus.
      editing = false;
      if (page === null) putBack(box);
      else onPage(page);
      box.select();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      editing = false;
      putBack(box);
    }
  }

  const zoomGroups = $derived.by((): MenuGroup[] => {
    const isPercent = (percent: number) => view.zoom.kind === 'percent' && view.zoom.percent === percent;
    return [
      [
        { label: words.pdfBar.fitWidth, radio: true, checked: view.zoom.kind === 'fit-width', grey: null, run: () => onZoom({ kind: 'fit-width' }) },
        { label: words.pdfBar.wholePage, radio: true, checked: view.zoom.kind === 'whole-page', grey: null, run: () => onZoom({ kind: 'whole-page' }) },
      ],
      ZOOM_LIST.map((percent) => ({
        label: words.pdfBar.percent(percent),
        radio: true as const,
        checked: isPercent(percent),
        grey: null,
        run: () => onZoom({ kind: 'percent', percent }),
      })),
    ];
  });
</script>

<!-- A group, not a toolbar: the toolbar pattern promises one Tab stop and arrow keys, and each control here is
     its own Tab stop (S20.10). -->
<div class="pdf-bar" role="group" aria-label={words.pdfBar.group}>
  <label class="page">
    <span class="page-word">{words.pdfBar.page}</span>
    <!-- No aria-live: a page change is not read out on every scroll (design §7). -->
    <input
      type="text"
      inputmode="numeric"
      size="3"
      aria-label={words.pdfBar.pageLabel}
      bind:value={typed}
      oninput={() => (editing = true)}
      onfocus={(event) => {
        justFocused = true;
        event.currentTarget.select();
      }}
      onmouseup={(event) => {
        if (justFocused) event.preventDefault();
        justFocused = false;
      }}
      onblur={(event) => {
        editing = false;
        justFocused = false;
        putBack(event.currentTarget);
      }}
      onkeydown={onPageKeydown}
    />
    <span class="of">{view.pages > 0 ? words.pdfBar.of(formatCount(view.pages)) : ''}</span>
  </label>
  <span class="spacer"></span>
  <button class="ghost icon" aria-label={words.pdfBar.zoomOut} title={words.pdfBar.zoomOutTitle} onclick={() => onStep(-1)}>
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg>
  </button>
  <span class="zoom">
    <FormatMenu label={words.pdfBar.zoom} groups={zoomGroups} tabindex={0} stop="pdf-zoom" above>
      {#snippet button()}<span class="percent">{words.pdfBar.percent(percentOf(view.scale))}</span>{/snippet}
    </FormatMenu>
  </span>
  <button class="ghost icon" aria-label={words.pdfBar.zoomIn} title={words.pdfBar.zoomInTitle} onclick={() => onStep(1)}>
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M8 3v10" /></svg>
  </button>
</div>

<style>
  .pdf-bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 40px;
    padding: 2px 8px;
    border-top: 1px solid var(--border);
    background: var(--bg-panel);
    font-size: 13px;
    white-space: nowrap;
  }
  .page {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .page input {
    width: 3.5em;
    min-height: 32px;
    padding: 0 6px;
    font: inherit;
    text-align: center;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
  }
  .page input:focus {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .of {
    color: var(--fg-muted);
  }
  .spacer {
    flex: 1;
  }
  .icon {
    display: inline-grid;
    place-items: center;
    min-width: 32px;
    min-height: 32px;
    padding: 0;
  }
  .icon:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
  }
  .percent {
    display: inline-block;
    min-width: 3.2em;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  /* A narrow pane loses the word "Page" first, then the list's arrow; the buttons stay. */
  @container pdf-column (max-width: 340px) {
    .page-word {
      display: none;
    }
  }
  @container pdf-column (max-width: 280px) {
    .zoom :global(.arrow) {
      display: none;
    }
  }
</style>
