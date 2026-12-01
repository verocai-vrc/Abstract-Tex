// A press declines, or keeps the braces, the environments and the words, and a second one takes it
// back: forty places of every template and fixture, every kind of formatting (§11 of the design).

import { describe, expect, it } from 'vitest';
import { corpus } from './corpus';
import { headingChoices, newSlide, setHeading, toggleNumber } from './heading';
import { toggleInline, type Declined, type Edit } from './inline';
import { enterInList, toggleList, toggleQuotation } from './list';
import { insertContents, insertFootnote, insertFormula, insertLink, insertPageBreak, setAlign, setSize } from './insert';
import { INLINE, tokens, type Inline } from './reader';
import { addColumn, addRow, deleteColumn, deleteRow, insertTable, tableAt, type TableShape } from './table';
import { insertFigure, pictureAt, PICTURE_SIZE_CHOICES, PICTURE_SIZES, setPictureSize } from './picture';

const PLACES = 40;
const KINDS = Object.keys(INLINE) as Inline[];

/** The same places on every run, so that a failure can be looked at. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}

export function balance(text: string): string {
  let depth = 0;
  let lowest = 0;
  let environments = 0;
  for (const { kind } of tokens(text)) {
    if (kind === 'open') depth++;
    if (kind === 'close') lowest = Math.min(lowest, --depth);
    if (kind === 'begin') environments++;
    if (kind === 'end') environments--;
  }
  return `${depth} ${lowest} ${environments}`;
}

/** Without any command of this kind, and without the `{}` a command word may have been given. */
function withoutMarkup(text: string, kind: Inline): string {
  const { reads, inFormula, write } = INLINE[kind];
  const names = [...new Set([write, ...reads, ...(inFormula ? [inFormula] : [])])];
  const opening = new RegExp(`\\\\(?:${names.join('|')})\\{`, 'g');
  let out = text;
  for (;;) {
    const found = opening.exec(out);
    if (!found) return out.replaceAll('{}', '');
    const line = out.lastIndexOf('\n', found.index) + 1;
    if (/(^|[^\\])%/.test(out.slice(line, found.index))) continue;
    let depth = 1;
    let i = found.index + found[0].length;
    for (; i < out.length && depth > 0; i++) {
      if (out[i] === '\\') i++;
      else if (out[i] === '%') i = Math.max(i, out.indexOf('\n', i));
      else if (out[i] === '{') depth++;
      else if (out[i] === '}') depth--;
    }
    out = out.slice(0, found.index) + out.slice(found.index + found[0].length, i - 1) + out.slice(i);
    opening.lastIndex = found.index;
  }
}

export function apply(text: string, edit: Edit): string {
  let out = '';
  let last = 0;
  for (const { from, to, insert } of edit.changes) {
    out += text.slice(last, from) + insert;
    last = to;
  }
  return out + text.slice(last);
}

const bodies = corpus().flatMap(({ name, text }) => {
  const begin = text.indexOf('\\begin{document}');
  const start = begin < 0 ? 0 : begin + '\\begin{document}'.length;
  return text.length - start > 6 ? [{ name, text, start }] : [];
});

describe('a press', () => {
  it.each(bodies.map((body) => [body.name, body] as const))('%s', (name, { text, start }) => {
    const next = random(name.length * 7919 + text.length);
    const before = balance(text);
    for (let n = 0; n < PLACES; n++) {
      const length = next(5) === 0 ? 0 : 1 + next([12, 60, 400][next(3)]!);
      const from = start + next(Math.max(1, text.length - start - length));
      const to = Math.min(text.length, from + length);
      for (const kind of KINDS) {
        const where = `${kind} ${JSON.stringify(`${text.slice(Math.max(0, from - 20), from)}«${text.slice(from, to)}»${text.slice(to, to + 20)}`)}`;
        const edit = toggleInline(text, from, to, kind);
        if ('declined' in edit) continue;
        const after = apply(text, edit);
        expect(balance(after), where).toBe(before);
        expect(withoutMarkup(after, kind), where).toBe(withoutMarkup(text, kind));

        const [start2, end2] = [Math.min(edit.anchor, edit.head), Math.max(edit.anchor, edit.head)];
        const again = toggleInline(after, start2, end2, kind);
        if (edit.off && from === to) continue; // out of a group: pressed again it opens an empty pair
        if (!edit.off) {
          if ('declined' in again) throw new Error(`the second press was declined (${again.declined}): ${where}`);
          expect(again.off, where).toBe(true);
          const back = apply(after, again);
          expect(balance(back), where).toBe(before);
          expect(withoutMarkup(back, kind), where).toBe(withoutMarkup(text, kind));
          const none = !INLINE[kind].reads.some((command) => text.slice(Math.max(0, from - 400), to + 400).includes(`\\${command}{`));
          if (none) expect(back.replaceAll('{}', ''), where).toBe(text.replaceAll('{}', ''));
        }
      }
    }
  });
});

/** Without what these presses write and take away, and without space. */
function wordsOf(text: string): string {
  return text
    .replace(/\\(?:begin|end)\{(?:itemize|enumerate|quote|quotation|frame)\}(?:<[^<>]*>)?(?:\[[^[\]]*\])?/g, '')
    .replace(/\\item(?:<[^<>]*>)?/g, '')
    .replace(/\\(?:part|chapter|section|subsection|subsubsection|paragraph)\*?(?=[[{])/g, '')
    .replace(/[\s{}[\]]/g, '');
}

describe('a press on paragraphs', () => {
  const presses: Record<string, (text: string, from: number, to: number) => Edit | Declined | null> = {
    ...Object.fromEntries(headingChoices('report').map((name) => [name, (text, from, to) => setHeading(text, from, to, name as 'section')])),
    'normal text': (text, from, to) => setHeading(text, from, to, null),
    number: (text, from, to) => (/\\[a-z]+\[/.test(text.slice(Math.max(0, from - 400), to + 400)) ? null : toggleNumber(text, from, to)),
    slide: newSlide,
    bullets: (text, from, to) => toggleList(text, from, to, 'itemize'),
    numbers: (text, from, to) => toggleList(text, from, to, 'enumerate'),
    quotation: toggleQuotation,
    Enter: (text, from) => enterInList(text, from),
  };
  it.each(bodies.map((body) => [body.name, body] as const))('%s', (name, { text, start }) => {
    const next = random(name.length * 104729 + text.length);
    const before = balance(text);
    for (let n = 0; n < 2 * PLACES; n++) {
      const length = next(3) === 0 ? 0 : 1 + next([12, 120, 900][next(3)]!);
      const from = start + next(Math.max(1, text.length - start - length));
      const to = Math.min(text.length, from + length);
      for (const [id, press] of Object.entries(presses)) {
        const where = `${id} ${JSON.stringify(`${text.slice(Math.max(0, from - 60), from)}«${text.slice(from, to)}»${text.slice(to, to + 60)}`)}`;
        const edit = press(text, from, to);
        if (!edit || 'declined' in edit) continue;
        const after = apply(text, edit);
        expect(balance(after), where).toBe(before);
        expect(wordsOf(after), where).toBe(wordsOf(text));
        expect(Math.max(edit.anchor, edit.head), where).toBeLessThanOrEqual(after.length);
        if (id !== 'bullets' && id !== 'numbers' && id !== 'quotation') continue;
        // Pressed again it goes the other way, and is never stuck.
        const again = press(after, Math.min(edit.anchor, edit.head), Math.max(edit.anchor, edit.head));
        if (again && 'declined' in again && edit.off && (again.declined === 'noWords' || again.declined === 'paragraph')) continue; // no paragraph's words left
        if (again && 'declined' in again) throw new Error(`the second press was declined (${again.declined}): ${where}`);
        expect(balance(apply(after, again!)), where).toBe(before);
        expect(wordsOf(apply(after, again!)), where).toBe(wordsOf(text));
        if (!edit.off) expect((again as Edit).off, where).toBe(true);
      }
    }
  });
});

/** Without what S18.11's presses write, and without space. */
function wordsBesideInserts(text: string): string {
  return text
    .replace(/\\(?:begin|end)\{(?:center|flushleft|flushright|equation)\}/g, '')
    .replace(/\\[[\]]|\$/g, '')
    .replace(/\\(?:newpage|tableofcontents|small|large|Large|LARGE|par|footnote)(?![a-zA-Z])/g, '')
    .replace(/[\s{}[\]]/g, '');
}

describe('a press that puts something in', () => {
  const presses: Record<string, (text: string, from: number, to: number) => Edit | Declined> = {
    footnote: insertFootnote,
    'page break': insertPageBreak,
    contents: (text, from, to) => insertContents(text, from, to, 'article'),
    large: (text, from, to) => setSize(text, from, to, 'large'),
    centre: (text, from, to) => setAlign(text, from, to, 'centre'),
    link: (text, from, to) => insertLink(text, from, to, 'a.org/{x}%', 'x_{1} & 50%'),
    'formula in the line': (text, from, to) => insertFormula(text, from, to, 'line'),
    'formula of its own': (text, from, to) => insertFormula(text, from, to, 'own'),
    'numbered formula': (text, from, to) => insertFormula(text, from, to, 'numbered'),
  };
  /** What takes each back. */
  const undoing: Record<string, (text: string, from: number, to: number) => Edit | Declined> = {
    large: (text, from, to) => setSize(text, from, to, null),
    centre: (text, from, to) => setAlign(text, from, to, null),
  };
  it.each(bodies.map((body) => [body.name, body] as const))('%s', (name, { text, start }) => {
    const next = random(name.length * 15485863 + text.length);
    const before = balance(text);
    for (let n = 0; n < PLACES; n++) {
      const length = next(3) === 0 ? 0 : 1 + next([12, 120, 900][next(3)]!);
      const from = start + next(Math.max(1, text.length - start - length));
      const to = Math.min(text.length, from + length);
      for (const [id, press] of Object.entries(presses)) {
        const where = `${id} ${JSON.stringify(`${text.slice(Math.max(0, from - 60), from)}«${text.slice(from, to)}»${text.slice(to, to + 60)}`)}`;
        const edit = press(text, from, to);
        if ('declined' in edit) continue;
        const after = apply(text, edit);
        expect(balance(after), where).toBe(before);
        expect(Math.max(edit.anchor, edit.head), where).toBeLessThanOrEqual(after.length);
        if (id === 'link') continue; // it takes the place of the words
        if (!edit.off) expect(wordsBesideInserts(after), where).toBe(wordsBesideInserts(text));
        const back = undoing[id];
        if (!back || edit.off) continue;
        const again = back(after, Math.min(edit.anchor, edit.head), Math.max(edit.anchor, edit.head));
        if ('declined' in again) throw new Error(`taking it back was declined (${again.declined}): ${where}`);
        expect(apply(after, again).replace(/\s+/g, ' '), where).toBe(text.replace(/\s+/g, ' '));
      }
    }
  });
});

describe('a figure', () => {
  it.each(bodies.map((body) => [body.name, body] as const))('%s', (name, { text, start }) => {
    const next = random(name.length * 7907 + text.length);
    const before = balance(text);
    for (let n = 0; n < PLACES; n++) {
      const length = next(3) === 0 ? 0 : 1 + next([12, 120, 900][next(3)]!);
      const from = start + next(Math.max(1, text.length - start - length));
      const to = Math.min(text.length, from + length);
      const where = JSON.stringify(`${text.slice(Math.max(0, from - 60), from)}«${text.slice(from, to)}»${text.slice(to, to + 60)}`);
      const edit = insertFigure(text, from, to, 'figures/a.png', 'fig:a', 'article');
      if ('declined' in edit) continue;
      const after = apply(text, edit);
      expect(balance(after), where).toBe(before);
      // Only the figure is new: taken out, the text is as it was, but for the blank lines around it.
      const figure = /\\begin\{figure\}\[htbp\][\s\S]*?\\end\{figure\}/.exec(after.slice(edit.changes[0]!.from))!;
      const out = after.slice(0, edit.changes[0]!.from) + after.slice(edit.changes[0]!.from).replace(figure[0], '');
      expect(out.replace(/\s+/g, ' '), where).toBe(text.replace(/\s+/g, ' '));
      expect(after.slice(edit.anchor - '\\caption{'.length, edit.anchor + 1), where).toBe('\\caption{}');
    }
  });
});

describe("a picture's size", () => {
  it.each(bodies.map((body) => [body.name, body] as const))('%s', (name, { text, start }) => {
    const next = random(name.length * 6151 + text.length);
    for (let n = 0; n < PLACES; n++) {
      const at = start + next(Math.max(1, text.length - start));
      const placed = insertFigure(text, at, at, 'figures/a.png', 'fig:a', 'article');
      if ('declined' in placed) continue;
      // A figure put in, then sized again and again: one width, the name kept, and nothing else touched.
      let now = apply(text, placed);
      let caret = placed.anchor;
      for (let k = 0; k < 3; k++) {
        const size = PICTURE_SIZE_CHOICES[next(3)]!;
        const edit = setPictureSize(now, caret, caret, size);
        if ('declined' in edit) throw new Error(`declined ${edit.declined} at ${caret}`);
        const after = apply(now, edit);
        const [was, is] = [pictureAt(now, caret, caret)!, pictureAt(after, edit.anchor, edit.head)!];

        expect(is.size).toBe(size);
        expect(after.slice(0, is.from) + after.slice(is.to), name).toBe(now.slice(0, was.from) + now.slice(was.to));
        expect(after.slice(is.from, is.to)).toBe(`\\includegraphics[width=${PICTURE_SIZES[size]}\\linewidth]{figures/a.png}`);
        [now, caret] = [after, edit.anchor];
      }
    }
  });
});

describe('a table', () => {
  it.each(bodies.map((body) => [body.name, body] as const))('%s', (name, { text, start }) => {
    const next = random(name.length * 4421 + text.length);
    const before = balance(text);
    for (let n = 0; n < PLACES; n++) {
      const at = start + next(Math.max(1, text.length - start));
      const [rows, columns] = [1 + next(45), 1 + next(8)];
      const where = JSON.stringify(`${text.slice(Math.max(0, at - 60), at)}‸${text.slice(at, at + 60)}`);
      const edit = insertTable(text, at, at, rows, columns, 'article', 'tab:table-1');
      if ('declined' in edit) continue;
      const after = apply(text, edit);
      expect(balance(after), where).toBe(before);
      // Only the table is new, the cursor is in its caption, and it reads back as rows × columns.
      const table = /\\begin\{(table|xltabular)\}[\s\S]*?\\end\{\1\}/.exec(after.slice(edit.changes[0]!.from))!;
      const out = after.slice(0, edit.changes[0]!.from) + after.slice(edit.changes[0]!.from).replace(table[0], '');
      expect(out.replace(/\s+/g, ' '), where).toBe(text.replace(/\s+/g, ' '));
      expect(after.slice(edit.anchor - '\\caption{'.length, edit.anchor + 1), where).toBe('\\caption{}');
      const inside = after.indexOf(' & ', edit.anchor) + 1;
      const shape = columns > 1 ? tableAt(after, inside, inside) : null;
      if (shape) {
        expect(shape.columns, where).toHaveLength(columns);
        expect(shape.rows.map((row) => row.cells.length), where).toEqual(Array(rows).fill(columns));
      }
    }
  });
});

describe('rows and columns of a table', () => {
  /** Each row's columns, counting spans. */
  const widths = (shape: TableShape): number[] => shape.rows.map((row) => row.cells.reduce((sum, cell) => sum + cell.span, 0));
  /** The start of the cell at `column` in row `r`, or -1. */
  const cellStart = (shape: TableShape, r: number, column: number): number => {
    let at = 0;
    for (const cell of shape.rows[r]?.cells ?? []) {
      if (at === column && cell.span === 1) return cell.from;
      at += cell.span;
    }
    return -1;
  };
  const PRESSES = {
    rowAbove: (t: string, f: number) => addRow(t, f, f, 'above'),
    rowBelow: (t: string, f: number) => addRow(t, f, f, 'below'),
    columnLeft: (t: string, f: number) => addColumn(t, f, f, 'left'),
    columnRight: (t: string, f: number) => addColumn(t, f, f, 'right'),
    deleteRow: (t: string, f: number) => deleteRow(t, f, f),
    deleteColumn: (t: string, f: number) => deleteColumn(t, f, f),
  };

  it.each(bodies.map((body) => [body.name, body] as const))('%s', (_, body) => {
    // Its own tables, and one put in after its first words.
    const made = insertTable(body.text, body.start + 1, body.start + 1, 3, 3, 'article', 'tab:table-1');
    const texts = [body.text, ...('declined' in made ? [] : [apply(body.text, made)])];
    for (const text of texts) {
      for (const found of text.matchAll(/\\begin\{(?:tabular\*?|tabularx|longtable|xltabular)\}/g)) {
        const inside = text.indexOf('\n', found.index) + 1;
        const shape = tableAt(text, inside, inside);
        if (!shape) continue;
        const even = new Set(widths(shape)).size === 1;
        for (const [r, row] of shape.rows.entries()) {
          for (const cell of row.cells) {
            const where = JSON.stringify(`${text.slice(Math.max(0, cell.from - 40), cell.from)}‸${text.slice(cell.from, cell.from + 40)}`);
            for (const [name, press] of Object.entries(PRESSES)) {
              const edit = press(text, cell.from);
              if ('declined' in edit) continue;
              const after = apply(text, edit);
              const changed = tableAt(after, edit.anchor, edit.anchor);
              expect(changed, `${name} ${where}`).not.toBeNull();
              if (even) expect(new Set(widths(changed!)).size, `${name} ${where}`).toBe(1);
              // Add, then delete what was added, gives the text back.
              let undo: Edit | Declined | null = null;
              if (name === 'rowAbove' || (name === 'rowBelow' && /\\\\\s*(%.*)?$/.test(text.slice(row.from, row.to)))) {
                undo = deleteRow(after, edit.anchor, edit.anchor);
              } else if (name === 'columnLeft' || name === 'columnRight') {
                const column = row.cells.slice(0, row.cells.indexOf(cell)).reduce((sum, one) => sum + one.span, 0);
                const added = name === 'columnLeft' ? column : column + 1;
                const start = cellStart(changed!, changed!.row, added);
                if (start >= 0) undo = deleteColumn(after, start, start);
              }
              if (undo) expect('declined' in undo ? undo.declined : apply(after, undo), `${name} then delete ${where}`).toBe(text);
            }
          }
          if (r > 12) break; // a long table's later rows add nothing
        }
      }
    }
  });
});
