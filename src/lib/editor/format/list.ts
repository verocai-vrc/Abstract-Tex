// Lists and quotations (S18.7): paragraphs made items, items made paragraphs again, a list's kind
// changed, and what Enter does in one.
//
// Pure, as `inline.ts` is. An item is everything up to the next one, so that a list inside it goes where
// it goes, and is never looked into.

import { apart, edited, lineEnd, ontoWords, whyNotHere, type Mark } from './block';
import type { Declined, Edit } from './inline';
import { blocksIn, enclosing, placeIn, tree, type Node, type Reason } from './reader';

export type ListKind = 'itemize' | 'enumerate';

const isList = (n: Node): boolean => n.type === 'env' && !n.star && (n.name === 'itemize' || n.name === 'enumerate');
const isQuotation = (n: Node): boolean => n.type === 'env' && (n.name === 'quote' || n.name === 'quotation');

/** Where no paragraph stands. */
const NO_PARAGRAPHS: ReadonlySet<string> = new Set([
  ...['tabular', 'tabularx', 'tabulary', 'longtable', 'supertabular', 'array', 'tabbing', 'table', 'figure', 'wrapfigure', 'subfigure'],
  ...['thebibliography', 'tikzpicture', 'axis', 'picture', 'forest', 'circuitikz'],
]);

const declined = (reason: Reason): Declined => ({ declined: reason });

interface Span {
  from: number;
  to: number;
}

const touches = ({ from, to }: Span, start: number, end: number): boolean =>
  start === end ? from <= start && to >= end : from < end && to > start;

/**
 * Makes the paragraphs a range touches a list. Pressed on items it makes them paragraphs again, or, on a
 * list of the other kind, items of this one. `want` is "a list, whatever is there".
 */
export function toggleList(text: string, from: number, to: number, kind: ListKind, want?: boolean): Edit | Declined {
  const nodes = tree(text);
  const refused = whyNotHere(text, nodes, from, to);
  if (refused) return declined(refused);

  const around = enclosing(nodes, from, to).filter((n) => n.type === 'env');
  const host = around.reverse().find((n) => isList(n) || holdsItems(n));
  if (host && !isList(host)) return declined('notHere');
  const caret = from === to;
  const at = caret ? (host ? ontoItem(read(text, host, from, to), from) : ontoWords(text, from)) : from;
  const end = caret ? at : to;
  const { lists, blocks } = host ? { lists: [host], blocks: [] } : touched(text, nodes, at, end, isList);
  if (lists.some((n) => n.open)) return declined('selectWords');

  if (blocks.length === 0 && lists.length === 0) return empty(text, nodes, from, to, ` \\begin{${kind}}\n   \\item `, ` \\end{${kind}}`);
  const why = whyNotTaken(nodes, blocks);
  if (why) return declined(why);

  const marks: Mark[] = runsOf(text, blocks).flatMap((run) => madeItems(text, run, caret, kind));
  const off = want !== true && blocks.length === 0 && lists.every((n) => n.name === kind);
  for (const n of lists) {
    const list = read(text, n, from, to);
    if (off) marks.push(...madeParagraphs(text, list));
    else if (n.name !== kind) marks.push(...madeOfKind(text, list, kind));
  }
  // Half of a \begin or an \end that is written anew is selected whole: the next press finds the list.
  const half = (edge: number): Span | undefined =>
    caret ? undefined : lists.flatMap((n) => [{ from: n.from, to: n.parts[0]!.from }, { from: n.parts[0]!.to, to: n.to }]).find((e) => e.from < edge && e.to > edge);
  return { ...edited(marks, half(at)?.from ?? at, half(end)?.to ?? end), ...(off ? { off: true as const } : {}) };
}

/** Puts the paragraphs, and the lists among them, in a quotation, or takes the quotation off. */
export function toggleQuotation(text: string, from: number, to: number, want?: boolean): Edit | Declined {
  const nodes = tree(text);
  const refused = whyNotHere(text, nodes, from, to);
  if (refused) return declined(refused);
  const host = enclosing(nodes, from, to).reverse().find(isQuotation);
  const caret = from === to;
  const at = caret && !host ? ontoWords(text, from) : from;
  const end = caret ? at : to;
  const quotations = host ? [host] : touched(text, nodes, at, end, isQuotation).lists;
  const inside = (span: Span): boolean => quotations.some((n) => n.from <= span.from && n.to >= span.to);
  // A list that is selected whole goes in whole.
  const found = host ? { lists: [], blocks: [] } : touched(text, nodes, at, end, (n) => isList(n) && n.from >= at && n.to <= end);
  const units = [...found.blocks, ...found.lists].filter((unit) => !inside(unit)).sort((a, b) => a.from - b.from);
  if ([...quotations, ...found.lists].some((n) => n.open)) return declined('selectWords');

  if (units.length === 0) {
    if (quotations.length === 0) return empty(text, nodes, from, to, ' \\begin{quote}\n ', ' \\end{quote}');
    if (want === true) return edited([], from, to);
    return { ...edited(quotations.flatMap((n) => unwrapped(text, n)), at, end), off: true };
  }
  const why = whyNotTaken(nodes, units);
  if (why) return declined(why);
  const marks = runsOf(text, units).flatMap((run) => {
    const indent = indentOf(text, run[0]!.from);
    return framed(text, run, caret, `\\begin{quote}\n${indent}`, '\\end{quote}');
  });
  return edited(marks, at, end);
}

/** What Enter does at `at`, or null where it does what it always does. */
export function enterInList(text: string, at: number): Edit | null {
  const nodes = tree(text);
  if (placeIn(nodes, at, at).place !== 'text') return null;
  const host = enclosing(nodes, at, at).pop();
  if (!host || !isList(host) || host.open) return null;
  const list = read(text, host, at, at);
  const item = list.items.find((each) => each.token.to <= at && each.to >= at);
  if (!item || at > lineEnd(text, item.body.to)) return null; // on a line below its words

  const isEmpty = item.body.from === item.body.to && !item.label;
  if (!isEmpty) {
    const indent = itemIndent(text, list.indent, item.token.from);
    return edited([{ from: at, to: at, insert: `\n${indent}\\item `, opens: true }], at, at);
  }
  const index = list.items.indexOf(item);
  if (index < list.items.length - 1) return edited(madeParagraphs(text, { ...list, first: index, last: index }), at, at);
  // The last one: what is left of the list ends, and the cursor goes to a line of its own below it.
  const before = list.items[index - 1];
  const insert = before ? `\n${list.indent}\\end{${host.name}}\n${list.indent}` : '';
  const start = before ? before.body.to : host.from;
  return { changes: [{ from: start, to: host.to, insert }], anchor: start + insert.length, head: start + insert.length };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

interface Item {
  token: Span;
  /** What is in its `[…]`. */
  label: Span | null;
  /** Up to the next item. */
  to: number;
  /** Its words, without the space round them. */
  body: Span;
}

interface List {
  env: Node;
  /** What stands in front of it on its line. */
  indent: string;
  items: Item[];
  /** The items a range touches, all between these two. */
  first: number;
  last: number;
}

const holdsItems = (n: Node): boolean => n.name === 'description' || n.parts[0]!.nodes.some((inner) => inner.type === 'item');

function read(text: string, env: Node, from: number, to: number): List {
  const part = env.parts[0]!;
  const tokens = part.nodes.filter((n) => n.type === 'item');
  const items = tokens.map((token, i): Item => {
    const end = tokens[i + 1]?.from ?? part.to;
    const bracket = text.slice(token.from, token.to).indexOf('[', 5 /* past \item */);
    let [start, stop] = [token.to, end];
    while (start < stop && /\s/.test(text[start]!)) start++;
    while (stop > start && /\s/.test(text[stop - 1]!)) stop--;
    return {
      token: { from: token.from, to: token.to },
      label: bracket < 0 ? null : { from: token.from + bracket + 1, to: token.to - 1 },
      to: end,
      body: start === stop ? { from: token.to, to: token.to } : { from: start, to: stop },
    };
  });
  // An item begins where its line does: a cursor in front of it is in it.
  const spans = items.map(({ token, to: end }) => ({ from: token.from - (startsLine(text, token.from) ? indentOf(text, token.from).length : 0), to: end }));
  const isIn = spans.map((span, i) => {
    if (from !== to) return span.from < to && span.to > from;
    return span.from <= from && (from < (spans[i + 1]?.from ?? span.to + 1));
  });
  const some = isIn.includes(true);
  return {
    env,
    indent: indentOf(text, env.from),
    items,
    first: some ? isIn.indexOf(true) : 0,
    last: some ? isIn.lastIndexOf(true) : items.length - 1,
  };
}

/** A cursor in front of an item, on its line, is at it. */
function ontoItem({ items, first }: List, at: number): number {
  const item = items[first];
  return item && item.token.from > at && at > (items[first - 1]?.body.to ?? Infinity) ? item.token.from : at;
}

/** The environments of one sort that a range touches, the outermost of them, and the paragraphs outside them. */
function touched(text: string, nodes: readonly Node[], from: number, to: number, isOne: (n: Node) => boolean): { lists: Node[]; blocks: Span[] } {
  const lists: Node[] = [];
  const walk = (list: readonly Node[]): void => {
    for (const n of list) {
      if (!touches(n, from, to)) continue;
      if (isOne(n)) lists.push(n);
      else if (n.type === 'env' || n.type === 'group') walk(n.parts[0]!.nodes);
    }
  };
  walk(nodes);
  const blocks = blocksIn(text, from, to).filter((block) => !lists.some((n) => n.from <= block.from && n.to >= block.to));
  return from === to && blocks.length > 0 ? { lists: [], blocks } : { lists, blocks };
}

/** Why these cannot be taken as they are, or null. */
function whyNotTaken(nodes: readonly Node[], spans: readonly Span[]): Reason | null {
  for (const { from, to } of spans) {
    const around = enclosing(nodes, from, to);
    if (around.some((n) => n.type === 'env' && NO_PARAGRAPHS.has(n.name!))) return 'notHere';
    const env = around.reverse().find((n) => n.type === 'env');
    if (env && holdsItems(env) && !isList(env)) return 'notHere';
    if (leavesOpen(nodes, from, to)) return 'selectWords';
  }
  return null;
}

/** Whether something opens here and is not closed. */
function leavesOpen(nodes: readonly Node[], from: number, to: number): boolean {
  return nodes.some((n) => {
    if (n.to <= from || n.from >= to) return false;
    if (n.open && n.from >= from) return true;
    return n.parts.some((part) => leavesOpen(part.nodes, from, to));
  });
}

/** Parted where anything but blank lines and comments is between two of them. */
function runsOf(text: string, spans: readonly Span[]): Span[][] {
  const runs: Span[][] = [];
  for (const span of spans) {
    const run = runs[runs.length - 1];
    const before = run?.[run.length - 1];
    if (run && before && text.slice(before.to, span.from).replace(/%.*/g, '').trim() === '') run.push(span);
    else runs.push([span]);
  }
  return runs;
}

const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1;
const startsLine = (text: string, at: number): boolean => /^[ \t]*$/.test(text.slice(lineStart(text, at), at));
const indentOf = (text: string, at: number): string => (startsLine(text, at) ? text.slice(lineStart(text, at), at) : '');

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** An environment with nothing in it yet. A space at the start of a line stands for the line's own. */
function empty(text: string, nodes: readonly Node[], from: number, to: number, opening: string, closing: string): Edit | Declined {
  // Words that are no paragraph's, a heading's, are told apart from no words at all.
  if (from !== to) return declined(/[\p{L}\p{N}]/u.test(text.slice(from, to).replace(/\\[a-zA-Z@]+\*?/g, '')) ? 'paragraph' : 'noWords');
  const start = lineStart(text, from);
  const line = text.slice(start, lineEnd(text, from));
  if (line.trim() !== '') return declined('paragraph');
  const why = whyNotTaken(nodes, [{ from, to }]);
  if (why) return declined(why);
  const head = opening.replace(/^ /gm, line);
  return { changes: [{ from: start, to: start + line.length, insert: `${head}\n${closing.replace(/^ /, line)}` }], anchor: start + head.length, head: start + head.length };
}

/** One environment round a run, on lines of its own: a cursor stays in the words, a selection takes it in. */
function framed(text: string, run: readonly Span[], caret: boolean, opening: string, closing: string): Mark[] {
  const first = run[0]!;
  const { to } = run[run.length - 1]!;
  const indent = indentOf(text, first.from);
  const rest = text.slice(to, lineEnd(text, to)).trim();
  return [
    { from: first.from, to: first.from, insert: `${startsLine(text, first.from) ? '' : '\n'}${opening}`, ...(caret ? { opens: true } : {}) },
    { from: to, to, insert: `\n${indent}${closing}${rest === '' || rest.startsWith('%') ? '' : '\n'}`, ...(caret ? {} : { opens: true }) },
  ];
}

function madeItems(text: string, run: readonly Span[], caret: boolean, kind: ListKind): Mark[] {
  const indent = indentOf(text, run[0]!.from);
  const marks = framed(text, run, caret, `\\begin{${kind}}\n${indent}  \\item `, `\\end{${kind}}`);
  for (let i = 1; i < run.length; i++) {
    const [before, { from }] = [run[i - 1]!, run[i]!];
    const isBlank = text.slice(before.to, from).trim() === '';
    marks.push(
      isBlank
        ? { from: before.to, to: from, insert: `\n${indent}  \\item ` }
        : { from: lineStart(text, from), to: from, insert: `${indent}  \\item ` },
    );
  }
  return marks;
}

/** The items touched become paragraphs; those before and after them stay a list. */
function madeParagraphs(text: string, { env, indent, items, first, last }: List): Mark[] {
  const part = env.parts[0]!;
  const { lead, trail } = asParagraphs(text, env);
  const opening = text.slice(env.from, part.from);
  const marks: Mark[] = [];
  if (items.length === 0) return unwrapped(text, env);

  if (first === 0) {
    // What stands before the first item, such as a length, has no words of its own and stays.
    const isBlank = text.slice(part.from, items[0]!.token.from).trim() === '';
    marks.push(lead, { from: env.from, to: isBlank ? items[0]!.token.from : part.from, insert: '' });
  } else {
    marks.push({ from: items[first - 1]!.body.to, to: items[first]!.token.from, insert: `\n${indent}\\end{${env.name}}\n\n${indent}` });
  }
  for (let i = first; i <= last; i++) {
    const { token, label, body } = items[i]!;
    const words = Math.max(body.from, token.to);
    if (label) {
      marks.push({ from: token.from, to: label.from, insert: '' }, { from: label.to, to: words, insert: body.from === body.to ? '' : ' ' });
    } else {
      marks.push({ from: token.from, to: words, insert: '' });
    }
    if (i < last) marks.push({ from: body.to, to: items[i + 1]!.token.from, insert: `\n\n${indent}` });
  }
  const end = items[last]!.body.to;
  if (last === items.length - 1) marks.push({ from: end, to: env.to, insert: '' }, trail);
  else {
    const next = items[last + 1]!.token.from;
    marks.push({ from: end, to: next, insert: `\n\n${indent}${opening}\n${itemIndent(text, indent, next)}` });
  }
  return marks;
}

/** The items touched become items of the other kind, in a list of their own when the others stay. */
function madeOfKind(text: string, { env, indent, items, first, last }: List, kind: ListKind): Mark[] {
  const part = env.parts[0]!;
  const opening = text.slice(env.from, part.from);
  const marks: Mark[] = [];
  const between = (a: number, b: number, ends: string, begins: string): Mark => ({
    from: items[a]!.body.to,
    to: items[b]!.token.from,
    insert: `\n${indent}\\end{${ends}}\n${indent}${begins}\n${itemIndent(text, indent, items[b]!.token.from)}`,
  });
  if (first <= 0) marks.push({ from: env.from, to: part.from, insert: `\\begin{${kind}}` });
  else marks.push(between(first - 1, first, env.name!, `\\begin{${kind}}`));
  if (last >= items.length - 1) marks.push({ from: part.to, to: env.to, insert: `\\end{${kind}}` });
  else marks.push(between(last, last + 1, kind, opening));
  return marks;
}

const itemIndent = (text: string, indent: string, at: number): string => (startsLine(text, at) ? indentOf(text, at) : `${indent}  `);

/** Only what is between its `\begin` and its `\end`. */
function unwrapped(text: string, env: Node): Mark[] {
  const part = env.parts[0]!;
  const { lead, trail } = asParagraphs(text, env);
  const words = text.slice(part.from, part.to);
  if (words.trim() === '') return [lead, { from: env.from, to: env.to, insert: '' }, trail];
  const start = part.from + words.length - words.trimStart().length;
  const end = part.to - (words.length - words.trimEnd().length);
  return [lead, { from: env.from, to: start, insert: '' }, { from: end, to: env.to, insert: '' }, trail];
}

/** What parts the paragraphs an environment becomes from their neighbours; an `\end` needs no blank line. */
function asParagraphs(text: string, env: Node): { lead: Mark; trail: Mark } {
  const { lead, trail } = apart(text, env.from, env.to);
  const after = /^[ \t]*(\n?)[ \t]*\\(?:end|item)\b/.exec(text.slice(env.to));
  return { lead, trail: after ? { from: env.to, to: env.to, insert: after[1] === '' ? '\n' : '' } : trail };
}
