// What the Page window starts with, and what it would change (S18.17). Pure: the window holds the choices,
// and the controller writes them.

import type { Letters, Margins, Page, Paper, Reading, Spacing } from './ipc';

/** Each margin as its field has it: `null` while empty. */
export type MarginFields = { [Side in keyof Margins]: number | null };

/** What the window shows chosen. `undefined`: none is taken, as for what is the document's own. */
export interface PageChoices {
  letters: Letters | null | undefined;
  size: number | undefined;
  spacing: Spacing | undefined;
  paper: Paper | undefined;
  margins: MarginFields;
}

/** What is to be written: only what was changed. */
export interface PageChange {
  letters?: Letters | null;
  size?: number;
  spacing?: Spacing;
  paper?: Paper;
  margins?: Margins;
}

const SIDES = ['left', 'right', 'top', 'bottom'] as const;

/** A reading's value, or none for what is the document's own or not offered. */
function valueOf<T>(reading: Reading<T>): T | undefined {
  return reading.how === 'set' || reading.how === 'default' ? reading.value : undefined;
}

export function startingChoices(page: Page): PageChoices {
  const margins = valueOf(page.margins) ?? null;
  return {
    letters: valueOf(page.letters),
    size: valueOf(page.size),
    spacing: valueOf(page.spacing),
    paper: valueOf(page.paper),
    margins: { left: margins?.left ?? null, right: margins?.right ?? null, top: margins?.top ?? null, bottom: margins?.bottom ?? null },
  };
}

/** All four, if each is a length; else `null`. */
function marginsOf(fields: MarginFields): Margins | null {
  const all = SIDES.map((side) => fields[side]);
  if (all.some((cm) => cm === null || !Number.isFinite(cm) || cm < 0)) return null;
  return fields as Margins;
}

/** What differs from what the document has, or `null` when nothing does (then *Use these* is grey). */
export function pageChange(page: Page, now: PageChoices): PageChange | null {
  const start = startingChoices(page);
  const change: PageChange = {};
  if (now.letters !== undefined && now.letters !== start.letters) change.letters = now.letters;
  if (now.size !== undefined && now.size !== start.size) change.size = now.size;
  if (now.spacing !== undefined && now.spacing !== start.spacing) change.spacing = now.spacing;
  if (now.paper !== undefined && now.paper !== start.paper) change.paper = now.paper;
  const margins = marginsOf(now.margins);
  if (margins && SIDES.some((side) => margins[side] !== start.margins[side])) change.margins = { ...margins };
  return Object.keys(change).length > 0 ? change : null;
}
