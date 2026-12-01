// Tables (S19.9): what the reader learns of one (its rows, cells, spans and column list), and a new one put in
// after the paragraph, as *Table* writes it.

import type { Family } from './heading';
import type { Change, Declined, Edit } from './inline';
import { afterParagraph, whyNoFigureHere } from './picture';
import { enclosing, tree, type Node } from './reader';
import { isNumberColumn } from '../sheet-paste';
import { escapeText } from '../word-paste';

export type TableEnv = 'tabular' | 'tabular*' | 'tabularx' | 'longtable' | 'xltabular';

const TABLES: ReadonlySet<string> = new Set<TableEnv>(['tabular', 'tabular*', 'tabularx', 'longtable', 'xltabular']);

/** Lines across a table, which belong to no row. */
const RULES: ReadonlySet<string> = new Set([
  'toprule', 'midrule', 'bottomrule', 'hline', 'cline', 'cmidrule', 'specialrule', 'morecmidrules', 'addlinespace',
  'arrayrulecolor', 'hhline', 'noalign', 'endhead', 'endfirsthead', 'endfoot', 'endlastfoot',
]);

/** What must stand first in a row, before its first cell. */
const ROW_PREFIX: ReadonlySet<string> = new Set(['rowcolor']);

/** What ends a row as `\\` does. */
const isBreak = (n: Node): boolean => n.type === 'break' || (n.type === 'command' && n.name === 'tabularnewline');

export interface TableCell {
  from: number;
  to: number;
  /** How many columns it takes: a `\multicolumn{n}`'s n, else 1. */
  span: number;
}

export interface TableRow {
  from: number;
  /** Past its `\\`, and past spaces and a comment after it on its line. */
  to: number;
  cells: TableCell[];
}

export interface TableShape {
  env: TableEnv;
  /** One letter, or `p{…}`, per column; `null` for a column list the reader does not understand. */
  columns: string[] | null;
  spec: { from: number; to: number };
  /** Between the head and `\\end{…}`. */
  body: { from: number; to: number };
  rows: TableRow[];
  /** The row the cursor is in, or in the spaces before on its line; -1 on a rule or between rows. */
  row: number;
}

const MULTICOLUMN = /^\s*\\multicolumn\s*\{\s*(\d+)\s*\}/;

/** One column of a column list, and where it is written in it; the columns of one `*{n}{…}` share its place. */
interface Column {
  text: string;
  from: number;
  to: number;
  repeated: boolean;
}

/** The columns of a column list: `l c r X`, `p{…} m{…} b{…}`, `*{n}{…}`, and `|`, which is no column. */
function columnsOf(spec: string): Column[] | null {
  const out: Column[] = [];
  const group = (at: number): { inner: string; to: number } | null => {
    while (spec[at] === ' ') at++;
    if (spec[at] !== '{') return null;
    let depth = 0;
    for (let k = at; k < spec.length; k++) {
      if (spec[k] === '{') depth++;
      else if (spec[k] === '}' && --depth === 0) return { inner: spec.slice(at + 1, k), to: k + 1 };
    }
    return null;
  };
  for (let i = 0; i < spec.length; ) {
    const c = spec[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '|') i++;
    else if ('lcrX'.includes(c)) {
      out.push({ text: c, from: i, to: i + 1, repeated: false });
      i++;
    } else if ('pmb'.includes(c)) {
      const width = group(i + 1);
      if (!width) return null;
      out.push({ text: `${c}{${width.inner}}`, from: i, to: width.to, repeated: false });
      i = width.to;
    } else if (c === '*') {
      const times = group(i + 1);
      const what = times && group(times.to);
      const n = times ? Number(times.inner.trim()) : NaN;
      const inner = what ? columnsOf(what.inner) : null;
      if (!what || !inner || !Number.isInteger(n) || n < 1 || n > 100) return null;
      for (let k = 0; k < n; k++) for (const one of inner) out.push({ text: one.text, from: i, to: what.to, repeated: true });
      i = what.to;
    } else return null;
  }
  return out;
}

/** The last `{…}` of an environment's head after its `\begin{…}`: its column list. */
function specIn(text: string, head: { from: number; to: number }): { from: number; to: number } | null {
  const close = head.to - 1; // the reader ends a head at its last argument
  if (text[close] !== '}') return null;
  let depth = 0;
  for (let k = close; k >= head.from; k--) {
    if (text[k] === '}') depth++;
    else if (text[k] === '{' && --depth === 0) return { from: k + 1, to: close };
  }
  return null;
}

/** Where a row that ends at `at` really ends: past spaces and a comment, if nothing else follows on the line. */
function rowEnd(text: string, at: number): number {
  let k = at;
  while (text[k] === ' ' || text[k] === '\t') k++;
  if (text[k] === '%') {
    const line = text.indexOf('\n', k);
    return line < 0 ? text.length : line;
  }
  return k >= text.length || text[k] === '\n' ? k : at;
}

/** What a long table's first line holds, which is no row of it. */
const CAPTION: ReadonlySet<string> = new Set(['caption', 'label']);

function rowsOf(text: string, nodes: readonly Node[]): TableRow[] {
  const rows: TableRow[] = [];
  // `cellFrom` is -1 after a row's prefix (`\\rowcolor`), until its first cell begins.
  let row: { from: number; cells: TableCell[]; cellFrom: number; lastEnd: number; caption: boolean } | null = null;
  // After a rule, its arguments: `\\cmidrule(lr){2-3}`'s `(lr)` and `{2-3}` are no row.
  let ruleArguments = false;
  const cell = (from: number, to: number): TableCell => {
    const span = MULTICOLUMN.exec(text.slice(from, to));
    return { from, to, span: span ? Number(span[1]) : 1 };
  };
  const end = (to: number): void => {
    if (row && !row.caption) rows.push({ from: row.from, to, cells: row.cells });
    row = null;
  };
  for (const n of nodes) {
    const quiet = n.type === 'space' || n.type === 'blank' || n.type === 'comment';
    if (!row) {
      if (quiet) continue;
      if (n.type === 'command' && RULES.has(n.name ?? '')) {
        ruleArguments = true;
        continue;
      }
      if (ruleArguments && (n.type === 'group' || (n.type === 'text' && /^\([^()]*\)$/.test(text.slice(n.from, n.to))))) continue;
      ruleArguments = false;
      if (n.type === 'command' && ROW_PREFIX.has(n.name ?? '')) {
        row = { from: n.from, cells: [], cellFrom: -1, lastEnd: n.to, caption: false };
        continue;
      }
      row = { from: n.from, cells: [], cellFrom: n.from, lastEnd: n.from, caption: true };
    }
    if (row.cellFrom < 0 && !quiet) row.cellFrom = n.from;
    if (n.type === 'amp') {
      row.cells.push(cell(row.cellFrom, n.from));
      row.cellFrom = n.to;
    } else if (isBreak(n)) {
      row.cells.push(cell(row.cellFrom, n.from));
      end(rowEnd(text, n.to));
      continue;
    }
    if (!quiet) {
      row.lastEnd = n.to;
      if (!(n.type === 'command' && CAPTION.has(n.name ?? ''))) row.caption = false;
    }
  }
  const last = row as { cells: TableCell[]; cellFrom: number; lastEnd: number } | null;
  if (last) {
    if (last.cellFrom < 0) last.cellFrom = last.lastEnd;
    last.cells.push(cell(last.cellFrom, Math.max(last.cellFrom, last.lastEnd)));
    end(last.lastEnd);
  }
  return rows;
}

const SOME_TABLE = /\\begin\s*\{(?:tabular|longtable|xltabular)/;

/** How many columns a table has: its column list's, or else its widest row's. */
export function columnCount(shape: TableShape): number {
  if (shape.columns) return shape.columns.length;
  return Math.max(1, ...shape.rows.map((row) => row.cells.reduce((sum, cell) => sum + cell.span, 0)));
}

/** The table the selection is in: the innermost `tabular`, `tabularx`, `tabular*`, `longtable` or `xltabular`.
 * `null` outside one, or for one whose end is past what the reader holds. */
export function tableAt(text: string, from: number, to: number): TableShape | null {
  if (!SOME_TABLE.test(text)) return null; // most text has none: not read again for each move of the cursor
  const around = enclosing(tree(text), from, to);
  let env: Node | undefined;
  for (let k = around.length - 1; k >= 0 && !env; k--) {
    const n = around[k]!;
    if (n.type === 'env' && TABLES.has(`${n.name}${n.star ? '*' : ''}`)) env = n;
  }
  if (!env || env.open) return null;
  const body = env.parts[0]!;
  const spec = specIn(text, { from: text.indexOf('}', env.from) + 1, to: body.from });
  if (!spec) return null;
  const rows = rowsOf(text, body.nodes);
  return {
    env: `${env.name}${env.star ? '*' : ''}` as TableEnv,
    columns: columnsOf(text.slice(spec.from, spec.to))?.map((column) => column.text) ?? null,
    spec,
    body: { from: body.from, to: body.to },
    rows,
    row: rows.findIndex((row) => (row.from <= from || /^[ \t]*$/.test(text.slice(from, row.from))) && from <= row.to),
  };
}

/** `tab:table-1`, or the next number free. */
export function tableLabel(taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) if (!taken.has(`tab:table-${n}`)) return `tab:table-${n}`;
}

/** Over this many rows a table breaks across pages. */
export const LONG_TABLE = 40;

/** An empty row of `columns` cells, at `indent`. */
const emptyRow = (indent: string, columns: number): string => `${indent}${Array<string>(columns).fill('').join(' & ')} \\\\`;

/** The lines of a new table's body: the header row, a rule, the other rows. */
function body(indent: string, rows: readonly string[], long: boolean): string[] {
  const lines = [`${indent}\\toprule`, rows[0]!];
  if (rows.length > 1 || long) lines.push(`${indent}\\midrule`);
  if (long) lines.push(`${indent}\\endhead`);
  lines.push(...rows.slice(1), `${indent}\\bottomrule`);
  return lines;
}

const emptyRows = (indent: string, rows: number, columns: number): string[] => Array<string>(rows).fill(emptyRow(indent, columns));

/** A table around `rows` (their lines, written at `indent` for where they go): what *Table* writes and what a
 * pasted range becomes. `list` is the column list; with no `X` in it, a `tabular` (or a `longtable`), since
 * `tabularx` needs one. */
function tableAround(list: string, rows: (indent: string) => string[], family: Family, label: string, text: string, from: number, to: number, twoColumns = false): Edit {
  const wide = list.includes('X');
  const inner = wide ? `tabularx}{\\linewidth}{${list}` : `tabular}{${list}`;
  const innerEnd = wide ? 'tabularx' : 'tabular';
  if (family === 'letter' || family === 'moderncv') {
    const block = ['\\begin{center}', `  \\begin{${inner}}`, ...body('    ', rows('    '), false), `  \\end{${innerEnd}}`, '\\end{center}'];
    return afterParagraph(text, from, to, block.join('\n'), null);
  }
  const lines = rows('  ');
  // longtable and xltabular stop the build in two columns ("not in 1-column mode").
  if (lines.length > LONG_TABLE && family !== 'beamer' && !twoColumns) {
    const [open, end] = wide ? [`xltabular}{\\linewidth}{${list}`, 'xltabular'] : [`longtable}{${list}`, 'longtable'];
    const block = [`\\begin{${open}}`, '  \\caption{}', `  \\label{${label}} \\\\`, ...body('  ', lines, true), `\\end{${end}}`];
    return afterParagraph(text, from, to, block.join('\n'), '\\caption{');
  }
  const block = [
    '\\begin{table}[htbp]',
    '  \\centering',
    '  \\caption{}',
    `  \\label{${label}}`,
    `  \\begin{${inner}}`,
    ...body('    ', rows('    '), false),
    `  \\end{${innerEnd}}`,
    '\\end{table}',
  ];
  return afterParagraph(text, from, to, block.join('\n'), '\\caption{');
}

/**
 * A new table of `rows` × `columns` empty cells, the first row its header, after the paragraph the selection
 * ends in. The cursor lands in its caption. Over [`LONG_TABLE`] rows, an `xltabular` that breaks across pages;
 * in a letter or a CV, the `tabularx` alone, centred.
 */
export function insertTable(text: string, from: number, to: number, rows: number, columns: number, family: Family, label: string, twoColumns = false): Edit | Declined {
  const refused = whyNoFigureHere(text, from, to);
  if (refused) return { declined: refused };
  return tableAround('X'.repeat(columns), (indent) => emptyRows(indent, rows, columns), family, label, text, from, to, twoColumns);
}

/** Rows of cells as a table writes them, at `indent`; the signs written as LaTeX needs them. */
export function rowsFromCells(cells: readonly (readonly string[])[], indent = ''): string {
  return cells
    .map((row) => {
      const written = row.map(escapeText).join(' & ');
      // `\\` would take a `[` or `*` that begins the next row for its own.
      return `${indent}${/^[[*]/.test(written) ? '{}' : ''}${written} \\\\`;
    })
    .join('\n');
}

const columnList = (cells: readonly (readonly string[])[]): string => cells[0]!.map((_, k) => (isNumberColumn(cells, k) ? 'r' : 'X')).join('');

/** The table a pasted range becomes, as [`pasteCells`] writes it in prose; the first row its header. */
export function tableFromCells(cells: readonly (readonly string[])[], family: Family, label: string): string {
  const made = tableAround(columnList(cells), (indent) => cells.map((row) => rowsFromCells([row], indent)), family, label, '', 0, 0);
  return made.changes[0]!.insert;
}

/**
 * A pasted range: in prose, a table after the paragraph, as [`tableFromCells`]; inside a table, its rows after
 * the cursor's row (or the line the cursor is on, between rows), when they have as many cells as it has
 * columns. The cursor goes in the caption, or after the rows.
 */
export function pasteCells(text: string, from: number, to: number, cells: readonly (readonly string[])[], family: Family, label: string, twoColumns = false): Edit | Declined {
  const shape = tableAt(text, from, to);
  if (shape) {
    if (cells[0]!.length !== columnCount(shape)) return { declined: 'columnsDiffer' };
    const row = shape.rows[shape.row];
    let at: number;
    let indent: string;
    let ended = true;
    if (row) {
      at = row.to;
      indent = indentBefore(text, row.from) ?? '';
      ended = endsInBreak(text, row);
    } else {
      // Between rows: after the cursor's line. Never outside them: not after the last row's rules or on the
      // `\\end` line, nor before the first row's (a long table's caption is there).
      const lineEnd = text.indexOf('\n', from);
      at = lineEnd < 0 ? text.length : lineEnd;
      const lineStart = text.lastIndexOf('\n', from - 1) + 1;
      indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
      const first = shape.rows[0];
      const last = shape.rows[shape.rows.length - 1];
      if (last && at > last.to) {
        at = last.to;
        indent = rowIndent(text, last) ?? '';
        ended = endsInBreak(text, last);
      } else if (first && at < first.from) {
        const own = rowIndent(text, first);
        if (own === null) {
          const insert = `${rowsFromCells(cells)}\n`;
          return { changes: [{ from: first.from, to: first.from, insert }], anchor: first.from + insert.length - 1, head: first.from + insert.length - 1 };
        }
        at = text.lastIndexOf('\n', first.from - 1);
        indent = own;
      } else if (!first && at > shape.body.to) {
        const insert = `${text[shape.body.to - 1] === '\n' ? '' : '\n'}${rowsFromCells(cells, indent)}\n`;
        const end = shape.body.to + insert.length - 1;
        return { changes: [{ from: shape.body.to, to: shape.body.to, insert }], anchor: end, head: end };
      }
    }
    const insert = `${ended ? '' : ' \\\\'}\n${rowsFromCells(cells, indent)}`;
    return { changes: [{ from: at, to: at, insert }], anchor: at + insert.length, head: at + insert.length };
  }
  const refused = whyNoFigureHere(text, from, to);
  if (refused) return { declined: refused };
  return tableAround(columnList(cells), (indent) => cells.map((row) => rowsFromCells([row], indent)), family, label, text, from, to, twoColumns);
}

/** The grid of *Table*: rows 1 to 10, columns 1 to 8. */
export const GRID = { rows: 10, columns: 8 } as const;

/** The size the grid marks after `key`: arrows move by one, Home and End go to the row's ends. */
export function gridMove(at: { rows: number; columns: number }, key: string): { rows: number; columns: number } {
  const clamp = (n: number, most: number): number => Math.min(most, Math.max(1, n));
  switch (key) {
    case 'ArrowRight':
      return { ...at, columns: clamp(at.columns + 1, GRID.columns) };
    case 'ArrowLeft':
      return { ...at, columns: clamp(at.columns - 1, GRID.columns) };
    case 'ArrowDown':
      return { ...at, rows: clamp(at.rows + 1, GRID.rows) };
    case 'ArrowUp':
      return { ...at, rows: clamp(at.rows - 1, GRID.rows) };
    case 'Home':
      return { ...at, columns: 1 };
    case 'End':
      return { ...at, columns: GRID.columns };
    default:
      return at;
  }
}

/** The row and cell the selection starts in, and the column that cell begins at. */
function cellAt(text: string, from: number, to: number): { shape: TableShape; row: TableRow; cell: number; column: number } | null {
  const shape = tableAt(text, from, to);
  const row = shape && shape.rows[shape.row];
  if (!shape || !row) return null;
  let cell = row.cells.findIndex((one) => from <= one.to);
  if (cell < 0) cell = row.cells.length - 1;
  const column = row.cells.slice(0, cell).reduce((sum, one) => sum + one.span, 0);
  return { shape, row, cell, column };
}

/** The spaces a line starts with, when nothing else comes before `at` on it. */
function indentBefore(text: string, at: number): string | null {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const before = text.slice(start, at);
  return /^[ \t]*$/.test(before) ? before : null;
}

/** Where a row's text starts on its line, as the spaces before it; an empty first cell's one space is not
 * counted, as a new row has it of its own. `null` when something else comes first on the line. */
function rowIndent(text: string, row: TableRow): string | null {
  const before = indentBefore(text, row.from);
  const first = row.cells[0];
  if (before === null || !first || first.from !== first.to) return before;
  return /[ \t]$/.test(before) ? before.slice(0, -1) : before;
}

const endsInBreak = (text: string, row: TableRow): boolean => {
  const last = row.cells[row.cells.length - 1];
  return last !== undefined && (text.startsWith('\\\\', last.to) || text.startsWith('\\tabularnewline', last.to));
};

/** An empty row of `cells` cells, the cursor's place in it at its start. */
const newRow = (cells: number, ended: boolean): string => `${Array<string>(cells).fill('').join(' & ')} ${ended ? '\\\\' : ''}`;

/** A row of empty cells above or below the cursor's, as many as its columns; the cursor in its first cell. */
export function addRow(text: string, from: number, to: number, where: 'above' | 'below'): Edit | Declined {
  const at = cellAt(text, from, to);
  if (!at) return { declined: 'noTable' };
  const { row } = at;
  const cells = row.cells.reduce((sum, one) => sum + one.span, 0);
  const indent = rowIndent(text, row);
  if (where === 'above') {
    if (indent === null) {
      // Not alone on its line (after `\\hline`, say): the new row where it began, the row on the next line.
      const insert = `${newRow(cells, true)}\n`;
      return { changes: [{ from: row.from, to: row.from, insert }], anchor: row.from, head: row.from };
    }
    const start = text.lastIndexOf('\n', row.from - 1) + 1;
    const insert = `${indent}${newRow(cells, true)}\n`;
    return { changes: [{ from: start, to: start, insert }], anchor: start + indent.length, head: start + indent.length };
  }
  const ended = endsInBreak(text, row);
  const insert = `${ended ? '' : ' \\\\'}\n${indent ?? ''}${newRow(cells, ended)}`;
  const cursor = row.to + insert.length - newRow(cells, ended).length;
  return { changes: [{ from: row.to, to: row.to, insert }], anchor: cursor, head: cursor };
}

/** The row the cursor is in taken out, with its line when it has one to itself; the cursor at the start of the
 * row that takes its place, or of the one before when it was the last. */
export function deleteRow(text: string, from: number, to: number): Edit | Declined {
  const at = cellAt(text, from, to);
  if (!at) return { declined: 'noTable' };
  const { shape, row } = at;
  if (shape.rows.length < 2) return { declined: 'lastOne' };
  const own = indentBefore(text, row.from) !== null;
  const start = own ? text.lastIndexOf('\n', row.from - 1) + 1 : row.from;
  let end = row.to;
  if (own && text[end] === '\n') end++;
  else while (text[end] === ' ' || text[end] === '\t') end++;
  const index = shape.rows.indexOf(row);
  const next = shape.rows[index + 1];
  const cursor = next ? next.from - (end - start) : shape.rows[index - 1]!.from;
  return { changes: [{ from: start, to: end, insert: '' }], anchor: cursor, head: cursor };
}

/** Where a row is cut at column boundary `k`: the cell that starts there, `'end'` past its last, `'none'` when
 * it is shorter, or `null` when a merged cell crosses it. */
function boundary(row: TableRow, k: number): number | 'end' | 'none' | null {
  let column = 0;
  for (let i = 0; i < row.cells.length; i++) {
    if (column === k) return i;
    column += row.cells[i]!.span;
    if (column > k) return null;
  }
  return column === k ? 'end' : 'none';
}

/** The columns of the table at the selection, when they can be changed by button; else why not. */
function columnsHere(text: string, from: number, to: number): { at: NonNullable<ReturnType<typeof cellAt>>; list: Column[] } | Declined {
  const at = cellAt(text, from, to);
  if (!at) return { declined: 'noTable' };
  const list = columnsOf(text.slice(at.shape.spec.from, at.shape.spec.to));
  if (!list || at.column >= list.length) return { declined: 'tableByHand' }; // past the list: more cells than columns
  return { at, list };
}

/** An empty cell in every row left or right of the cursor's column, and a column in the list: `X` in a
 * `tabularx` or `xltabular`, `l` in the others. The cursor stays where it was. */
export function addColumn(text: string, from: number, to: number, where: 'left' | 'right'): Edit | Declined {
  const here = columnsHere(text, from, to);
  if ('declined' in here) return here;
  const { at, list } = here;
  const k = where === 'left' ? at.column : at.column + at.row.cells[at.cell]!.span;
  const before = list[k - 1];
  const after = list[k];
  if (before && after && before.repeated && after.repeated && before.from === after.from) return { declined: 'tableByHand' };
  const letter = at.shape.env === 'tabularx' || at.shape.env === 'xltabular' ? 'X' : 'l';
  const place = at.shape.spec.from + (before ? before.to : after!.from);
  const changes: Change[] = [{ from: place, to: place, insert: letter }];
  for (const row of at.shape.rows) {
    const cut = boundary(row, k);
    if (cut === null) return { declined: 'mergedCells' };
    if (cut === 'none') continue;
    if (cut === 'end') {
      const end = row.cells[row.cells.length - 1]!.to;
      changes.push({ from: end, to: end, insert: /\s/.test(text[end - 1] ?? '') ? '& ' : ' & ' });
    } else if (cut === 0) changes.push({ from: row.cells[0]!.from, to: row.cells[0]!.from, insert: '& ' });
    else changes.push({ from: row.cells[cut]!.from, to: row.cells[cut]!.from, insert: '  &' });
  }
  const moved = (pos: number): number =>
    changes.reduce((sum, change) => sum + (change.from < pos || (change.from === pos && where === 'left') ? change.insert.length : 0), pos);
  return { changes, anchor: moved(from), head: moved(to) };
}

/** The cursor's column taken out of every row and of the list; the cursor at the start of the cell that takes
 * its place, or of the one before when it was the last. */
export function deleteColumn(text: string, from: number, to: number): Edit | Declined {
  const here = columnsHere(text, from, to);
  if ('declined' in here) return here;
  const { at, list } = here;
  if (list.length < 2) return { declined: 'lastOne' };
  const column = list[at.column]!;
  if (column.repeated) return { declined: 'tableByHand' };
  const changes: Change[] = [{ from: at.shape.spec.from + column.from, to: at.shape.spec.from + column.to, insert: '' }];
  let cursor = from;
  for (const row of at.shape.rows) {
    const cut = boundary(row, at.column);
    if (cut === null || (typeof cut === 'number' && row.cells[cut]!.span > 1)) return { declined: 'mergedCells' };
    if (typeof cut !== 'number') continue;
    const cells = row.cells;
    const first = (cell: TableCell): number => cell.from + (/^\s*/.exec(text.slice(cell.from, cell.to))?.[0].length ?? 0);
    let change: Change;
    let landing: number;
    if (cut === 0 && cells.length === 1) {
      change = { from: cells[0]!.from, to: cells[0]!.to, insert: '' }; // a short row: its one cell emptied
      landing = cells[0]!.from;
    } else if (cut === cells.length - 1) {
      change = { from: cells[cut - 1]!.to, to: cells[cut]!.to, insert: '' };
      landing = first(cells[cut - 1]!);
    } else {
      const end = cut === 0 ? first(cells[1]!) : cells[cut + 1]!.from;
      change = { from: cells[cut]!.from, to: end, insert: '' };
      landing = first(cells[cut + 1]!);
    }
    changes.push(change);
    if (row === at.row) cursor = landing;
  }
  const removedBefore = (pos: number): number =>
    changes.reduce((sum, change) => sum + (change.to <= pos ? change.to - change.from : 0), 0);
  const placed = cursor - removedBefore(cursor);
  return { changes, anchor: placed, head: placed };
}
