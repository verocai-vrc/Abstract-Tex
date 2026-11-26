// Formatting words (S18.4): bold, italics and their kin, put on and taken off.
//
// Pure: a text and a selection go in, and what comes out is edits or the reason there are none. A press
// never half-does anything: either every brace it leaves has its partner, or it changes nothing.

import { ChangeSet } from '@codemirror/state';
import { groupsOf, INLINE, inSettings, pieces, placeIn, tokens, tree, type Inline, type Node, type Piece, type Reason } from './reader';

export interface Change {
  from: number;
  to: number;
  insert: string;
}

/** Changes in order, of the text as it was; the selection, of the text as it is after them. */
export interface Edit {
  changes: Change[];
  anchor: number;
  head: number;
  /** The press took something off. */
  off?: true;
}

export interface Declined {
  declined: Reason;
}

const declined = (reason: Reason): Declined => ({ declined: reason });

/** Puts `kind` on a selection, or takes it off; `want` says which, for several selections at once. */
export function toggleInline(text: string, from: number, to: number, kind: Inline, want?: boolean): Edit | Declined {
  return wherever(text, from, to, (part, start, end, formula) =>
    formula && !INLINE[kind].inFormula ? declined('formula') : toggle(part, start, end, kind, want, formula),
  );
}

/** Takes every kind off a selection, and nothing else. */
export function clearFormatting(text: string, from: number, to: number): Edit | Declined {
  return wherever(text, from, to, clear);
}

type InPart = (text: string, from: number, to: number, formula: boolean) => Edit | Declined;

/** Runs a press where the selection is: in the text, or in the formula round it. */
function wherever(text: string, from: number, to: number, press: InPart): Edit | Declined {
  const nodes = tree(text);
  const { place, formula } = placeIn(nodes, from, to);
  // Of half a name, `pieces` says what to do about it.
  const refusal = (there: typeof place): Reason | null =>
    there === 'text' || (there === 'name' && from !== to) ? null : there;
  const refused = refusal(place);
  if (!formula) {
    if (refused) return declined(refused);
    const edit = press(text, from, to, false);
    // Above \begin{document} words stand only inside a command: in \title, not between two of them.
    const loose = (at: number): boolean => !nodes.some((n) => n.parts.some((part) => part.from <= at && part.to >= at));
    if (!('declined' in edit) && inSettings(text, nodes, from) && edit.changes.some((c) => loose(c.from))) return declined('settings');
    return edit;
  }
  const [start, end] = formula;
  const part = text.slice(start, end);
  const inside = placeIn(tree(part, true), from - start, to - start).place;
  const refusedInside = refusal(inside);
  return refusedInside ? declined(refusedInside) : moved(press(part, from - start, to - start, true), start);
}

function moved(edit: Edit | Declined, by: number): Edit | Declined {
  if ('declined' in edit) return edit;
  return {
    ...edit,
    changes: edit.changes.map((c) => ({ ...c, from: c.from + by, to: c.to + by })),
    anchor: edit.anchor + by,
    head: edit.head + by,
  };
}

/** One kind after the other, as if each had been pressed: the text they leave is all that counts. */
function clear(text: string, from: number, to: number, formula: boolean): Edit | Declined {
  let now = text;
  let [start, end] = [from, to];
  let all = ChangeSet.empty(text.length);
  let cleared = false;
  // The innermost first, so that what is put back of the outer ones is not cut up by them.
  const nodes = tree(text, formula);
  const kinds = (Object.keys(INLINE) as Inline[])
    .filter((kind) => !formula || INLINE[kind].inFormula)
    .map((kind) => ({ kind, at: Math.max(-1, ...groupsOf(nodes, from, to, kind, formula).map((group) => group.from)) }))
    .sort((a, b) => b.at - a.at);
  for (const { kind } of kinds) {
    const edit = toggle(now, start, end, kind, false, formula);
    if ('declined' in edit) return edit;
    if (edit.changes.length === 0 && !edit.off) continue;
    cleared = true;
    const step = ChangeSet.of(edit.changes, now.length);
    all = all.compose(step);
    now = applied(now, edit.changes);
    [start, end] = [edit.anchor, edit.head];
  }
  if (!cleared) return declined('nothingToClear');
  const changes: Change[] = [];
  all.iterChanges((fromA, toA, _fromB, _toB, inserted) => changes.push({ from: fromA, to: toA, insert: inserted.toString() }));
  return { changes: tidied(text, changes), anchor: start, head: end, off: true };
}

export function applied(text: string, changes: readonly Change[]): string {
  let out = '';
  let last = 0;
  for (const { from, to, insert } of changes) {
    out += text.slice(last, from) + insert;
    last = to;
  }
  return out + text.slice(last);
}

// ---------------------------------------------------------------------------

const PART_OF_A_WORD = /[\p{L}\p{N}\p{M}'’-]/u;
const LETTER = /[\p{L}\p{N}\p{M}]/u;

/** The word a cursor is strictly inside of, or null. Quotation marks at its ends are not it. */
export function wordAround(text: string, at: number): { from: number; to: number } | null {
  let from = at;
  let to = at;
  while (from > 0 && PART_OF_A_WORD.test(text[from - 1]!)) from--;
  while (to < text.length && PART_OF_A_WORD.test(text[to]!)) to++;
  while (from < to && !LETTER.test(text[from]!)) from++;
  while (to > from && !LETTER.test(text[to - 1]!)) to--;
  return from < at && at < to ? { from, to } : null;
}

/** A selection without the spaces at its ends, and with no end of it inside a comment. */
export function trimmed(text: string, from: number, to: number): { from: number; to: number } {
  const trim = (): void => {
    while (from < to && /\s/.test(text[from]!)) from++;
    while (to > from && /\s/.test(text[to - 1]!)) to--;
  };
  trim();
  // Until nothing moves: an end taken out of one comment can be trimmed back to the end of the one above.
  // An end at a comment's end is in it, since what is put there is commented out with it.
  const comments = [...tokens(text)].filter((token) => token.kind === 'comment');
  for (let moved = true; moved; ) {
    const before = [from, to];
    for (const token of comments) {
      if (token.from > to) break;
      if (from > token.from && from < token.to) from = Math.min(to, token.to);
      if (to > token.from && to <= token.to) to = Math.max(from, token.from);
    }
    trim();
    moved = from !== before[0] || to !== before[1];
  }
  return { from, to };
}

/** One change of a press before they are put together. Two at one place: an end (-1) before a start (1). */
interface Mark extends Change {
  order: -1 | 0 | 1;
  /** What stands in for a command's end, if nothing else of ours does. */
  guard?: string;
}

function toggle(
  text: string,
  from0: number,
  to0: number,
  kind: Inline,
  want: boolean | undefined,
  formula: boolean,
): Edit | Declined {
  const nodes = tree(text, formula);
  const caret = from0 === to0;
  const word = caret ? wordAround(text, from0) : null;
  const { from, to } = caret ? (word ?? { from: from0, to: to0 }) : trimmed(text, from0, to0);
  if (!caret && from >= to) return declined('noWords');
  const point = from === to;

  const groups = groupsOf(nodes, from, to, kind, formula);
  if (groups.some((group) => group.open)) return declined('selectWords');
  const covered = point ? [] : pieces(nodes, from, to, kind, formula);
  if (typeof covered === 'string') return declined(covered);
  const isOn = point ? groups.length > 0 : covered.length > 0 && covered.every((piece) => piece.formatted);
  const on = want ?? !isOn;
  if (want !== undefined && (want ? isOn : groups.length === 0)) return { changes: [], anchor: from0, head: to0 };

  const write = formula ? INLINE[kind].inFormula! : INLINE[kind].write;
  const marks: Mark[] = groups.flatMap((group) => unmark(text, group));
  let made: Piece[] = [];
  if (!on) {
    if (groups.length === 0) return declined('noWords');
    for (const group of groups) {
      // Of one inside another, the outer one's words are put back: they are the same words.
      if (groups.some((other) => other !== group && other.from < group.from && other.to > group.to)) continue;
      const { from: start, to: end, nodes: inside } = group.parts[0]!;
      for (const [a, b] of [[start, Math.min(end, from)], [Math.max(start, to), end]] as const) {
        if (b <= a) continue;
        const kept = pieces(inside, a, b, kind, formula);
        if (typeof kept === 'string') return declined(kept);
        for (const piece of kept) marks.push(...wrap(group.name!, piece));
      }
    }
  } else if (point) {
    const pair = `\\${write}{}`;
    const inside = from + pair.length - 1;
    return { changes: [{ from, to, insert: pair }], anchor: inside, head: inside };
  } else {
    const wide = pieces(
      nodes,
      Math.min(from, ...groups.map((g) => g.from)),
      Math.max(to, ...groups.map((g) => g.to)),
      kind,
      formula,
    );
    if (typeof wide === 'string') return declined(wide);
    if (wide.length === 0) return declined('noWords');
    made = wide;
    for (const piece of made) marks.push(...wrap(write, piece));
  }
  marks.sort((x, y) => x.from - y.from || x.to - y.to || x.order - y.order);

  const { start, end } = caret
    ? { start: caretAfter(marks, from0, on), end: caretAfter(marks, from0, on) }
    : selectionAfter(marks, from, to, on ? made : [], groups.length > 0);
  const changes = tidied(text, joined(marks));
  return { changes, anchor: start, head: end, ...(on ? {} : { off: true as const }) };
}

const wrap = (name: string, { from, to }: Piece): Mark[] => [
  { from, to: from, insert: `\\${name}{`, order: 1 },
  { from: to, to, insert: '}', order: -1 },
];

/** Takes a group's markers off. A command word that would then run into a letter, or swallow the space
 * after it, gets a `{}`. */
function unmark(text: string, group: Node): Mark[] {
  const { from: start, to: end } = group.parts[0]!;
  const endsInACommand = (before: string): boolean => /\\[A-Za-z@]+$/.test(before);
  const runsOn = (after: string): boolean => /^[A-Za-z\s]/.test(after);
  const first = start === end ? text.slice(group.to, group.to + 1) : text.slice(start, start + 1);
  const opening = endsInACommand(text.slice(Math.max(0, group.from - 40), group.from)) && runsOn(first);
  const closing = endsInACommand(text.slice(Math.max(start, end - 40), end)) && runsOn(text.slice(group.to, group.to + 1));
  return [
    { from: group.from, to: start, insert: '', order: 0, ...(opening ? { guard: '{}' } : {}) },
    { from: end, to: group.to, insert: '', order: 0, ...(closing ? { guard: '{}' } : {}) },
  ];
}

/** How far a mark moves what comes after it. */
const growth = (mark: Mark): number => mark.insert.length + (mark.guard?.length ?? 0) - (mark.to - mark.from);

/** Where a cursor stands after a press on its word, its group, or its place between words. */
function caretAfter(marks: readonly Mark[], at: number, on: boolean): number {
  let moved = at;
  for (const mark of marks) {
    if (mark.to < at || (mark.to === at && (mark.from < at || mark.order === -1 || (on && mark.order === 1)))) moved += growth(mark);
    else if (mark.from < at && mark.to > at) moved += growth(mark) + (mark.to - at);
  }
  return moved;
}

/** One piece is selected inside its braces; several are selected with theirs. */
function selectionAfter(
  marks: readonly Mark[],
  from: number,
  to: number,
  made: readonly Piece[],
  hadGroups: boolean,
): { start: number; end: number } {
  const map = (at: number, past: boolean): number => {
    let moved = at;
    for (const mark of marks) {
      if (mark.to < at || (mark.to === at && (mark.from < at || past))) moved += growth(mark);
      else if (mark.from < at && mark.to > at) moved += growth(mark) + (mark.to - at);
    }
    return moved;
  };
  const first = made[0];
  const last = made[made.length - 1];
  if (!first || !last) return { start: map(from, true), end: map(to, false) };
  if (made.length === 1 && !hadGroups && first.from === from && first.to === to) return { start: map(from, true), end: map(to, false) };
  return { start: map(Math.min(from, first.from), false), end: map(Math.max(to, last.to), true) };
}

/** Marks that touch are one change. A guard is for a command word with nothing of ours after it. */
function joined(marks: readonly Mark[]): Change[] {
  const out: Mark[] = [];
  for (const mark of marks) {
    const last = out[out.length - 1];
    if (last && last.to === mark.from) {
      last.to = mark.to;
      last.insert += mark.insert;
      last.guard ??= mark.guard;
    } else out.push({ ...mark });
  }
  return out.map(({ from, to, insert, guard }) => ({ from, to, insert: insert || (guard ?? '') }));
}

/** Without what a change takes out and puts back. */
function tidied(text: string, changes: readonly Change[]): Change[] {
  const out: Change[] = [];
  for (const { from, to, insert } of changes) {
    const was = text.slice(from, to);
    let head = 0;
    while (head < was.length && head < insert.length && was[head] === insert[head]) head++;
    let tail = 0;
    while (tail < was.length - head && tail < insert.length - head && was[was.length - 1 - tail] === insert[insert.length - 1 - tail]) tail++;
    if (from + head < to - tail || head < insert.length - tail) {
      out.push({ from: from + head, to: to - tail, insert: insert.slice(head, insert.length - tail) });
    }
  }
  return out;
}
