// Headings (S18.6): paragraphs made headings, headings changed and made words again, and a new slide.
//
// Pure, as `inline.ts` is. Which headings there are follows the document's class.

import type { Change, Declined, Edit } from './inline';
import { blocksIn, enclosing, headingAt, HEADINGS, offThePage, placeIn, tree, type Node, type Reason } from './reader';

export type Family = 'article' | 'report' | 'beamer' | 'moderncv' | 'letter';
export type Heading = 'part' | 'chapter' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' | 'subparagraph' | 'slide';

/** Classes with chapters, whether or not the document has one yet. */
const WITH_CHAPTERS: ReadonlySet<string> = new Set(['report', 'book', 'memoir', 'scrreprt', 'scrbook', 'abntex2']);

/** What kind of document this is, as far as its headings go. A class not known is taken for an article. */
export function headingFamily(className: string | null, usesChapters: boolean): Family {
  if (className === 'beamer' || className === 'moderncv' || className === 'letter') return className;
  return usesChapters || WITH_CHAPTERS.has(className ?? '') ? 'report' : 'article';
}

export function headingChoices(family: Family): readonly Heading[] {
  switch (family) {
    case 'article':
      return ['section', 'subsection', 'subsubsection', 'paragraph'];
    case 'report':
      return ['chapter', 'section', 'subsection', 'subsubsection', 'paragraph'];
    case 'beamer':
      return ['section', 'subsection', 'slide'];
    case 'moderncv':
      return ['section', 'subsection'];
    case 'letter':
      return [];
  }
}

const declined = (reason: Reason): Declined => ({ declined: reason });

/** Makes the paragraphs a range touches headings; `null` makes the headings it touches words again. */
export function setHeading(text: string, from: number, to: number, heading: Exclude<Heading, 'slide'> | null): Edit | Declined {
  const nodes = tree(text);
  const refused = whyNotHere(text, nodes, from, to);
  if (refused) return declined(refused);
  const headings = headingsIn(text, nodes, from, to);
  const marks: Mark[] = [];
  if (heading === null) {
    let parted = -1;
    for (const n of headings) {
      const { lead, trail } = unmade(text, n);
      const { from: start, to: end } = n.parts[n.parts.length - 1]!;
      const opens = text.slice(parted, n.from).trim() === '' && parted >= 0 ? { ...lead, from: n.from, insert: '' } : lead;
      marks.push({ from: opens.from, to: start, insert: opens.insert }, { from: end, to: n.to, insert: '' }, trail);
      parted = trail.to;
    }
    return edited(marks, from, to);
  }
  for (const n of headings) {
    if (n.name !== heading) marks.push({ from: n.from + 1, to: n.from + 1 + n.name!.length, insert: heading });
  }

  const caret = from === to;
  if (caret && headings.length > 0) return edited(marks, from, to);
  const at = caret ? ontoWords(text, from) : from;
  const blocks = blocksIn(text, at, caret ? at : to);
  if (blocks.length === 0 && headings.length === 0) {
    if (!caret) return declined('noWords');
    const line = text.slice(text.lastIndexOf('\n', from - 1) + 1, lineEnd(text, from));
    const outside = whereABlockMayStand(nodes, from, from);
    if (line.trim() !== '' || outside) return declined(outside ?? 'notHere');
    return { changes: [{ from, to, insert: `\\${heading}{}` }], anchor: from + heading.length + 2, head: from + heading.length + 2 };
  }
  for (const block of blocks) {
    const why = whereABlockMayStand(nodes, block.from, block.to) ?? whyNotHeld(nodes, block.from, block.to);
    if (why) return declined(why);
    marks.push(
      { from: block.from, to: block.from, insert: `\\${heading}{`, opens: true },
      { from: block.to, to: block.to, insert: '}' },
    );
  }
  return edited(marks, at, caret ? at : to);
}

/** Takes the number off the headings a range touches, or gives it back when none has one. */
export function toggleNumber(text: string, from: number, to: number): Edit | Declined {
  const nodes = tree(text);
  const headings = headingsIn(text, nodes, from, to);
  if (headings.length === 0) return declined('noHeading');
  const off = headings.some((n) => !n.star);
  const marks: Mark[] = [];
  for (const n of headings) {
    const word = n.from + 1 + n.name!.length;
    if (!off) marks.push({ from: word, to: text.indexOf('*', word) + 1, insert: '' });
    // `\section*` has no short form: its `[…]` would be printed.
    else if (!n.star) marks.push({ from: word, to: n.parts[n.parts.length - 1]!.from - 1, insert: '*' });
  }
  return edited(marks, from, to);
}

/** A slide after the one the cursor is in, or after its line. */
export function newSlide(text: string, _from: number, to: number): Edit | Declined {
  const nodes = tree(text);
  const off = offThePage(text, nodes, to);
  if (off) return declined(off);
  const body = nodes.find((n) => n.type === 'env' && n.name === 'document');
  const list = body ? body.parts[0]!.nodes : nodes;
  let at = to;
  const inside = list.find((n) => n.from < at && (n.open ? n.to >= at : n.to > at) && n.type !== 'space' && n.type !== 'blank');
  if (inside?.open) return declined('selectWords');
  if (inside) at = inside.to;
  // To the end of the line, unless the next slide begins on it.
  const end = lineEnd(text, at);
  if (!list.some((n) => n.from >= at && n.from < end && n.to > end && n.type === 'env')) at = end;

  const { lead, trail } = apart(text, at, at);
  const opening = `${lead.insert}\\begin{frame}{`;
  return {
    changes: [{ from: lead.from, to: trail.to, insert: `${opening}}\n\n\\end{frame}${trail.insert}` }],
    anchor: lead.from + opening.length,
    head: lead.from + opening.length,
  };
}

// ---------------------------------------------------------------------------

/** A change that says where a cursor standing at it goes: past what opens, before what closes. */
interface Mark extends Change {
  opens?: true;
}

function edited(marks: Mark[], from: number, to: number): Edit {
  marks.sort((a, b) => a.from - b.from || a.to - b.to);
  const moved = (at: number): number => {
    let out = at;
    for (const mark of marks) {
      const isInsertion = mark.from === mark.to;
      if (isInsertion ? mark.to < at || (mark.to === at && mark.opens) : mark.to <= at) out += mark.insert.length - (mark.to - mark.from);
      else if (mark.from < at && mark.to > at) out -= at - mark.from;
    }
    return out;
  };
  const changes = marks.filter((mark) => mark.from < mark.to || mark.insert !== '').map(({ from: a, to: b, insert }) => ({ from: a, to: b, insert }));
  return { changes, anchor: moved(from), head: moved(to) };
}

const lineEnd = (text: string, at: number): number => {
  const end = text.indexOf('\n', at);
  return end < 0 ? text.length : end;
};

/** A cursor in the spaces at the end of a line, or at its start, is in the words beside them. */
function ontoWords(text: string, at: number): number {
  let back = at;
  while (back > 0 && /[ \t]/.test(text[back - 1]!)) back--;
  if (back > 0 && text[back - 1] !== '\n') return /[ \t\n]/.test(text[at] ?? '\n') ? back : at;
  let on = at;
  while (/[ \t]/.test(text[on] ?? '')) on++;
  return on;
}

/** The headings a selection touches, or the one on a cursor's line. */
function headingsIn(text: string, nodes: readonly Node[], from: number, to: number): Node[] {
  if (from === to) {
    const found = headingAt(text, nodes, from, to);
    return found && !found.open ? [found] : [];
  }
  const out: Node[] = [];
  const walk = (list: readonly Node[]): void => {
    for (const n of list) {
      if (n.to <= from || n.from >= to) continue;
      if (n.type === 'command' && HEADINGS.has(n.name!) && n.parts.length > 0 && !n.open) out.push(n);
      else for (const part of n.parts) walk(part.nodes);
    }
  };
  walk(nodes);
  return out;
}

function whyNotHere(text: string, nodes: readonly Node[], from: number, to: number): Reason | null {
  const { place } = placeIn(nodes, from, to);
  if (place === 'comment' || place === 'verbatim') return place;
  return offThePage(text, nodes, from) ?? offThePage(text, nodes, to);
}

/** A heading stands in the document itself: not in a list, a table, a quotation or a slide. */
function whereABlockMayStand(nodes: readonly Node[], from: number, to: number): Reason | null {
  const around = enclosing(nodes, from, to).filter((n) => !(n.type === 'env' && n.name === 'document'));
  if (around.some((n) => n.name === 'frame')) return 'insideSlide';
  return around.some((n) => n.type === 'env' || n.type === 'group') ? 'notHere' : null;
}

const NOTES: ReadonlySet<string> = new Set(['footnote', 'footnotetext', 'thanks', 'endnote', 'marginpar']);

/** Why a heading cannot hold this, or null. */
function whyNotHeld(nodes: readonly Node[], from: number, to: number): Reason | null {
  for (const n of nodes) {
    if (n.to <= from || n.from >= to) continue;
    if (n.open) return n.from >= from ? 'selectWords' : whyNotHeld(n.parts.flatMap((part) => part.nodes), from, to);
    if (n.from < from || n.to > to) {
      const inner = whyNotHeld(n.parts.flatMap((part) => part.nodes), from, to);
      if (inner) return inner;
      continue;
    }
    if (n.type === 'display' || n.type === 'verb' || n.type === 'verbatim' || n.type === 'env' || n.type === 'blank') return 'selectWords';
    if (n.type === 'command' && NOTES.has(n.name!)) return 'noteInHeading';
    if (n.type === 'command' && n.name === 'frame') return 'insideSlide';
    const inner = whyNotHeld(n.parts.flatMap((part) => part.nodes), from, to);
    if (inner) return inner;
  }
  return null;
}

/** What parts `[from, to]` from what is before and after it by a blank line, spaces beside it included. */
function apart(text: string, from: number, to: number): { lead: Mark; trail: Mark } {
  const before = text.slice(0, from);
  const after = text.slice(to);
  const start = before.trim() === '' || /\n[ \t]*\n[ \t]*$/.test(before) ? '' : /\n[ \t]*$/.test(before) ? '\n' : '\n\n';
  const end = after.trim() === '' || /^[ \t]*(?:\n[ \t]*\n|%)/.test(after) ? '' : /^[ \t]*\n/.test(after) ? '\n' : '\n\n';
  const spacesBefore = start === '\n\n' ? /[ \t]*$/.exec(before)![0].length : 0;
  const spacesAfter = end === '\n\n' ? /^[ \t]*/.exec(after)![0].length : 0;
  return {
    lead: { from: from - spacesBefore, to: from, insert: start },
    trail: { from: to, to: to + spacesAfter, insert: end },
  };
}

/** The same for a heading that becomes words; its labels stay on its line. */
function unmade(text: string, n: Node): { lead: Mark; trail: Mark } {
  const labels = /^(?:[ \t]*\\label\{[^{}\n]*\})*/.exec(text.slice(n.to, lineEnd(text, n.to)))![0];
  return apart(text, n.from, n.to + labels.length);
}
