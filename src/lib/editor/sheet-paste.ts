// A range pasted from a spreadsheet (S19.11): LibreOffice Calc, Excel or Google Sheets. Its text is read, cells
// split by tabs and rows by line breaks, and it becomes a table after the paragraph, or rows of the table the
// cursor is in.

import type { EditorView } from '@codemirror/view';
import { isFromSpreadsheet } from './word-paste';

/** Over this, a range is pasted as text: a page cannot show it as a table. */
export const SHEET_LIMITS = { rows: 200, columns: 20 } as const;

/**
 * The cells of tab-separated text, every row as wide as the widest. A cell in quotes may hold a tab, a line
 * break (which becomes a space) and a doubled quote. `null` for one cell, or for text with no tab.
 */
export function cellsOf(text: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const endRow = (): void => {
    rows.push(row);
    row = [];
  };
  while (i < text.length) {
    let cell = '';
    const quoted = text[i] === '"' ? quotedCell(text, i) : null;
    if (quoted) {
      cell = quoted.cell;
      i = quoted.end;
    }
    while (i < text.length && text[i] !== '\t' && text[i] !== '\n' && text[i] !== '\r') cell += text[i++];
    row.push(cell.replace(/\r\n?|\n/g, ' ').trim());
    if (text[i] === '\t') {
      i++;
      if (i === text.length) row.push('');
    } else {
      if (text[i] === '\r' && text[i + 1] === '\n') i++;
      i++;
      endRow();
    }
  }
  if (row.length > 0) endRow(); // text that ends in a tab
  // Empty rows at the end were selected past the data, or are a last line break.
  while (rows.length > 0 && rows[rows.length - 1]!.every((cell) => cell === '')) rows.pop();
  const width = Math.max(0, ...rows.map((each) => each.length));
  if (width < 2) return null;
  return rows.map((each) => [...each, ...Array<string>(width - each.length).fill('')]);
}

/**
 * The cell in quotes that starts at `at`, and where it ends. A spreadsheet quotes a whole cell, so the closing
 * quote is followed by a tab, a line break or the end; a cell that only begins with a quote (`"Best" seller`)
 * is not quoted, and `null` keeps it as it is.
 */
function quotedCell(text: string, at: number): { cell: string; end: number } | null {
  let cell = '';
  let i = at + 1;
  while (i < text.length) {
    if (text[i] === '"') {
      if (text[i + 1] === '"') {
        cell += '"';
        i += 2;
        continue;
      }
      const next = text[i + 1];
      return next === undefined || next === '\t' || next === '\n' || next === '\r' ? { cell, end: i + 1 } : null;
    }
    cell += text[i++];
  }
  return null; // never closed
}

/** A number as a spreadsheet shows one: a sign, digits in groups of three or not, a decimal part, a percent. */
const NUMBER = /^[-+−]?(?:\d{1,3}(?:[.,   ]\d{3})+|\d+)(?:[.,]\d+)?%?$/;

/** Whether every cell of `column` under the header is a number or empty, and one at least is a number. */
export function isNumberColumn(cells: readonly (readonly string[])[], column: number): boolean {
  const below = cells
    .slice(1)
    .map((row) => (row[column] ?? '').trim())
    .filter(Boolean);
  return below.length > 0 && below.every((cell) => NUMBER.test(cell));
}

/** What the editor asks of the window when cells are pasted. */
export interface SheetRequests {
  /** Writes them where the cursor is; `false` when they cannot go there, and the plain paste runs. */
  paste(cells: string[][], view: EditorView): boolean;
  /** Says that a range too big for a table was pasted as text. */
  tooBig(): void;
}

/** The paste handler: a spreadsheet's range of two cells or more, up to [`SHEET_LIMITS`]. */
export function sheetPasteHandler(requests: SheetRequests): (event: ClipboardEvent, view: EditorView) => boolean {
  return (event, view) => {
    const data = event.clipboardData;
    if (!data || view.state.readOnly || !isFromSpreadsheet(data.getData('text/html'))) return false;
    const cells = cellsOf(data.getData('text/plain'));
    if (!cells) return false;
    if (cells.length > SHEET_LIMITS.rows || cells[0]!.length > SHEET_LIMITS.columns) {
      requests.tooBig();
      return false;
    }
    if (!requests.paste(cells, view)) return false;
    event.preventDefault();
    return true;
  };
}
