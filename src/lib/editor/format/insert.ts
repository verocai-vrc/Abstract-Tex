// What a press puts in (S18.11): a footnote, a link, a page break, the table of contents, and the size and
// alignment of a selection.
//
// Pure, as `inline.ts` is: a text and a selection go in, and edits or the reason there are none come out.

import { apart, edited, lineEnd, whyNotHere, type Mark } from './block';
import type { Family } from './heading';
import { applied, trimmed, wordAround, type Declined, type Edit } from './inline';
import { blocksIn, enclosing, HEADINGS, INLINE, placeIn, tree, type Align, type Node, type Reason, type Size } from './reader';

const declined = (reason: Reason): Declined => ({ declined: reason });

/** Where words are: not in a formula, a comment, a name, nor off the page. */
function whyNotInWords(text: string, nodes: readonly Node[], from: number, to: number): Reason | null {
  const { place } = placeIn(nodes, from, to);
  if (place !== 'text') return place;
  return whyNotHere(text, nodes, from, to);
}

/** The selection without the spaces at its ends; of a cursor, the word it is in. */
function wordsAt(text: string, from: number, to: number): { from: number; to: number } {
  if (from !== to) return trimmed(text, from, to);
  return wordAround(text, from) ?? { from, to };
}

// ---------------------------------------------------------------------------
// Footnote
// ---------------------------------------------------------------------------

/** Underlining and striking through cannot hold a footnote: it goes after them. */
const NO_NOTE: ReadonlySet<string> = new Set(
  Object.values(INLINE)
    .filter((kind) => kind.noNote)
    .flatMap((kind) => kind.reads),
);

/** What cannot hold a footnote at all. */
const HOLDS_NO_NOTE: ReadonlySet<string> = new Set([...HEADINGS, 'caption', 'title', 'author', 'frametitle']);

/** `\footnote{}` after the selection, or after the word the cursor is in, with the cursor inside. */
export function insertFootnote(text: string, from: number, to: number): Edit | Declined {
  const nodes = tree(text);
  const refused = whyNotInWords(text, nodes, from, to);
  if (refused) return declined(refused);
  let at = wordsAt(text, from, to).to;
  const around = enclosing(nodes, at, at).filter((n) => n.type === 'command');
  if (around.some((n) => HOLDS_NO_NOTE.has(n.name!))) return declined('noteInHeading');
  const outermost = around.find((n) => NO_NOTE.has(n.name!));
  if (outermost) at = outermost.to;
  const refusedAt = whyNotInWords(text, nodes, at, at); // the selection can end in a name: `\begin{fi«gure}`
  if (refusedAt) return declined(refusedAt);
  const note = '\\footnote{';
  return { changes: [{ from: at, to: at, insert: `${note}}` }], anchor: at + note.length, head: at + note.length };
}

// ---------------------------------------------------------------------------
// Link
// ---------------------------------------------------------------------------

/** An address as LaTeX takes it: with its scheme, and with what LaTeX reads as its own signs escaped. */
export function address(typed: string): string {
  const trimmedAddress = typed.trim();
  const scheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmedAddress)
    ? ''
    : /^[^/\s]+@[^/\s]+$/.test(trimmedAddress)
      ? 'mailto:'
      : 'https://';
  return (scheme + trimmedAddress)
    .replaceAll('{', '%7B')
    .replaceAll('}', '%7D')
    .replace(/[%#]/g, (sign) => `\\${sign}`);
}

const SIGNS: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

/** Words as they are printed, whatever signs they have. */
export function escaped(words: string): string {
  return words.replace(/[\\~^&%$#_{}]/g, (sign) => SIGNS[sign] ?? `\\${sign}`);
}

/** `\href` in the place of the selection; the words shown are the address when none are given. */
export function insertLink(text: string, from: number, to: number, typed: string, words: string): Edit | Declined {
  const nodes = tree(text);
  if (text !== '') {
    const refused = whyNotInWords(text, nodes, from, to);
    if (refused) return declined(refused);
  }
  // Words, not paragraphs, and nothing parted from its partner or with none.
  const selected = text.slice(from, to);
  const holdsStray = containerOf(nodes, from, to).some((n) => n.type === 'stray' && n.from >= from && n.to <= to);
  if (from !== to && (!isWhole(nodes, from, to) || /\n[ \t]*\n/.test(selected) || holdsStray)) return declined('selectWords');
  // Left as they were, the words keep what they were written with: `\emph{here}` stays emphasised.
  const shown = words === selected && selected !== '' ? selected : escaped(words.trim() === '' ? typed.trim() : words);
  const insert = `\\href{${address(typed)}}{${shown}}`;
  return { changes: [{ from, to, insert }], anchor: from + insert.length, head: from + insert.length };
}

// ---------------------------------------------------------------------------
// Page break and table of contents
// ---------------------------------------------------------------------------

/** What a line of its own may stand inside. */
const HOLDS_BLOCKS: ReadonlySet<string> = new Set(['document', 'letter', 'frame', 'center', 'flushleft', 'flushright', 'quote', 'quotation', 'minipage']);

export function whyNoBlockHere(text: string, nodes: readonly Node[], from: number, to: number): Reason | null {
  const refused = whyNotInWords(text, nodes, from, to);
  if (refused) return refused;
  const around = enclosing(nodes, from, to);
  return around.some((n) => n.type === 'command' || (n.type === 'env' && !HOLDS_BLOCKS.has(n.name!))) ? 'notHere' : null;
}

/** `block` on lines of its own after the line the cursor is in, with the cursor after it. */
function blockAfter(text: string, at: number, block: string): Edit {
  const end = lineEnd(text, at);
  const { lead, trail } = apart(text, end, end);
  const insert = `${lead.insert}${block}${trail.insert}`;
  const changes = [{ from: lead.from, to: trail.to, insert }];
  const after = applied(text, changes);
  let caret = lead.from + insert.length;
  while (/[ \t\n]/.test(after[caret] ?? '')) caret++;
  return { changes, anchor: caret, head: caret };
}

export function insertPageBreak(text: string, from: number, to: number): Edit | Declined {
  const nodes = tree(text);
  const refused = whyNoBlockHere(text, nodes, from, to);
  return refused ? declined(refused) : blockAfter(text, to, '\\newpage');
}

const SLIDE_OF_CONTENTS = '\\begin{frame}{Contents}\n  \\tableofcontents\n\\end{frame}';

/** The table of contents after the paragraph, or in slides a slide of its own after the one before. */
export function insertContents(text: string, from: number, to: number, family: Family): Edit | Declined {
  if (family === 'letter' || family === 'moderncv') return declined('noContents');
  const nodes = tree(text);
  const has = (list: readonly Node[]): boolean =>
    list.some((n) => (n.type === 'command' && n.name === 'tableofcontents') || n.parts.some((part) => has(part.nodes)));
  if (has(nodes)) return declined('hasContents');
  if (family !== 'beamer') {
    const refused = whyNoBlockHere(text, nodes, from, to);
    return refused ? declined(refused) : blockAfter(text, to, '\\tableofcontents');
  }
  const refused = whyNotInWords(text, nodes, from, to);
  if (refused) return declined(refused);
  if (enclosing(nodes, from, to).some((n) => n.type === 'env' && n.name === 'frame')) return declined('insideSlide');
  const { lead, trail } = apart(text, to, to);
  const insert = `${lead.insert}${SLIDE_OF_CONTENTS}${trail.insert}`;
  const caret = lead.from + insert.length;
  return { changes: [{ from: lead.from, to: trail.to, insert }], anchor: caret, head: caret };
}

// ---------------------------------------------------------------------------
// Formula
// ---------------------------------------------------------------------------

const DISPLAYS: Readonly<Record<'own' | 'numbered', [string, string]>> = {
  own: ['\\[', '\\]'],
  numbered: ['\\begin{equation}', '\\end{equation}'],
};

/**
 * A formula: in the line, round the selection or empty with the cursor in it; or on lines of its own after
 * the line the cursor is in, in the paragraph, numbered or not.
 */
export function insertFormula(text: string, from: number, to: number, kind: 'line' | 'own' | 'numbered'): Edit | Declined {
  const nodes = tree(text);
  const refused = whyNotInWords(text, nodes, from, to);
  if (refused) return declined(refused);
  if (kind === 'line') {
    if (from !== to && (!isWhole(nodes, from, to) || /\n[ \t]*\n/.test(text.slice(from, to)))) return declined('selectWords');
    return edited(
      [
        { from, to: from, insert: '$', opens: true },
        { from: to, to, insert: '$' },
      ],
      from,
      to,
    );
  }
  // It goes after the line the selection ends in: that is where it must be able to stand, as a line of its own.
  const end = lineEnd(text, to);
  const there = whyNoBlockHere(text, nodes, end, end);
  if (there) return declined(there);
  const [open, close] = DISPLAYS[kind];
  // On one line: an empty formula with a line of nothing between would end the paragraph inside it.
  const before = `\n${open} `;
  return { changes: [{ from: end, to: end, insert: `${before} ${close}` }], anchor: end + before.length, head: end + before.length };
}

// ---------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------

const SIZE_COMMANDS: ReadonlySet<string> = new Set(['small', 'large', 'Large', 'LARGE']);

/** The innermost `{\large …}` round a range, and its size command. */
function sizedAround(nodes: readonly Node[], from: number, to: number): { group: Node; command: Node } | null {
  for (const n of enclosing(nodes, from, to).reverse()) {
    if (n.type !== 'group') continue;
    const command = n.parts[0]!.nodes.find((inner) => inner.type !== 'space' && inner.type !== 'comment');
    if (command?.type === 'command' && SIZE_COMMANDS.has(command.name!)) return { group: n, command };
  }
  return null;
}

/** What the innermost brace or environment round a range holds, beside it. */
function containerOf(nodes: readonly Node[], from: number, to: number): readonly Node[] {
  const around = enclosing(nodes, from, to);
  return around.length === 0 ? nodes : around.at(-1)!.parts.find((part) => part.from <= from && part.to >= to)!.nodes;
}

/** Whether a range parts no brace and no environment from its partner. */
function isWhole(nodes: readonly Node[], from: number, to: number): boolean {
  const container = containerOf(nodes, from, to);
  const cuts = (n: Node, at: number): boolean => n.from < at && n.to > at;
  // A brace never closed runs to the end, and so is cut by anything that begins before it does.
  const neverClosed = (n: Node): boolean => n.open && n.from >= from && n.from < to;
  return !container.some((n) => cuts(n, from) || cuts(n, to) || neverClosed(n));
}

/** Puts a selection in `{\large …}`, changes its size, or with `null` takes it back to the rest's. */
export function setSize(text: string, from: number, to: number, size: Size | null): Edit | Declined {
  const nodes = tree(text);
  const refused = whyNotInWords(text, nodes, from, to);
  if (refused) return declined(refused);
  const sized = sizedAround(nodes, from, to);
  if (sized) {
    const { group, command } = sized;
    if (size !== null) return edited([{ from: command.from + 1, to: command.to, insert: size }], from, to);
    const inside = group.parts[0]!;
    const opening = text.slice(command.to).match(/^[ \t]?/)![0].length;
    const par = /\\par[ \t]*$/.exec(text.slice(inside.from, inside.to));
    const marks: Mark[] = [
      { from: group.from, to: command.to + opening, insert: '' },
      { from: par ? inside.to - par[0].length : inside.to, to: group.to, insert: '' },
    ];
    return { ...edited(marks, from, to), off: true };
  }
  if (size === null) return edited([], from, to);
  const words = wordsAt(text, from, to);
  // Neither end may be where what is put there is commented out.
  const atEnd = whyNotInWords(text, nodes, words.from, words.from) ?? whyNotInWords(text, nodes, words.to, words.to);
  if (atEnd) return declined(atEnd);
  if (!isWhole(nodes, words.from, words.to)) return declined('selectWords');
  const paragraphs = /\n[ \t]*\n/.test(text.slice(words.from, words.to));
  const marks: Mark[] = [
    { from: words.from, to: words.from, insert: `{\\${size} `, opens: true },
    { from: words.to, to: words.to, insert: paragraphs ? '\\par}' : '}' },
  ];
  const edit = edited(marks, from === to ? from : words.from, from === to ? to : words.to);
  // What comes before can read the group as its own (`\maketitle{…}`): then it could not be taken back.
  const after = tree(applied(text, edit.changes));
  return sizedAround(after, edit.anchor, edit.head) ? edit : declined('selectWords');
}

// ---------------------------------------------------------------------------
// Alignment
// ---------------------------------------------------------------------------

const ALIGN_ENVIRONMENTS: Readonly<Record<Align, string>> = { left: 'flushleft', centre: 'center', right: 'flushright' };
const ALIGNED_NAMES: ReadonlySet<string> = new Set(Object.values(ALIGN_ENVIRONMENTS));

/** Puts whole paragraphs in `center` and its kin, changes which, or with `null` takes them out. */
export function setAlign(text: string, from: number, to: number, align: Align | null): Edit | Declined {
  const nodes = tree(text);
  const refused = whyNoBlockHere(text, nodes, from, to);
  if (refused) return declined(refused);
  const host = enclosing(nodes, from, to)
    .reverse()
    .find((n) => n.type === 'env' && ALIGNED_NAMES.has(n.name!));
  if (host) {
    if (host.open) return declined('selectWords');
    const inside = host.parts[0]!;
    if (align !== null) {
      const name = ALIGN_ENVIRONMENTS[align];
      return edited(
        [
          { from: host.from, to: host.from + `\\begin{${host.name}}`.length, insert: `\\begin{${name}}` },
          { from: inside.to, to: host.to, insert: `\\end{${name}}` },
        ],
        from,
        to,
      );
    }
    const lead = text[inside.from] === '\n' ? 1 : 0;
    const trail = text[inside.to - 1] === '\n' ? 1 : 0;
    const marks: Mark[] = [
      { from: host.from, to: inside.from + lead, insert: '' },
      { from: inside.to - trail, to: host.to, insert: '' },
    ];
    return { ...edited(marks, from, to), off: true };
  }
  if (align === null) return edited([], from, to);
  const blocks = blocksIn(text, from, to);
  if (blocks.length === 0) return declined('paragraph');
  // Every paragraph where a line of its own may stand, and no brace or environment cut by the whole.
  for (const block of blocks) {
    const refusedHere = whyNoBlockHere(text, nodes, block.from, block.to);
    if (refusedHere) return declined(refusedHere);
  }
  const first = blocks[0]!.from;
  const last = blocks.at(-1)!.to;
  if (!isWhole(nodes, first, last)) return declined('notHere');
  const name = ALIGN_ENVIRONMENTS[align];
  const marks: Mark[] = [
    { from: first, to: first, insert: `\\begin{${name}}\n`, opens: true },
    { from: last, to: last, insert: `\n\\end{${name}}` },
  ];
  // The selection stays inside, so that pressing again finds what it made.
  const inside = (at: number): number => Math.min(Math.max(at, first), last);
  return edited(marks, inside(from), inside(to));
}
