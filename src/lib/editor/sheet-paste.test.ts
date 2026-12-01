import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import { applied } from './format/inline';
import { mark, read } from './format/marks';
import { pasteCells, rowsFromCells, tableFromCells } from './format/table';
import { cellsOf, isNumberColumn, sheetPasteHandler, SHEET_LIMITS } from './sheet-paste';
import { isFromSpreadsheet, isFromWordProcessor } from './word-paste';

const CLIPBOARD = 'fixtures/clipboard';
const fixture = (name: string): string => readFileSync(join(CLIPBOARD, name), 'utf8');
const SHEETS = ['calc', 'excel', 'sheets'];

describe('what was copied in a spreadsheet', () => {
  it.each(SHEETS)('%s is a spreadsheet, and not a word processor', (name) => {
    expect(isFromSpreadsheet(fixture(`${name}.html`))).toBe(true);
    expect(isFromWordProcessor(fixture(`${name}.html`))).toBe(false);
  });

  it.each([
    // WebKit (Linux, macOS) takes the head away from what another program put on the clipboard.
    ['LibreOffice Calc, as WebKit gives it', '<table cellspacing="0" border="0" style="font-family: x;"><tr><td>a</td></tr></table>'],
    ['Excel, as WebKit gives it', '<table border="0" cellpadding="0"><tr><td class="xl65" style="height: 15pt;">a</td></tr></table>'],
    ['Google Sheets, as WebKit gives it', '<table data-sheets-root="1"><tbody><tr><td data-sheets-value="{&quot;1&quot;:2}">a</td></tr></tbody></table>'],
  ])('%s', (_name, html) => {
    expect(isFromSpreadsheet(html)).toBe(true);
  });

  it('none of the word processors is one, nor a web page with a table', () => {
    const words = [
      '<html xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta name=ProgId content=Word.Document></head><body><p class=MsoNormal>x</p>',
      '<html><head><meta name="generator" content="LibreOffice 24.2.7.2 (Linux)"/><style>p { line-height: 115% }</style></head><body><p>x</p>',
      '<meta charset="utf-8"><b id="docs-internal-guid-1b2c3d4e"><p dir="ltr">x</p></b>',
      '<meta charset="utf-8"><table class="wikitable"><tr><td>a</td><td>b</td></tr></table>',
      '',
    ];
    for (const html of words) expect(isFromSpreadsheet(html), html).toBe(false);
  });
});

describe('the cells of what was copied', () => {
  it('CRLF, a last empty line, a quoted cell with a tab and a line break', () => {
    expect(cellsOf('a\tb\r\n"x\ty\nz"\t2\r\n')).toEqual([
      ['a', 'b'],
      ['x\ty z', '2'],
    ]);
  });

  it('empty rows at the end are left out; one between rows is kept', () => {
    expect(cellsOf('a\tb\n\n')).toEqual([['a', 'b']]);
    expect(cellsOf('a\tb\r\n\t\r\n')).toEqual([['a', 'b']]);
    expect(cellsOf('a\tb\n\t\nc\td\n')).toEqual([['a', 'b'], ['', ''], ['c', 'd']]);
  });

  it('a quote doubled in a quoted cell is one quote; a quote inside a cell is kept', () => {
    expect(cellsOf('"say ""hi"""\t5 " high\n')).toEqual([['say "hi"', '5 " high']]);
  });

  it('a cell that only begins with a quote keeps its quote and does not take in the rows after it (S19 review)', () => {
    expect(cellsOf('"Best" seller\t5\nOther\t6\n')).toEqual([
      ['"Best" seller', '5'],
      ['Other', '6'],
    ]);
    expect(cellsOf('"open\t1\nb\t2\n')).toEqual([
      ['"open', '1'],
      ['b', '2'],
    ]);
  });

  it('one cell, or text with no tab, is not a table', () => {
    expect(cellsOf('42')).toBeNull();
    expect(cellsOf('42\n')).toBeNull();
    expect(cellsOf('one line\nanother line')).toBeNull();
    expect(cellsOf('')).toBeNull();
  });

  it('cells are trimmed, and a tab at the very end makes an empty cell', () => {
    expect(cellsOf(' a \t b\n')).toEqual([['a', 'b']]);
    expect(cellsOf('a\t')).toEqual([['a', '']]);
  });

  it('one column of several rows is one', () => {
    expect(cellsOf('a\t\nb\t\n')).toEqual([['a', ''], ['b', '']]);
  });

  it('ragged rows are padded with empty cells', () => {
    expect(cellsOf('a\tb\tc\nd\ne\tf')).toEqual([
      ['a', 'b', 'c'],
      ['d', '', ''],
      ['e', 'f', ''],
    ]);
  });

  it.each(SHEETS)('%s: 4 rows of 3', (name) => {
    expect(cellsOf(fixture(`${name}.txt`))).toEqual([
      ['Month', 'Rain (mm)', 'Share'],
      ['January', '1,5', '50%'],
      ['February', '12', '30%'],
      ['March (late)', '7', '20%'],
    ]);
  });
});

describe('a column of numbers', () => {
  const column = (...below: string[]) => isNumberColumn([['Head'], ...below.map((cell) => [cell])], 0);

  it.each([['1,5'], ['-3.2'], ['12%'], ['1.234,5'], ['1,234.5'], ['−7'], ['1 234'], ['+4']])('%s is a number', (cell) => {
    expect(column(cell, '2')).toBe(true);
  });

  it('an empty cell is no matter, but a column all empty is no number column', () => {
    expect(column('', '3')).toBe(true);
    expect(column('', '')).toBe(false);
  });

  it.each([['#VALUE!'], ['1,5 kg'], ['N/A'], ['12:30'], ['2024-01-05'], ['abc']])('%s is not', (cell) => {
    expect(column(cell, '2')).toBe(false);
  });

  it('the header is not counted, and one row has no column of numbers', () => {
    expect(isNumberColumn([['1'], ['2']], 0)).toBe(true);
    expect(isNumberColumn([['Year'], ['x']], 0)).toBe(false);
    expect(isNumberColumn([['1']], 0)).toBe(false);
  });
});

describe('a table made of cells', () => {
  const cells = [
    ['Month', 'Rain (mm)', 'Share'],
    ['January', '1,5', '50%'],
    ['R&D_x', '12', '30%'],
  ];

  it('number columns are r, the others X; the first row is the header', () => {
    expect(tableFromCells(cells, 'article', 'tab:table-1')).toBe(
      [
        '\\begin{table}[htbp]',
        '  \\centering',
        '  \\caption{}',
        '  \\label{tab:table-1}',
        '  \\begin{tabularx}{\\linewidth}{Xrr}',
        '    \\toprule',
        '    Month & Rain (mm) & Share \\\\',
        '    \\midrule',
        '    January & 1,5 & 50\\% \\\\',
        '    R\\&D\\_x & 12 & 30\\% \\\\',
        '    \\bottomrule',
        '  \\end{tabularx}',
        '\\end{table}',
      ].join('\n'),
    );
  });

  it('with no X column, a plain tabular', () => {
    const made = tableFromCells([['1', '2'], ['3', '4']], 'article', 'tab:table-1');
    expect(made).toContain('  \\begin{tabular}{rr}\n');
    expect(made).toContain('  \\end{tabular}\n\\end{table}');
  });

  it('over 40 rows it breaks across pages: xltabular, or longtable with no X column', () => {
    const many = (row: (n: number) => string[]) => Array.from({ length: 42 }, (_, n) => row(n));
    expect(tableFromCells(many((n) => [`r${n}`, `${n}`]), 'report', 'tab:t')).toMatch(/^\\begin\{xltabular\}\{\\linewidth\}\{Xr\}\n {2}\\caption\{\}\n {2}\\label\{tab:t\} \\\\\n/);
    expect(tableFromCells(many((n) => [`${n}`, `${n}`]), 'report', 'tab:t')).toMatch(/^\\begin\{longtable\}\{rr\}\n[\s\S]*\\endhead\n[\s\S]*\\end\{longtable\}$/);
    expect(tableFromCells(many((n) => [`r${n}`, `${n}`]), 'beamer', 'tab:t')).toMatch(/^\\begin\{table\}/);
  });

  it('in a letter or a CV, the tabular alone, centred', () => {
    expect(tableFromCells(cells, 'letter', 'tab:t')).toMatch(/^\\begin\{center\}\n {2}\\begin\{tabularx\}\{\\linewidth\}\{Xrr\}\n[\s\S]*\\end\{center\}$/);
  });

  it('the signs are written as LaTeX needs them', () => {
    expect(rowsFromCells([['R&D', '50%']], '')).toBe('R\\&D & 50\\% \\\\');
    expect(rowsFromCells([['a', 'b'], ['c', '$5']], '  ')).toBe('  a & b \\\\\n  c & \\$5 \\\\');
    // `\\` would take the `[` for its own.
    expect(rowsFromCells([['a', 'b'], ['[1]', 'c']])).toBe('a & b \\\\\n{}[1] & c \\\\');
  });
});

describe('cells pasted', () => {
  const pasted = (marked: string, cells: string[][]): string => {
    const { text, from, to } = read(marked);
    const edit = pasteCells(text, from, to, cells, 'article', 'tab:table-1');
    if ('declined' in edit) return edit.declined;
    return mark({ text: applied(text, edit.changes), from: edit.anchor, to: edit.head });
  };

  it('in prose: a table after the paragraph, the cursor in its caption', () => {
    const made = pasted('Some‸ words.\n\nMore.', [['a', 'b'], ['1', '2']]);
    expect(made).toMatch(/^Some words\.\n\n\\begin\{table\}\[htbp\]\n {2}\\centering\n {2}\\caption\{‸\}/);
    expect(made).toMatch(/\\end\{table\}\n\nMore\.$/);
  });

  it('inside a table the rows go after the cursor row, at its indent, the cursor after them', () => {
    const table = '\\begin{tabular}{ll}\n  a & b \\\\\n  c‸ & d \\\\\n  e & f \\\\\n\\end{tabular}';
    expect(pasted(table, [['1', '2'], ['3', '4%']])).toBe('\\begin{tabular}{ll}\n  a & b \\\\\n  c & d \\\\\n  1 & 2 \\\\\n  3 & 4\\% \\\\‸\n  e & f \\\\\n\\end{tabular}');
  });

  it('after a last row with no \\\\, and on a rule: after that line', () => {
    expect(pasted('\\begin{tabular}{ll}\na & b‸\n\\end{tabular}', [['1', '2']])).toBe('\\begin{tabular}{ll}\na & b \\\\\n1 & 2 \\\\‸\n\\end{tabular}');
    expect(pasted('\\begin{tabular}{ll}\n\\toprule‸\na & b \\\\\n\\end{tabular}', [['1', '2']])).toBe('\\begin{tabular}{ll}\n\\toprule\n1 & 2 \\\\‸\na & b \\\\\n\\end{tabular}');
  });

  it('with the cursor inside a rule, after its line, at its indent', () => {
    expect(pasted('\\begin{tabular}{ll}\n  \\mid‸rule\n  a & b \\\\\n\\end{tabular}', [['1', '2']])).toBe(
      '\\begin{tabular}{ll}\n  \\midrule\n  1 & 2 \\\\‸\n  a & b \\\\\n\\end{tabular}',
    );
  });

  it('on the \\end line, under the last rule, or in a long table\'s caption: still among the rows', () => {
    expect(pasted('\\begin{tabular}{ll}\n  a & b \\\\\n  c & d \\\\\n‸\\end{tabular}', [['1', '2']])).toBe(
      '\\begin{tabular}{ll}\n  a & b \\\\\n  c & d \\\\\n  1 & 2 \\\\‸\n\\end{tabular}',
    );
    expect(pasted('\\begin{tabular}{ll}\n  a & b \\\\\n  \\bottom‸rule\n\\end{tabular}', [['1', '2']])).toBe(
      '\\begin{tabular}{ll}\n  a & b \\\\\n  1 & 2 \\\\‸\n  \\bottomrule\n\\end{tabular}',
    );
    const long = '\\begin{longtable}{ll}\n  \\caption{C‸}\n  \\label{tab:a} \\\\\n  \\toprule\n  A & B \\\\\n  \\bottomrule\n\\end{longtable}';
    expect(pasted(long, [['1', '2']])).toBe(
      '\\begin{longtable}{ll}\n  \\caption{C}\n  \\label{tab:a} \\\\\n  \\toprule\n  1 & 2 \\\\‸\n  A & B \\\\\n  \\bottomrule\n\\end{longtable}',
    );
  });

  it('in a table with no rows yet, or whose rows share the \\begin line: inside it', () => {
    expect(pasted('\\begin{longtable}{ll}\n\\caption{C‸}\n\\label{x} \\\\\n\\toprule A & B \\\\\n\\end{longtable}', [['1', '2']])).toBe(
      '\\begin{longtable}{ll}\n\\caption{C}\n\\label{x} \\\\\n\\toprule 1 & 2 \\\\‸\nA & B \\\\\n\\end{longtable}',
    );
    expect(pasted('\\begin{tabular}{ll}\n‸\\end{tabular}', [['1', '2']])).toBe('\\begin{tabular}{ll}\n1 & 2 \\\\‸\n\\end{tabular}');
    expect(pasted('\\begin{tabular}{ll}‸\\end{tabular}', [['1', '2']])).toBe('\\begin{tabular}{ll}\n1 & 2 \\\\‸\n\\end{tabular}');
    expect(pasted('\\begin{longtable}{ll}\\caption{C‸} \\\\ a & b \\\\\n\\end{longtable}', [['1', '2']])).toBe(
      '\\begin{longtable}{ll}\\caption{C} \\\\ a & b \\\\\n1 & 2 \\\\‸\n\\end{longtable}',
    );
  });

  it('inside a table with another number of columns: columnsDiffer', () => {
    expect(pasted('\\begin{tabular}{lll}\na‸ & b & c \\\\\n\\end{tabular}', [['1', '2']])).toBe('columnsDiffer');
  });

  it.each([
    ['a formula', '$x‸$', 'formula'],
    ['a caption', '\\caption{x‸}', 'notHere'],
    ['verbatim', '\\begin{verbatim}\nx‸\n\\end{verbatim}', 'verbatim'],
    ['the settings', '\\documentclass{article}\nx‸\n\\begin{document}\n\\end{document}', 'settings'],
  ])('in %s it is declined', (_name, marked, reason) => {
    expect(pasted(marked, [['1', '2']])).toBe(reason);
  });
});

describe('the paste handler', () => {
  const event = (text: string, html: string) => {
    const data = { getData: (type: string) => (type === 'text/plain' ? text : type === 'text/html' ? html : '') };
    return { clipboardData: data, preventDefault: vi.fn() } as unknown as ClipboardEvent & { preventDefault: ReturnType<typeof vi.fn> };
  };
  const view = { state: EditorState.create({ doc: 'x' }) } as unknown as EditorView;

  it('takes cells from a spreadsheet, and stops the plain paste when they were written', () => {
    const paste = vi.fn(() => true);
    const handled = sheetPasteHandler({ paste, tooBig: vi.fn() });
    const pasting = event(fixture('calc.txt'), fixture('calc.html'));
    expect(handled(pasting, view)).toBe(true);
    expect(pasting.preventDefault).toHaveBeenCalled();
    expect(paste).toHaveBeenCalledWith(cellsOf(fixture('calc.txt')), view);
  });

  it('lets the plain paste run when nothing was written', () => {
    const handled = sheetPasteHandler({ paste: () => false, tooBig: vi.fn() });
    const pasting = event(fixture('excel.txt'), fixture('excel.html'));
    expect(handled(pasting, view)).toBe(false);
    expect(pasting.preventDefault).not.toHaveBeenCalled();
  });

  it('leaves alone what is not from a spreadsheet, or one cell of one', () => {
    const paste = vi.fn(() => true);
    const handled = sheetPasteHandler({ paste, tooBig: vi.fn() });
    expect(handled(event('a\tb', '<p>a b</p>'), view)).toBe(false);
    expect(handled(event('42', fixture('sheets.html')), view)).toBe(false);
    expect(paste).not.toHaveBeenCalled();
  });

  it(`over ${SHEET_LIMITS.rows} rows or ${SHEET_LIMITS.columns} columns: the plain paste, and a sentence`, () => {
    const paste = vi.fn(() => true);
    const tooBig = vi.fn();
    const handled = sheetPasteHandler({ paste, tooBig });
    const html = fixture('calc.html');
    expect(handled(event('a\tb\n'.repeat(SHEET_LIMITS.rows + 1), html), view)).toBe(false);
    expect(handled(event(`${'a\t'.repeat(SHEET_LIMITS.columns)}b`, html), view)).toBe(false);
    expect(tooBig).toHaveBeenCalledTimes(2);
    expect(handled(event('a\tb\n'.repeat(SHEET_LIMITS.rows), html), view)).toBe(true);
    expect(paste).toHaveBeenCalledTimes(1);
  });
});

it('every fixture of the clipboard is a text and an HTML of one spreadsheet', () => {
  const names = readdirSync(CLIPBOARD).filter((name) => !name.endsWith('.md'));
  expect(names.sort()).toEqual(SHEETS.flatMap((name) => [`${name}.html`, `${name}.txt`]).sort());
});
