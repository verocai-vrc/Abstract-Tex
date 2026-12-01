// The zoom's arithmetic and the PDF pane's keys: which percentages − and + step through, what a choice in
// the list means as a pdf.js scale, what the wheel does, which keys zoom or move through the PDF, and
// whether a typed page is one the document has (S20.2). Pure, so it is tested without a DOM. It never
// touches pdf.js or an element: `viewer.ts` does that with what this file decides.

import type { KeyFacts } from '../shortcuts';

/** What the reader chose: one of the two sizes that follow the pane, or a percentage of the real size. */
export type ZoomChoice = { kind: 'fit-width' } | { kind: 'whole-page' } | { kind: 'percent'; percent: number };

/** What − and + and their keys step through, in percent of the page's real size. */
export const ZOOM_STEPS: readonly number[] = [25, 50, 75, 90, 100, 110, 125, 150, 175, 200, 300, 400];

/** The percentages the list under the percentage offers, after *Fit width* and *Whole page*. */
export const ZOOM_LIST: readonly number[] = [50, 75, 100, 125, 150, 200];

export const ZOOM_MIN_PERCENT = 25;
export const ZOOM_MAX_PERCENT = 400;

/** The share of the pane a page fills at the fit sizes: a page flush with both edges of the pane looks
 * cut off. */
export const FIT_SHARE = 0.94;

export function clampPercent(percent: number): number {
  return Math.min(ZOOM_MAX_PERCENT, Math.max(ZOOM_MIN_PERCENT, percent));
}

/** The percentage a pdf.js scale is: scale 1 is the page as printed. */
export function percentOf(scale: number): number {
  return Math.round(scale * 100);
}

/** The first step strictly past `percent` in `direction`; the end of the list stays where it is. A zoom
 * between two steps (Fit width at 87%) goes to the nearer step on that side. */
export function nextStep(percent: number, direction: 1 | -1): number {
  if (direction === 1) {
    return ZOOM_STEPS.find((step) => step > percent) ?? ZOOM_MAX_PERCENT;
  }
  const below = ZOOM_STEPS.filter((step) => step < percent);
  return below.length > 0 ? below[below.length - 1]! : ZOOM_MIN_PERCENT;
}

/** `Ctrl` + wheel: a notch (`deltaY` of 100 or more either way) is ×1.1 towards the reader (a negative
 * `deltaY`) or ×0.9 away. A trackpad pinch sends many small events, so a smaller `deltaY` is that fraction of
 * a notch, and always at least one percent, or a slow pinch would not move at all. A wheel that did not turn
 * (`deltaY` 0) changes nothing. */
export function wheelPercent(percent: number, deltaY: number): number {
  if (deltaY === 0) return percent;
  const direction = deltaY < 0 ? 1 : -1;
  const share = Math.min(1, Math.abs(deltaY) / 100);
  let next = clampPercent(Math.round(percent * (1 + direction * 0.1 * share)));
  if (next === percent && clampPercent(percent + direction) !== percent) next = percent + direction;
  return next;
}

/** The pdf.js scale for a choice. `presets` are pdf.js's own `page-width` and `page-fit` scales for the
 * pane as it is now. */
export function scaleFor(choice: ZoomChoice, presets: { pageWidth: number; pageFit: number }): number {
  switch (choice.kind) {
    case 'fit-width':
      return presets.pageWidth * FIT_SHARE;
    case 'whole-page':
      return presets.pageFit * FIT_SHARE;
    case 'percent':
      return clampPercent(choice.percent) / 100;
  }
}

export type ZoomKey = 'in' | 'out' | 'fit-width';

/**
 * `Ctrl +`, `Ctrl −` and `Ctrl 0` (`Cmd` on macOS). Shift is not looked at: on a US keyboard `+` is
 * Shift `=`, and `Ctrl =` is the same key without it; the number pad sends `+` and `-` with no Shift.
 * Alt is refused: Windows reports AltGr as Ctrl Alt, and people type signs with it.
 */
export function zoomKey(event: KeyFacts): ZoomKey | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  if (event.key === '+' || event.key === '=') return 'in';
  if (event.key === '-' || event.key === '_') return 'out';
  if (event.key === '0') return 'fit-width';
  return null;
}

export type ScrollKey = 'screen-down' | 'screen-up' | 'start' | 'end';

/** `Page Up`, `Page Down`, `Home` and `End`, with no Ctrl, Cmd or Alt. The caller does not ask while the
 * keyboard is in a box: there they edit the box. */
export function scrollKey(event: KeyFacts): ScrollKey | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  switch (event.key) {
    case 'PageDown':
      return 'screen-down';
    case 'PageUp':
      return 'screen-up';
    case 'Home':
      return 'start';
    case 'End':
      return 'end';
    default:
      return null;
  }
}

/** The page a person typed in the page box, or null when it is not a page of a `pages`-page document. */
export function pageFromInput(typed: string, pages: number): number | null {
  const trimmed = typed.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const page = Number(trimmed);
  return page >= 1 && page <= pages ? page : null;
}
