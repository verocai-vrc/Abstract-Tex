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

/** Why no figure can go where the selection is. */
function whyNoFigureHere(text: string, from: number, to: number): Reason | null {
  const nodes = tree(text);
  const around = enclosing(nodes, from, to);
  if (around.some((n) => n.type === 'env' && FLOATS.has(n.name!))) return 'inFloat';
  return whyNoBlockHere(text, nodes, from, to);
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
  const floats = family !== 'letter' && family !== 'moderncv';
  const block = floats
    ? `\\begin{figure}[htbp]\n  \\centering\n  ${include}\n  \\caption{}\n  \\label{${label}}\n\\end{figure}`
    : `\\begin{center}\n  ${include}\n\\end{center}`;
  const at = paragraphEnd(text, to);
  const { lead, trail } = apart(text, at, at);
  const insert = `${lead.insert}${block}${trail.insert}`;
  const changes = [{ from: lead.from, to: trail.to, insert }];
  let caret: number;
  if (floats) {
    caret = lead.from + lead.insert.length + block.indexOf('\\caption{') + '\\caption{'.length;
  } else {
    const after = applied(text, changes);
    caret = lead.from + insert.length;
    while (/[ \t\n]/.test(after[caret] ?? '')) caret++;
  }
  return { changes, anchor: caret, head: caret };
}
