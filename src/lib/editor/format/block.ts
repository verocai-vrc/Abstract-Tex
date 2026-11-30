// What headings, lists and the like have in common (S18.7): they take whole paragraphs, and stand apart
// from what is before and after them.

import type { Change, Edit } from './inline';
import { offThePage, placeIn, type Node, type Reason } from './reader';

/** A change that says where a cursor standing at it goes: past what opens, before what closes. */
export interface Mark extends Change {
  opens?: true;
}

export function edited(marks: Mark[], from: number, to: number): Edit {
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

export const lineEnd = (text: string, at: number): number => {
  const end = text.indexOf('\n', at);
  return end < 0 ? text.length : end;
};

/** A cursor in the spaces at the end of a line, or at its start, is in the words beside them. */
export function ontoWords(text: string, at: number): number {
  let back = at;
  while (back > 0 && /[ \t]/.test(text[back - 1]!)) back--;
  if (back > 0 && text[back - 1] !== '\n') return /[ \t\n]/.test(text[at] ?? '\n') ? back : at;
  let on = at;
  while (/[ \t]/.test(text[on] ?? '')) on++;
  return on;
}

export function whyNotHere(text: string, nodes: readonly Node[], from: number, to: number): Reason | null {
  const { place } = placeIn(nodes, from, to);
  if (place === 'comment' || place === 'verbatim') return place;
  return offThePage(text, nodes, from) ?? offThePage(text, nodes, to);
}

/** What parts `[from, to]` from what is before and after it by a blank line, spaces beside it included. */
export function apart(text: string, from: number, to: number): { lead: Mark; trail: Mark } {
  const before = text.slice(0, from);
  const after = text.slice(to);
  const start = before.trim() === '' || /\n[ \t]*\n[ \t]*$/.test(before) ? '' : /\n[ \t]*$/.test(before) ? '\n' : '\n\n';
  const end = after.trim() === '' || /^[ \t]*(?:\n[ \t]*\n|%)/.test(after) ? '' : /^[ \t]*\n/.test(after) ? '\n' : '\n\n';
  const spacesBefore = /[ \t]*$/.exec(before)![0].length;
  const spacesAfter = end === '\n\n' ? /^[ \t]*/.exec(after)![0].length : 0;
  return {
    // A blank line goes in above a line's own indentation.
    lead: { from: from - (start === '' ? 0 : spacesBefore), to: from - (start === '\n' ? spacesBefore : 0), insert: start },
    trail: { from: to, to: to + spacesAfter, insert: end },
  };
}

