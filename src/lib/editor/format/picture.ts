// A picture in the text (S19.3): the figure that holds it, where it goes, and its label.
//
// Pure, as `insert.ts` is: a text and a selection go in, and edits or the reason there are none come out.
// The picture's file is already in the document's folder (Rust put it there); this writes only the text.

import { apart } from './block';
import type { Family } from './heading';
import { applied, type Declined, type Edit } from './inline';
import { whyNoBlockHere } from './insert';
import { enclosing, tree, type Reason } from './reader';

const declined = (reason: Reason): Declined => ({ declined: reason });

/** A picture enters at 80% of the text's width (the design's call 1). */
export const WIDTH = '0.8\\linewidth';

/** Environments a figure or a table cannot stand in: floats do not nest. */
const FLOATS: ReadonlySet<string> = new Set(['figure', 'figure*', 'table', 'table*', 'wrapfigure', 'wraptable']);

/** Boxes, and a table's cells: a float in one does not build ("Not in outer par mode"). */
const BOXES: ReadonlySet<string> = new Set(['minipage', 'tabular', 'tabular*', 'tabularx', 'longtable', 'xltabular', 'array']);

/** What begins a line that is no longer the paragraph before it. */
const NOT_PROSE = /^[ \t]*(?:\\(?:begin|end)\{|\\item\b|\\\[|\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\b|$)/;

/**
 * The end of the paragraph `at` is in: the end of its last line, before a blank line, the end of what holds
 * it, or what begins something else (a list, a heading, a formula on its own lines). On a blank line, `at`.
 */
export function paragraphEnd(text: string, at: number): number {
  let start = text.lastIndexOf('\n', at - 1) + 1;
  let end = text.indexOf('\n', at);
  if (end < 0) end = text.length;
  if (text.slice(start, end).trim() === '') return at;
  while (end < text.length) {
    start = end + 1;
    let next = text.indexOf('\n', start);
    if (next < 0) next = text.length;
    if (NOT_PROSE.test(text.slice(start, next))) break;
    end = next;
  }
  return end;
}

/** `fig:` and the file's name, in small letters and hyphens, numbered if taken. */
export function pictureLabel(written: string, taken: ReadonlySet<string>): string {
  const file = written.slice(written.lastIndexOf('/') + 1);
  const dot = file.lastIndexOf('.');
  const stem = (dot > 0 ? file.slice(0, dot) : dot === 0 ? '' : file)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = `fig:${stem || 'picture'}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** Why no figure, or table, can go where the selection is. */
export function whyNoFigureHere(text: string, from: number, to: number): Reason | null {
  const nodes = tree(text);
  const around = enclosing(nodes, from, to);
  if (around.some((n) => n.type === 'env' && FLOATS.has(n.name!))) return 'inFloat';
  if (around.some((n) => n.type === 'env' && BOXES.has(`${n.name}${n.star ? '*' : ''}`))) return 'inBox';
  return whyNoBlockHere(text, nodes, from, to);
}

/**
 * `at`, or, if it is in something the selection is not in (the cursor stood where a figure or a list
 * begins, and its paragraph ran on into it), the end of the outermost such thing.
 */
function outside(text: string, from: number, to: number, at: number): number {
  const nodes = tree(text);
  const around = new Set(enclosing(nodes, from, to));
  const entered = enclosing(nodes, at, at).filter((n) => !around.has(n));
  return entered.reduce((end, n) => Math.max(end, n.to), at);
}

/**
 * A figure with the picture `written`, after the paragraph the selection ends in. The cursor lands in its
 * caption. A letter and a CV have no figures: the picture goes in `center`, with no caption or label, and
 * the cursor after it.
 */
export function insertFigure(text: string, from: number, to: number, written: string, label: string, family: Family): Edit | Declined {
  const refused = whyNoFigureHere(text, from, to);
  if (refused) return declined(refused);
  const include = `\\includegraphics[width=${WIDTH}]{${written}}`;
  const block = floats(family)
    ? `\\begin{figure}[htbp]\n  \\centering\n  ${include}\n  \\caption{}\n  \\label{${label}}\n\\end{figure}`
    : `\\begin{center}\n  ${include}\n\\end{center}`;
  return afterParagraph(text, from, to, block, floats(family) ? '\\caption{' : null);
}

/** Whether a picture of this kind of document is a figure; a letter's and a CV's are only centred. */
export function floats(family: Family): boolean {
  return family !== 'letter' && family !== 'moderncv';
}

/**
 * `block` put after the paragraph the selection ends in, apart from what is around it. The cursor lands after
 * the first `caretAfter` in it, or, with none, at what follows the block.
 */
export function afterParagraph(text: string, from: number, to: number, block: string, caretAfter: string | null): Edit {
  const at = outside(text, from, to, paragraphEnd(text, to));
  const { lead, trail } = apart(text, at, at);
  const insert = `${lead.insert}${block}${trail.insert}`;
  const changes = [{ from: lead.from, to: trail.to, insert }];
  let caret: number;
  if (caretAfter !== null) {
    caret = lead.from + lead.insert.length + block.indexOf(caretAfter) + caretAfter.length;
  } else {
    const after = applied(text, changes);
    caret = lead.from + insert.length;
    while (/[ \t\n]/.test(after[caret] ?? '')) caret++;
  }
  return { changes, anchor: caret, head: caret };
}

// ---------------------------------------------------------------------------
// A picture's size, and replacing it (S19.6)
// ---------------------------------------------------------------------------

export type PictureSize = 'small' | 'medium' | 'full';

/** The three sizes, as parts of the text's width (the design's call 4). */
export const PICTURE_SIZES: Record<PictureSize, string> = { small: '0.5', medium: '0.8', full: '1' };

/** The three, smallest first, as the menu lists them. */
export const PICTURE_SIZE_CHOICES: readonly PictureSize[] = ['small', 'medium', 'full'];

const INCLUDE = /\\includegraphics\*?(?:\[([^\]]*)\])?\{([^}]*)\}/g;

/** The options that set a picture's size; the one written replaces them all. */
const SIZING = /^\s*(?:width|height|totalheight|scale)\s*=/;

interface Include {
  from: number;
  to: number;
  /** Where the options go: inside `[…]`, or where `[…]` would be, and whether it is there. */
  options: { from: number; to: number; present: boolean };
  name: { from: number; to: number };
}

function includesIn(text: string, from: number, to: number): Include[] {
  const found: Include[] = [];
  for (const match of text.slice(from, to).matchAll(INCLUDE)) {
    const start = from + match.index;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    if (commentStart(text.slice(lineStart, start)) < start - lineStart) continue; // put out of use with %
    const end = start + match[0].length;
    const bracket = match[0].indexOf('[');
    const brace = match[0].lastIndexOf('{');
    const options =
      match[1] === undefined
        ? { from: start + brace, to: start + brace, present: false }
        : { from: start + bracket + 1, to: start + bracket + 1 + match[1].length, present: true };
    found.push({ from: start, to: end, options, name: { from: start + brace + 1, to: end - 1 } });
  }
  return found;
}

function sizeOf(options: string): PictureSize | null {
  const width = options.match(/(?:^|,)\s*width\s*=\s*([0-9.]*)\s*\\(?:linewidth|textwidth)\s*(?:,|$)/);
  if (!width) return null;
  const amount = Number(width[1] || '1');
  return (Object.keys(PICTURE_SIZES) as PictureSize[]).find((size) => Number(PICTURE_SIZES[size]) === amount) ?? null;
}

/** Where a comment starts in `line`: its first `%` with no backslash of its own; its length with none. */
function commentStart(line: string): number {
  for (let i = line.indexOf('%'); i >= 0; i = line.indexOf('%', i + 1)) {
    let slashes = 0;
    for (let k = i - 1; k >= 0 && line[k] === '\\'; k--) slashes++;
    if (slashes % 2 === 0) return i;
  }
  return line.length;
}

/** The `\includegraphics` on the cursor's line, or else the first of the figure the cursor is in. */
function includeAt(text: string, from: number, to: number): Include | null {
  const start = text.lastIndexOf('\n', to - 1) + 1;
  let end = text.indexOf('\n', to);
  if (end < 0) end = text.length;
  const [onLine] = includesIn(text, start, end);
  if (onLine) return onLine;
  const figure = enclosing(tree(text), from, to).find((n) => n.type === 'env' && FLOATS.has(n.name!));
  return figure ? (includesIn(text, figure.from, figure.to)[0] ?? null) : null;
}

/** The picture the cursor is at, and the size it is of the three, if any. */
export function pictureAt(text: string, from: number, to: number): { from: number; to: number; size: PictureSize | null } | null {
  const include = includeAt(text, from, to);
  if (!include) return null;
  return { from: include.from, to: include.to, size: sizeOf(text.slice(include.options.from, include.options.to)) };
}

/** One change, the selection kept where it was. */
function changed(from: number, to: number, change: { from: number; to: number; insert: string }): Edit {
  const shift = change.insert.length - (change.to - change.from);
  const map = (at: number): number => (at >= change.to ? at + shift : at);
  return { changes: [change], anchor: map(from), head: map(to) };
}

/** The picture at the cursor made one of the three sizes: its `width`, in place of whatever sized it. */
export function setPictureSize(text: string, from: number, to: number, size: PictureSize): Edit | Declined {
  const include = includeAt(text, from, to);
  if (!include) return declined('noPicture');
  const width = `width=${PICTURE_SIZES[size]}\\linewidth`;
  const { options } = include;
  if (!options.present) return changed(from, to, { from: options.from, to: options.to, insert: `[${width}]` });
  const parts = text.slice(options.from, options.to).split(',');
  let written = false;
  const kept: string[] = [];
  for (const part of parts) {
    if (part.trim() === '') continue; // `[]`, or `[a,,b]`: nothing to keep
    if (!SIZING.test(part)) kept.push(part);
    else if (!written) {
      kept.push(`${part.match(/^\s*/)![0]}${width}`);
      written = true;
    }
  }
  if (!written) kept.unshift(width);
  return changed(from, to, { from: options.from, to: options.to, insert: kept.join(',') });
}

/** The picture at the cursor shows another file: only its name changes. */
export function replacePicture(text: string, from: number, to: number, written: string): Edit | Declined {
  const include = includeAt(text, from, to);
  if (!include) return declined('noPicture');
  return changed(from, to, { from: include.name.from, to: include.name.to, insert: written });
}
