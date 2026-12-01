import { describe, expect, it } from 'vitest';
import type { Family } from './heading';
import { applied } from './inline';
import { mark, read } from './marks';
import { addColumn, addRow, columnCount, deleteColumn, deleteRow, gridMove, insertTable, tableAt, tableLabel } from './table';

const table = (marked: string, rows: number, columns: number, family: Family = 'article', label = 'tab:table-1'): string => {
  const { text, from, to } = read(marked);
  const edit = insertTable(text, from, to, rows, columns, family, label);
  if ('declined' in edit) return edit.declined;
  return mark({ text: applied(text, edit.changes), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) });
};

describe('a new table', () => {
  it("3 × 2 is the design's table, cursor in the caption, label tab:table-1", () => {
    expect(table('Text.‸\n\nMore.', 3, 2)).toBe(
      'Text.\n\n\\begin{table}[htbp]\n  \\centering\n  \\caption{‸}\n  \\label{tab:table-1}\n' +
        '  \\begin{tabularx}{\\linewidth}{XX}\n    \\toprule\n     &  \\\\\n    \\midrule\n     &  \\\\\n     &  \\\\\n    \\bottomrule\n' +
        '  \\end{tabularx}\n\\end{table}\n\nMore.',
    );
  });

  it('one row is the header alone', () => {
    expect(table('A.‸', 1, 3)).toBe(
      'A.\n\n\\begin{table}[htbp]\n  \\centering\n  \\caption{‸}\n  \\label{tab:table-1}\n' +
        '  \\begin{tabularx}{\\linewidth}{XXX}\n    \\toprule\n     &  &  \\\\\n    \\bottomrule\n  \\end{tabularx}\n\\end{table}',
    );
  });

  it('41 rows break across pages, with no table around them', () => {
    const made = table('Text.‸\n\nMore.', 41, 2);
    expect(made).not.toContain('\\begin{table}');
    expect(made).toContain(
      'Text.\n\n\\begin{xltabular}{\\linewidth}{XX}\n  \\caption{‸}\n  \\label{tab:table-1} \\\\\n  \\toprule\n   &  \\\\\n  \\midrule\n  \\endhead\n   &  \\\\\n',
    );
    expect(made.match(/ &  \\\\/g)).toHaveLength(41);
    expect(made).toMatch(/ &  \\\\\n {2}\\bottomrule\n\\end\{xltabular\}\n\nMore\.$/);
  });

  it('in a letter and a CV, the tabularx alone in center', () => {
    for (const family of ['letter', 'moderncv'] as const) {
      expect(table('Dear‸ Ana,\n\nBye.', 2, 2, family)).toBe(
        'Dear Ana,\n\n\\begin{center}\n  \\begin{tabularx}{\\linewidth}{XX}\n    \\toprule\n     &  \\\\\n    \\midrule\n     &  \\\\\n' +
          '    \\bottomrule\n  \\end{tabularx}\n\\end{center}\n\n‸Bye.',
      );
      expect(table('Dear‸ Ana,', 50, 2, family)).toContain('\\begin{center}\n  \\begin{tabularx}');
    }
  });

  it('in slides it stays a table on its slide, however long', () => {
    expect(table('\\begin{frame}{A}\nWo‸rds.\n\\end{frame}', 45, 2, 'beamer')).toMatch(
      /^\\begin\{frame\}\{A\}\nWords\.\n\n\\begin\{table\}\[htbp\][\s\S]*\\end\{table\}\n\n\\end\{frame\}$/,
    );
  });

  it.each([
    ['inside a table', '\\begin{table}\nA‸\n\\end{table}', 'inFloat'],
    ['in a formula', '$a‸$', 'formula'],
    ['in a footnote', 'a\\footnote{b‸}', 'notHere'],
    ['in a caption', '\\caption{b‸}', 'notHere'],
    ['in verbatim', '\\begin{verbatim}\na‸\n\\end{verbatim}', 'verbatim'],
    ['in the settings', '\\documentclass{article}\nA‸\n\\begin{document}\n\\end{document}', 'settings'],
  ])('is declined %s', (_, marked, reason) => {
    expect(table(marked, 2, 2)).toBe(reason);
  });

  it('its label is the next tab:table-N free', () => {
    expect(tableLabel(new Set())).toBe('tab:table-1');
    expect(tableLabel(new Set(['tab:table-1', 'tab:table-3']))).toBe('tab:table-2');
  });
});

describe('a table read', () => {
  const shape = (body: string, spec = 'll', env = 'tabular') => {
    const text = `\\begin{${env}}${env === 'tabularx' ? '{\\linewidth}' : ''}{${spec}}\n${body}\n\\end{${env}}`;
    const at = text.indexOf('\n') + 1;
    return { text, found: tableAt(text, at, at) };
  };

  it.each([
    ['a & b \\\\ c & d', [[1, 1], [1, 1]]],
    ['\\multicolumn{2}{c}{x} \\\\ a & b', [[2], [1, 1]]],
    ['a & {b & c} \\\\[2pt] \\hline d & e % f & g', [[1, 1], [1, 1]]],
    ['a \\& b & c \\\\ \\makecell{d \\\\ e} & f', [[1, 1], [1, 1]]],
  ])('%s', (body, spans) => {
    const { found } = shape(body);
    expect(found!.rows.map((row) => row.cells.map((cell) => cell.span))).toEqual(spans);
  });

  it('rules belong to no row; a row runs past its \\\\ to its line end', () => {
    const { text, found } = shape('\\toprule\nA & B \\\\ % head\n\\midrule\nc & d \\\\\n\\bottomrule');
    expect(found!.rows.map((row) => text.slice(row.from, row.to))).toEqual(['A & B \\\\ % head', 'c & d \\\\']);
    expect(found!.rows[0]!.cells.map((cell) => text.slice(cell.from, cell.to))).toEqual(['A ', ' B ']);
  });

  it('knows its kind, its column list and the row the cursor is in', () => {
    const text = '\\begin{table}\n\\begin{tabularx}{\\linewidth}{|l|X r|}\na & b & c \\\\\nd & e & f\n\\end{tabularx}\n\\end{table}';
    const at = text.indexOf('e &');
    const found = tableAt(text, at, at)!;
    expect(found.env).toBe('tabularx');
    expect(found.columns).toEqual(['l', 'X', 'r']);
    expect(text.slice(found.spec.from, found.spec.to)).toBe('|l|X r|');
    expect(found.row).toBe(1);
  });

  it('reads p{…} and *{n}{…} columns', () => {
    expect(shape('a', 'p{3cm}*{2}{c}').found!.columns).toEqual(['p{3cm}', 'c', 'c']);
    expect(shape('a', 'X', 'tabularx').found!.columns).toEqual(['X']);
  });

  it('a \\newcolumntype column is not understood: columns null', () => {
    expect(shape('a & b', 'lY').found!.columns).toBeNull();
    expect(shape('a & b', '@{}ll@{}').found!.columns).toBeNull();
    expect(shape('a & b', '>{\\bfseries}ll').found!.columns).toBeNull();
  });

  it('is none outside a table, in an array, or past what the reader holds', () => {
    expect(tableAt('Words.', 2, 2)).toBeNull();
    const array = '$\\begin{array}{ll} a & b \\end{array}$';
    expect(tableAt(array, 20, 20)).toBeNull();
    const open = '\\begin{tabular}{ll}\na & b \\\\';
    expect(tableAt(open, 22, 22)).toBeNull();
  });

  it('a longtable, a tabular* and an xltabular are tables', () => {
    for (const [env, head] of [['longtable', '{ll}'], ['tabular*', '{\\linewidth}{ll}'], ['xltabular', '{\\linewidth}{XX}']] as const) {
      const text = `\\begin{${env}}${head}\na & b \\\\\n\\end{${env}}`;
      const found = tableAt(text, text.indexOf('a &'), text.indexOf('a &'));
      expect(found?.env, env).toBe(env);
      expect(found!.columns).toHaveLength(2);
    }
  });
});

describe('the grid', () => {
  it('moves by arrows within 10 × 8', () => {
    expect(gridMove({ rows: 1, columns: 1 }, 'ArrowRight')).toEqual({ rows: 1, columns: 2 });
    expect(gridMove({ rows: 1, columns: 1 }, 'ArrowDown')).toEqual({ rows: 2, columns: 1 });
    expect(gridMove({ rows: 1, columns: 1 }, 'ArrowLeft')).toEqual({ rows: 1, columns: 1 });
    expect(gridMove({ rows: 1, columns: 1 }, 'ArrowUp')).toEqual({ rows: 1, columns: 1 });
    expect(gridMove({ rows: 10, columns: 8 }, 'ArrowDown')).toEqual({ rows: 10, columns: 8 });
    expect(gridMove({ rows: 10, columns: 8 }, 'ArrowRight')).toEqual({ rows: 10, columns: 8 });
    expect(gridMove({ rows: 4, columns: 3 }, 'Home')).toEqual({ rows: 4, columns: 1 });
    expect(gridMove({ rows: 4, columns: 3 }, 'End')).toEqual({ rows: 4, columns: 8 });
    expect(gridMove({ rows: 4, columns: 3 }, 'x')).toEqual({ rows: 4, columns: 3 });
  });
});

describe('the columns a table has', () => {
  it('are its column list, or else its widest row', () => {
    const at = (text: string) => tableAt(text, text.indexOf('\na') + 1, text.indexOf('\na') + 1)!;
    expect(columnCount(at('\\begin{tabular}{lcr}\na & b\n\\end{tabular}'))).toBe(3);
    expect(columnCount(at('\\begin{tabular}{lY}\na & b & c \\\\ \\multicolumn{4}{c}{x}\n\\end{tabular}'))).toBe(4);
  });
});

describe('a long table in two columns', () => {
  it('is a table that does not break, as longtable cannot be in two columns', () => {
    const made = insertTable('Words.', 6, 6, 41, 2, 'article', 'tab:table-1', true);
    const text = 'declined' in made ? made.declined : made.changes[0]!.insert;
    expect(text).toContain('\\begin{table}[htbp]');
    expect(text).not.toContain('xltabular');
  });
});

describe('a long table', () => {
  it('has no row in its caption line', () => {
    const text = '\\begin{xltabular}{\\linewidth}{XX}\n  \\caption{Rain.}\n  \\label{tab:a} \\\\\n  \\toprule\n  a & b \\\\\n  \\midrule\n  \\endhead\n  c & d \\\\\n\\end{xltabular}';
    const found = tableAt(text, text.indexOf('c &'), text.indexOf('c &'))!;
    expect(found.rows.map((row) => text.slice(row.from, row.to))).toEqual(['a & b \\\\', 'c & d \\\\']);
    expect(found.row).toBe(1);
  });
});

describe('the edges of a table read', () => {
  const columns = (spec: string) => {
    const text = `\\begin{tabular}{${spec}}\na\n\\end{tabular}`;
    return tableAt(text, text.indexOf('\na') + 1, text.indexOf('\na') + 1)!.columns;
  };

  it('a p with no width, or a * that cannot be counted, is not understood', () => {
    expect(columns('p')).toBeNull();
    expect(columns('lp c')).toBeNull();
    for (const spec of ['*{0}{c}', '*{x}{c}', '*{101}{c}', '*{2}', '*{2}{Y}']) expect(columns(spec), spec).toBeNull();
    expect(columns('*{ 2 }{l|}')).toEqual(['l', 'l']);
  });

  it('a row runs past the spaces after its \\\\ when its line ends there, and stops at its \\\\ when another row follows', () => {
    const text = '\\begin{tabular}{ll}\na & b \\\\  \nc & d \\\\ e & f\n\\end{tabular}';
    const found = tableAt(text, text.indexOf('a &'), text.indexOf('a &'))!;
    expect(found.rows.map((row) => text.slice(row.from, row.to))).toEqual(['a & b \\\\  ', 'c & d \\\\', 'e & f']);
  });

  it('a table in a cell of another is the one the cursor is in', () => {
    const text = '\\begin{tabularx}{\\linewidth}{XX}\na & \\begin{tabular}{lll}x & y & z\\end{tabular} \\\\\n\\end{tabularx}';
    expect(tableAt(text, text.indexOf('y'), text.indexOf('y'))!.columns).toEqual(['l', 'l', 'l']);
    expect(tableAt(text, text.indexOf('a &'), text.indexOf('a &'))!.columns).toEqual(['X', 'X']);
  });

  it('a column list with the first row on its line', () => {
    const text = '\\begin{tabular}{lr}  a & b \\\\\n\\end{tabular}';
    expect(tableAt(text, text.indexOf('a &'), text.indexOf('a &'))!.columns).toEqual(['l', 'r']);
  });

  it('a tabular with no column list is none', () => {
    const text = '\\begin{tabular}\na & b\n\\end{tabular}';
    expect(tableAt(text, text.indexOf('a &'), text.indexOf('a &'))).toBeNull();
  });
});

describe('rows and columns by button', () => {
  /** `{spec}` then the rows, in a tabular; the spec is `ll` when the text gives none. */
  const inTable = (marked: string, env = 'tabular') => {
    const spec = marked.startsWith('{') ? '' : '{ll}\n';
    const head = env === 'tabularx' ? '{\\linewidth}' : '';
    return `\\begin{${env}}${head}${spec}${marked}\n\\end{${env}}`;
  };
  const outOf = (made: string, marked: string, env = 'tabular') => {
    const head = env === 'tabularx' ? '{\\linewidth}' : '';
    const inner = made.slice(`\\begin{${env}}${head}`.length, -`\n\\end{${env}}`.length);
    return marked.startsWith('{') ? inner : inner.replace(/^\{ll\}\n/, '');
  };
  const pressed = (press: Press, marked: string, env = 'tabular'): string => {
    const { text, from, to } = read(inTable(marked, env));
    const edit = press(text, from, to);
    if ('declined' in edit) return edit.declined;
    return outOf(mark({ text: applied(text, edit.changes), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) }), marked, env);
  };
  type Press = (text: string, from: number, to: number) => ReturnType<typeof deleteRow>;
  const PRESS: Record<string, Press> = {
    rowAbove: (t, f, o) => addRow(t, f, o, 'above'),
    rowBelow: (t, f, o) => addRow(t, f, o, 'below'),
    columnLeft: (t, f, o) => addColumn(t, f, o, 'left'),
    columnRight: (t, f, o) => addColumn(t, f, o, 'right'),
    deleteRow,
    deleteColumn,
  };

  it.each([
    ['rowBelow', 'a & b \\\\‸\nc & d \\\\', 'a & b \\\\\n‸ &  \\\\\nc & d \\\\'],
    ['rowAbove', 'a & b \\\\\n  c‸ & d \\\\', 'a & b \\\\\n  ‸ &  \\\\\n  c & d \\\\'],
    ['rowBelow', 'a & b \\\\\nc & d‸', 'a & b \\\\\nc & d \\\\\n‸ &  '],
    ['columnRight', '{ll}\na‸ & b \\\\\nc & d \\\\', '{lll}\na‸ &  & b \\\\\nc &  & d \\\\'],
    ['columnLeft', '{ll}\na‸ & b \\\\\nc & d \\\\', '{lll}\n& a‸ & b \\\\\n& c & d \\\\'],
    ['columnRight', '{|l|l|}\na & b‸ \\\\\nc & d \\\\', '{|l|ll|}\na & b‸ & \\\\\nc & d & \\\\'],
    ['deleteColumn', '{lll}\na & b‸ & c \\\\', '{ll}\na & ‸c \\\\'],
    ['deleteColumn', '{lll}\na & b & c‸ \\\\\nd & e & f \\\\', '{ll}\na & ‸b \\\\\nd & e \\\\'],
    ['deleteColumn', '{lll}\na‸ & b & c \\\\', '{ll}\n‸b & c \\\\'],
    ['deleteRow', 'a & b \\\\\nc‸ & d \\\\\ne & f \\\\', 'a & b \\\\\n‸e & f \\\\'],
    ['deleteRow', 'a & b \\\\\nc‸ & d \\\\', '‸a & b \\\\'],
  ])('%s: %s', (press, before, after) => {
    expect(pressed(PRESS[press]!, before)).toBe(after);
  });

  it('a new column is X in a tabularx', () => {
    expect(pressed(PRESS.columnRight!, '{XX}\na‸ & b \\\\', 'tabularx')).toBe('{XXX}\na‸ &  & b \\\\');
  });

  it('a new row beside a \\multicolumn row gets a cell for each column it spans', () => {
    expect(pressed(PRESS.rowBelow!, '{lll}\n\\multicolumn{2}{c}{x‸} & y \\\\', )).toBe('{lll}\n\\multicolumn{2}{c}{x} & y \\\\\n‸ &  &  \\\\');
  });

  it('a column crossed by \\multicolumn is declined: mergedCells', () => {
    const table = '{lll}\n\\multicolumn{2}{c}{x} & y \\\\\na & b‸ & c \\\\';
    expect(pressed(PRESS.deleteColumn!, table)).toBe('mergedCells');
    expect(pressed(PRESS.columnLeft!, table)).toBe('mergedCells');
    expect(pressed(PRESS.deleteColumn!, '{lll}\n\\multicolumn{2}{c}{x} & y \\\\\na‸ & b & c \\\\')).toBe('mergedCells');
    expect(pressed(PRESS.deleteColumn!, '{lll}\n\\multicolumn{2}{c}{x‸} & y \\\\')).toBe('mergedCells');
    // Beside a merged cell, a column goes beside all of it.
    expect(pressed(PRESS.columnRight!, '{lll}\n\\multicolumn{2}{c}{x‸} & y \\\\')).toBe('{llll}\n\\multicolumn{2}{c}{x‸} &  & y \\\\');
    expect(pressed(PRESS.columnLeft!, '{lll}\n\\multicolumn{2}{c}{x‸} & y \\\\')).toBe('{llll}\n& \\multicolumn{2}{c}{x‸} & y \\\\');
    // A boundary at the merged cell's edge is not crossed.
    expect(pressed(PRESS.columnRight!, table)).toBe('{llll}\n\\multicolumn{2}{c}{x} &  & y \\\\\na & b‸ &  & c \\\\');
  });

  it('a column list written by hand: columns are declined (tableByHand), rows are not', () => {
    expect(pressed(PRESS.columnRight!, '{lY}\na‸ & b \\\\')).toBe('tableByHand');
    expect(pressed(PRESS.deleteColumn!, '{@{}ll@{}}\na‸ & b \\\\')).toBe('tableByHand');
    expect(pressed(PRESS.columnRight!, '{*{2}{l}}\na‸ & b \\\\')).toBe('tableByHand');
    expect(pressed(PRESS.columnRight!, '{ll}\na & b & c‸ \\\\')).toBe('tableByHand');
    expect(pressed(PRESS.deleteColumn!, '{ll}\na & b & c‸ \\\\')).toBe('tableByHand');
    expect(pressed(PRESS.rowBelow!, '{lY}\na‸ & b \\\\')).toBe('{lY}\na & b \\\\\n‸ &  \\\\');
  });

  it('rows made from rows stay at their indent: an empty first cell is no step in', () => {
    const table = '{lll}\n    &  &  \\\\‸';
    const once = pressed(PRESS.rowBelow!, table);
    expect(once).toBe('{lll}\n    &  &  \\\\\n   ‸ &  &  \\\\');
    expect(pressed(PRESS.rowBelow!, once)).toBe('{lll}\n    &  &  \\\\\n    &  &  \\\\\n   ‸ &  &  \\\\');
    expect(pressed(PRESS.rowAbove!, '{ll}\n    &  \\\\\n    a‸ & b \\\\')).toBe('{ll}\n    &  \\\\\n    ‸ &  \\\\\n    a & b \\\\');
    expect(pressed(PRESS.rowAbove!, '{ll}\n     ‸&  \\\\')).toBe('{ll}\n    ‸ &  \\\\\n     &  \\\\');
  });

  it('a rule with arguments, \\specialrule, \\rowcolor and \\tabularnewline are understood (S19 review)', () => {
    const ruled = '{lll}\na & b & c \\\\\n\\cmidrule(lr){2-3}\nd‸ & e & f \\\\';
    expect(pressed(PRESS.columnLeft!, ruled)).toBe('{llll}\n& a & b & c \\\\\n\\cmidrule(lr){2-3}\n& d‸ & e & f \\\\');
    expect(pressed(PRESS.rowAbove!, ruled)).toBe('{lll}\na & b & c \\\\\n\\cmidrule(lr){2-3}\n‸ &  &  \\\\\nd & e & f \\\\');
    expect(pressed(PRESS.deleteRow!, ruled)).toBe('{lll}\n‸a & b & c \\\\\n\\cmidrule(lr){2-3}');
    expect(pressed(PRESS.columnRight!, '{ll}\na‸ & b \\\\\n\\specialrule{1pt}{2pt}{2pt}\nc & d \\\\')).toBe(
      '{lll}\na‸ &  & b \\\\\n\\specialrule{1pt}{2pt}{2pt}\nc &  & d \\\\',
    );
    expect(pressed(PRESS.columnLeft!, '{ll}\n\\rowcolor{gray} a‸ & b \\\\')).toBe('{lll}\n\\rowcolor{gray} & a‸ & b \\\\');
    expect(pressed(PRESS.deleteColumn!, '{ll}\n\\rowcolor{gray} a‸ & b \\\\')).toBe('{l}\n\\rowcolor{gray} ‸b \\\\');
    const lyx = '{ll}\na‸ & b \\tabularnewline\nc & d \\tabularnewline';
    expect(pressed(PRESS.columnRight!, lyx)).toBe('{lll}\na‸ &  & b \\tabularnewline\nc &  & d \\tabularnewline');
    expect(pressed(PRESS.rowBelow!, lyx)).toBe('{ll}\na & b \\tabularnewline\n‸ &  \\\\\nc & d \\tabularnewline');
  });

  it('the only row or column is not deleted: lastOne', () => {
    expect(pressed(PRESS.deleteRow!, 'a‸ & b \\\\')).toBe('lastOne');
    expect(pressed(PRESS.deleteColumn!, '{l}\na‸ \\\\\nb \\\\')).toBe('lastOne');
  });

  it('outside a row it is declined: noTable', () => {
    expect(addRow('Words.', 2, 2, 'below')).toEqual({ declined: 'noTable' });
    const text = inTable('\\toprule\na & b \\\\\n\\midrule\nc & d \\\\');
    const rule = text.indexOf('midrule');
    for (const press of Object.values(PRESS)) expect(press(text, rule, rule)).toEqual({ declined: 'noTable' });
  });

  it('rules stay where they were; a deleted row takes its own line only', () => {
    expect(pressed(PRESS.deleteRow!, '\\toprule\na & b \\\\\n\\midrule\nc‸ & d \\\\\n\\bottomrule')).toBe('\\toprule\n‸a & b \\\\\n\\midrule\n\\bottomrule');
    expect(pressed(PRESS.rowAbove!, '\\toprule\na & b \\\\\n\\midrule\nc‸ & d \\\\\n\\bottomrule')).toBe(
      '\\toprule\na & b \\\\\n\\midrule\n‸ &  \\\\\nc & d \\\\\n\\bottomrule',
    );
    expect(pressed(PRESS.deleteRow!, 'a & b \\\\ c‸ & d \\\\ e & f \\\\')).toBe('a & b \\\\ ‸e & f \\\\');
  });

  it('a selection over cells is the cell its start is in', () => {
    const text = inTable('a & b \\\\\nc & d \\\\');
    const edit = deleteColumn(text, text.indexOf('a &'), text.indexOf('d \\'));
    expect('declined' in edit ? edit.declined : applied(text, edit.changes)).toContain('{l}\nb \\\\\nd \\\\');
  });
});

describe('the row the cursor is in', () => {
  it('takes in the spaces before it on its line', () => {
    const text = '\\begin{tabular}{ll}\n\\toprule\n    a & b \\\\\n\\end{tabular}';
    const lineStart = text.indexOf('    a');
    expect(tableAt(text, lineStart, lineStart)!.row).toBe(0);
    expect(tableAt(text, lineStart - 1, lineStart - 1)!.row).toBe(-1);
    expect(addColumn(text, lineStart, lineStart, 'left')).not.toHaveProperty('declined');
  });
});

describe('rows and columns, at their edges', () => {
  const run = (marked: string, press: (t: string, f: number, o: number) => ReturnType<typeof deleteRow>): string => {
    const { text, from, to } = read(`\\begin{tabular}${marked}\n\\end{tabular}`);
    const edit = press(text, from, to);
    if ('declined' in edit) return edit.declined;
    return mark({ text: applied(text, edit.changes), from: edit.anchor, to: edit.head }).slice('\\begin{tabular}'.length, -'\n\\end{tabular}'.length);
  };

  it('a cursor past the last cell is in the last cell', () => {
    expect(run('{ll}\na & b \\\\‸', deleteColumn)).toBe('{l}\n‸a \\\\');
  });

  it('a row deleted takes the spaces after it, when another follows on its line', () => {
    expect(run('{ll}\na & b \\\\\nc‸ & d \\\\  e & f \\\\', deleteRow)).toBe('{ll}\na & b \\\\\n‸e & f \\\\');
  });

  it('a shorter row gets no new cell past its end, and its one cell is emptied with its column', () => {
    expect(run('{lll}\na & b & c‸ \\\\\nd \\\\', (t, f, o) => addColumn(t, f, o, 'right'))).toBe('{llll}\na & b & c‸ & \\\\\nd \\\\');
    expect(run('{ll}\na‸ & b \\\\\nd \\\\', deleteColumn)).toBe('{l}\n‸b \\\\\n\\\\');
  });

  it('a column put in at the cursor leaves the cursor with its own cell', () => {
    expect(run('{ll}\na &‸ b \\\\', (t, f, o) => addColumn(t, f, o, 'left'))).toBe('{lll}\na &  &‸ b \\\\');
  });

  it('a new last cell is set off by a space', () => {
    expect(run('{ll}\na & b‸\\\\', (t, f, o) => addColumn(t, f, o, 'right'))).toBe('{lll}\na & b‸ & \\\\');
  });

  it('a column of a *{n}{…} is not deleted: tableByHand', () => {
    expect(run('{*{2}{l}c}\na‸ & b & c \\\\', deleteColumn)).toBe('tableByHand');
    expect(run('{*{2}{l}c}\na & b & c‸ \\\\', deleteColumn)).toBe('{*{2}{l}}\na & ‸b \\\\');
  });
});
