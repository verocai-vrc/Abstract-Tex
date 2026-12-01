// The toolbar's decisions (S18.5), as plain functions so that `format-bar.test.ts` exercises them with
// literals: how many groups fit, why a button is grey, and where the arrows go.

import { headingChoices, type Family, type Heading } from './editor/format/heading';
import { INLINE, type Facts, type Inline, type Reason } from './editor/format/reader';
import type { FormatId } from './format-controller.svelte';
import { isCitingSource } from './paths';

/** How many groups fit, from the left: the rest fold into *More*, which is always there. */
export function whatFits(widths: readonly number[], room: number, more: number): number {
  let used = more;
  let count = 0;
  for (const width of widths) {
    used += width;
    if (used > room) break;
    count++;
  }
  return count;
}

/** What a button needs to know about where someone is. */
export interface Where {
  /** The file in front, or `null` with no document open. */
  path: string | null;
  facts: Facts;
  /** Its text can be written in: no conflict stands in front of it. */
  hasView: boolean;
  /** Which headings the document has. */
  family: Family;
  /** The file is one of the document's settings: what is written in it is not on the page. */
  inSettings: boolean;
}

const isInline = (id: FormatId): id is FormatId & Inline => id in INLINE;

/** What stands on the page by itself, and so not in the settings or after the end. */
const isBlock = (id: FormatId): boolean =>
  ['headingNumber', 'bullets', 'numbers', 'quotation', 'pageBreak', 'contents'].includes(id) ||
  id.startsWith('heading:') ||
  id.startsWith('align:') ||
  id.startsWith('picture:') ||
  id.startsWith('table:');

/** What puts something among the words, and cannot go in a formula. */
const isAmongWords = (id: FormatId): boolean =>
  ['footnote', 'link', 'cite', 'reference'].includes(id) ||
  id.startsWith('size:') ||
  id.startsWith('formula:') ||
  id.startsWith('picture:') ||
  id.startsWith('table:');

/** Why a button does nothing here, or `null` when it does something. */
export function whyGrey(id: FormatId, { path, facts, hasView, family, inSettings }: Where): Reason | null {
  if (path === null) return 'noDocument';
  if (!hasView) return 'conflict';
  if (id === 'undo' || id === 'redo' || id === 'find') return null;
  if (!isCitingSource(path)) return 'onlyTex';
  if (id === 'comment') return null; // any words can be commented on, in a formula or a comment of LaTeX too
  if (id === 'page') return null; // the whole document's, wherever the cursor is
  if (facts.place === 'comment' || facts.place === 'verbatim') return facts.place;
  if (isBlock(id) && inSettings) return 'settings';
  if (isBlock(id) && (facts.place === 'settings' || facts.place === 'after')) return facts.place;
  if (id === 'headingNumber' || id.startsWith('heading:')) {
    const choices = headingChoices(family);
    if (choices.length === 0) return 'noHeadings';
    const heading = id.slice('heading:'.length) as Heading | 'none';
    if (id !== 'headingNumber' && heading !== 'none' && !choices.includes(heading)) return 'noSuchHeading';
  }
  if (id === 'contents' && (family === 'letter' || family === 'moderncv')) return 'noContents';
  if (id === 'pageBreak' && family === 'beamer') return 'inSlides';
  if (id === 'footnote' && family === 'moderncv') return 'noFootnotes'; // moderncv has no \footnote: found by building
  if (isPictureChange(id) && facts.picture === null) return 'noPicture';
  if (id.startsWith('table:') && id !== 'table:size' && (facts.table === null || (facts.table && facts.table.row < 0))) return 'noTable'; // outside a table, or on a rule
  if (facts.place === 'formula' && isInline(id) && !INLINE[id].inFormula) return 'formula';
  if (facts.place === 'formula' && isAmongWords(id)) return 'formula';
  return null;
}

/** A size, or Replace: what needs a picture at the cursor. */
const isPictureChange = (id: FormatId): boolean => id.startsWith('picture:') && id !== 'picture:file';

/** Where a key goes in a row or a menu of `count`, round both ends. */
export function rove(count: number, at: number, key: string): number {
  if (count === 0) return 0;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (at + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (at + count - 1) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return at;
  }
}

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The line that begins with what was typed: for one letter the next one, for more the one it still fits. */
export function typeahead(labels: readonly string[], at: number, typed: string): number {
  const wanted = plain(typed);
  const first = wanted.length === 1 ? 1 : 0;
  for (let step = first; step < labels.length + first; step++) {
    const index = (at + step) % labels.length;
    if (plain(labels[index]!).startsWith(wanted)) return index;
  }
  return at;
}

/** One line of a menu. `grey` is why it does nothing here, in words. */
export interface Entry {
  label: string;
  run: () => void;
  grey: string | null;
  key?: string;
  checked?: boolean;
  /** One of several, of which one is checked. */
  radio?: true;
}

/** A menu inside a menu, opened in its place. */
export interface Submenu {
  label: string;
  entries: Entry[];
}

/** What a menu shows, in groups with a line between them. */
export type MenuGroup = (Entry | Submenu)[];
