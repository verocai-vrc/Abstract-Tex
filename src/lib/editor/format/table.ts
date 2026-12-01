// Tables (S19.9): what the reader learns of one (its rows, cells, spans and column list), and a new one put in
// after the paragraph, as *Table* writes it.

import type { Family } from './heading';
import type { Declined, Edit } from './inline';
import { afterParagraph, whyNoFigureHere } from './picture';
import { enclosing, tree, type Node } from './reader';

export type TableEnv = 'tabular' | 'tabular*' | 'tabularx' | 'longtable' | 'xltabular';

const TABLES: ReadonlySet<string> = new Set<TableEnv>(['tabular', 'tabular*', 'tabularx', 'longtable', 'xltabular']);

/** Lines across a table, which belong to no row. */
const RULES: ReadonlySet<string> = new Set(['toprule', 'midrule', 'bottomrule', 'hline', 'cline', 'cmidrule', 'addlinespace', 'endhead', 'endfirsthead', 'endfoot', 'endlastfoot']);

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
  rows: TableRow[];
  /** The row the cursor is in; -1 on a rule or between rows. */
  row: number;
}

const MULTICOLUMN = /^\s*\\multicolumn\s*\{\s*(\d+)\s*\}/;

/** The columns of a column list: `l c r X`, `p{…} m{…} b{…}`, `*{n}{…}`, and `|`, which is no column. */
function columnsOf(spec: string): string[] | null {
  const out: string[] = [];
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
      out.push(c);
      i++;
    } else if ('pmb'.includes(c)) {
      const width = group(i + 1);
      if (!width) return null;
      out.push(`${c}{${width.inner}}`);
      i = width.to;
    } else if (c === '*') {
      const times = group(i + 1);
      const what = times && group(times.to);
      const n = times ? Number(times.inner.trim()) : NaN;
      const inner = what ? columnsOf(what.inner) : null;
      if (!what || !inner || !Number.isInteger(n) || n < 1 || n > 100) return null;
      for (let k = 0; k < n; k++) out.push(...inner);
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
  let row: { from: number; cells: TableCell[]; cellFrom: number; lastEnd: number; caption: boolean } | null = null;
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
      if (quiet || (n.type === 'command' && RULES.has(n.name ?? ''))) continue;
      row = { from: n.from, cells: [], cellFrom: n.from, lastEnd: n.from, caption: true };
    }
    if (n.type === 'amp') {
      row.cells.push(cell(row.cellFrom, n.from));
      row.cellFrom = n.to;
    } else if (n.type === 'break') {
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
    columns: columnsOf(text.slice(spec.from, spec.to)),
    spec,
    rows,
    row: rows.findIndex((row) => row.from <= from && from <= row.to),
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

/** The rows of a new table: the header, a rule, the rest. */
function body(indent: string, rows: number, columns: number, long: boolean): string[] {
  const lines = [`${indent}\\toprule`, emptyRow(indent, columns)];
  if (rows > 1 || long) lines.push(`${indent}\\midrule`);
  if (long) lines.push(`${indent}\\endhead`);
  for (let k = 1; k < rows; k++) lines.push(emptyRow(indent, columns));
  lines.push(`${indent}\\bottomrule`);
  return lines;
}

/**
 * A new table of `rows` × `columns` empty cells, the first row its header, after the paragraph the selection
 * ends in. The cursor lands in its caption. Over [`LONG_TABLE`] rows, an `xltabular` that breaks across pages;
 * in a letter or a CV, the `tabularx` alone, centred.
 */
export function insertTable(text: string, from: number, to: number, rows: number, columns: number, family: Family, label: string): Edit | Declined {
  const refused = whyNoFigureHere(text, from, to);
  if (refused) return { declined: refused };
  const list = 'X'.repeat(columns);
  if (family === 'letter' || family === 'moderncv') {
    const block = [`\\begin{center}`, `  \\begin{tabularx}{\\linewidth}{${list}}`, ...body('    ', rows, columns, false), '  \\end{tabularx}', '\\end{center}'];
    return afterParagraph(text, from, to, block.join('\n'), null);
  }
  if (rows > LONG_TABLE && family !== 'beamer') {
    const block = [`\\begin{xltabular}{\\linewidth}{${list}}`, '  \\caption{}', `  \\label{${label}} \\\\`, ...body('  ', rows, columns, true), '\\end{xltabular}'];
    return afterParagraph(text, from, to, block.join('\n'), '\\caption{');
  }
  const block = [
    '\\begin{table}[htbp]',
    '  \\centering',
    '  \\caption{}',
    `  \\label{${label}}`,
    `  \\begin{tabularx}{\\linewidth}{${list}}`,
    ...body('    ', rows, columns, false),
    '  \\end{tabularx}',
    '\\end{table}',
  ];
  return afterParagraph(text, from, to, block.join('\n'), '\\caption{');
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
