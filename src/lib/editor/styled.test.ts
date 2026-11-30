import { EditorState, Text } from '@codemirror/state';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { corpus } from './format/corpus';
import { WINDOW_CHARS } from './format/reader';
import { openAbove, Styled, styledRebuilds, styleRanges } from './styled';

const drawn = (text: string): string[] => styleRanges(text).map(({ from, to, class: name }) => `${name.replaceAll('cm-tex-', '')} ${from}-${to}`);

describe('what is drawn', () => {
  it.each([
    ['\\textbf{a}', ['markup 0-8', 'bold 8-9', 'markup 9-10']],
    ['\\emph{\\textbf{a}}', ['markup 0-14', 'italic bold 14-15', 'markup 15-17']],
    ['\\emph{a \\textbf{b} c}', ['markup 0-6', 'italic 6-8', 'markup 8-16', 'italic bold 16-17', 'markup 17-18', 'italic 18-20', 'markup 20-21']],
    ['\\section{A}', ['markup 0-9', 'h1 9-10', 'markup 10-11']],
    ['\\section*[x]{A}\\label{a}', ['markup 0-13', 'h1 13-14', 'markup 14-22', 'markup 23-24']],
    ['\\chapter{A}', ['markup 0-9', 'h0 9-10', 'markup 10-11']],
    ['\\paragraph{A} b', ['markup 0-11', 'h4 11-12', 'markup 12-13']],
    ['\\section{\\emph{A}}', ['markup 0-15', 'h1 italic 15-16', 'markup 16-18']],
    ['\\textsuperscript{a}', ['markup 0-17', 'sup 17-18', 'markup 18-19']],
    ['\\uline{a} \\sout{b}', ['markup 0-7', 'underline 7-8', 'markup 8-9', 'markup 10-16', 'strike 16-17', 'markup 17-18']],
    ['\\textsc{a}\\texttt{b}', ['markup 0-8', 'caps 8-9', 'markup 9-18', 'mono 18-19', 'markup 19-20']],
    // The words of a command we know nothing about stay as they are.
    ['\\foo[x]{a}{b}', ['markup 0-8', 'markup 9-11', 'markup 12-13']],
    ['\\href{x}{a}', ['markup 0-6', 'markup 7-9', 'markup 10-11']],
    ['{\\small a}', ['markup 0-7', 'markup 9-10']],
    ['\\begin{frame}{T} a\\end{frame}', ['markup 0-13', 'markup 18-29']],
    ['\\begin{itemize}\\item[x] a\\end{itemize}', ['markup 0-20', 'markup 25-38']],
    ['a \\\\ b \\LaTeX', ['markup 2-4', 'markup 7-13']],
    ['100\\% ~ --', []],
    // Not inside these.
    ['\\begin{verbatim}\\textbf{a}\\end{verbatim}', ['mono 0-40']],
    ['\\verb|\\textbf{a}|', ['mono 0-17']],
    ['% \\textbf{a}', []],
    ['$x_\\mathbf{a}$', ['mono 0-14']],
    ['\\textbf{a $x$ % b\n c}', ['markup 0-8', 'bold 8-10', 'mono 10-13', 'bold 13-14', 'bold 17-20', 'markup 20-21']],
    // Half of something, as at the edge of what is in sight.
    ['\\textbf{a', ['markup 0-8', 'bold 8-9']],
    ['a}', []],
    ['\\end{document}', ['markup 0-14']],
  ])('%s', (text, ranges) => expect(drawn(text)).toEqual(ranges));

  it.each(corpus().map(({ name, text }) => [name, text] as const))('covers each character at most once, in order: %s', (_, text) => {
    let last = 0;
    for (const { from, to } of styleRanges(text)) {
      expect(from).toBeGreaterThanOrEqual(last);
      expect(to).toBeGreaterThan(from);
      last = to;
    }
    expect(last).toBeLessThanOrEqual(text.length);
  });
});

/** What the letter a, by itself, is drawn as. */
const classesAt = (text: string, inside?: string): string[] => {
  const at = text.search(/(?<![a-z\\])a(?![a-z{])/);
  return styleRanges(text, inside).filter(({ from, to }) => from <= at && to > at).flatMap((range) => range.class.split(' '));
};

describe('typewriter letters, so that columns stay under each other', () => {
  it.each([
    '$a$',
    '\\[a\\]',
    '\\begin{align*}\na &= 1\n\\end{align*}',
    '\\verb|a|',
    '\\url{a}',
    '\\begin{tabular}{l}\na & b\n\\end{tabular}',
    '\\begin{tabular}{l}\n\\emph{a} & b\n\\end{tabular}',
    '\\begin{longtable}{l}\n% a & b\n\\end{longtable}',
    '\\begin{lstlisting}\na\n\\end{lstlisting}',
  ])('%s', (text) => expect(classesAt(text)).toContain('cm-tex-mono'));

  it.each(['a', '\\emph{a}', '% a', '\\begin{quote}\na\n\\end{quote}', '\\begin{tabular}{l}\nb\n\\end{tabular} a'])('not %s', (text) =>
    expect(classesAt(text)).not.toContain('cm-tex-mono'),
  );

  it('a & and the spaces round it are part of the columns', () => {
    expect(drawn('\\begin{tabular}{l}\nb  &  c\n\\end{tabular}')).toContain('mono 18-27');
  });

  it('a command in a table is as wide as any letter there', () => {
    expect(drawn('\\begin{tabular}{l}\n\\textbf{b} & c \\\\\n\\end{tabular}')).toEqual([
      'markup 0-15', 'mono 18-19', 'mono markup 19-27', 'mono bold 27-28', 'mono markup 28-29', 'mono 29-34', 'mono markup 34-36', 'mono 36-37', 'markup 37-50',
    ]);
  });

  it('inside what began above, up to its end', () => {
    expect(classesAt('a & b\n\\end{tabular}', 'tabular')).toContain('cm-tex-mono');
    expect(classesAt('\\textbf{a}\n\\end{verbatim}', 'verbatim')).toEqual(['cm-tex-mono']);
    expect(classesAt('\\textbf{a} & b\n\\end{tabular}', 'tabular')).toEqual(['cm-tex-mono', 'cm-tex-bold']);
    expect(classesAt('b\n\\end{tabular}\na', 'tabular')).toEqual([]);
    expect(classesAt('b\n\\end{verbatim}\na', 'verbatim')).toEqual([]);
    expect(classesAt('a', 'verbatim')).toEqual(['cm-tex-mono']); // no end in what was read
  });
});

describe('what began above what is in sight', () => {
  const above = (lines: string[]): string | null => {
    const doc = Text.of([...lines, '']);
    return openAbove(doc, doc.length);
  };
  const filler = (n: number): string[] => Array.from({ length: n }, (_, i) => (i % 3 ? 'b & c \\\\' : ''));
  it.each([
    [['\\begin{tabular}{l}', ...filler(300)], 'tabular'],
    [['\\begin{verbatim}', ...filler(300)], 'verbatim'],
    [['\\begin{align*}', 'b'], 'align*'],
    [['\\begin{tabular}{l}', ...filler(500)], null], // further than anyone looks
    [['\\begin{tabular}{l}', 'b', '\\end{tabular}', 'c'], null],
    [['\\begin{longtable}{l}', '\\begin{tabular}{l} b \\end{tabular}', 'c'], 'longtable'],
    [['\\begin{tabular}{l} b \\end{tabular} \\begin{tabular}{l}'], 'tabular'],
    [['\\begin{quote}', 'b'], null],
    [['% \\begin{tabular}{l}', 'b'], null],
    [['100\\% \\begin{tabular}{l}', 'b'], 'tabular'],
    [[`${'x'.repeat(5000)}\\begin{tabular}{l}`], null], // a line nobody would look along on every key
  ])('%#', (lines, name) => expect(above(lines)).toBe(name));

  it('is drawn', () => {
    const text = `\\begin{verbatim}\n${'x\n\n'.repeat(150)}\\textbf{a}`;
    const classes: string[] = [];
    new Styled(seen(text, text.length - 10, text.length).view).decorations.between(text.length - 10, text.length, (_a, _b, { spec }) => void classes.push(spec.class));
    expect(classes).toEqual(['cm-tex-mono']);
  });
});

it('nothing is hidden or put in another’s place', () => {
  const source = readFileSync('src/lib/editor/styled.ts', 'utf8');
  expect(source).not.toMatch(/Decoration\.(replace|widget)|display:\s*none|visibility|opacity|font-?size:\s*['"]?0(?![.\d])/i);
});

/** A view as far as this looks at one, which says how much of the document was read. */
function seen(text: string, from: number, to: number) {
  const doc = Text.of(text.split('\n'));
  const read = { characters: 0 };
  const slice = doc.sliceString.bind(doc);
  doc.sliceString = (a: number, b?: number, sep?: string) => {
    const out = slice(a, b, sep);
    read.characters += out.length;
    return out;
  };
  return { view: { state: { doc } as unknown as EditorState, visibleRanges: [{ from, to }] }, read };
}

describe('what is read', () => {
  const line = 'Some \\textbf{words} that are long enough to look like prose, more or less.';

  it('is what is in sight, of a document of any length', () => {
    const text = Array.from({ length: 20_000 }, (_, i) => (i % 7 ? line : '')).join('\n');
    const at = text.length >> 1;
    const { view, read } = seen(text, at, at + 4000);
    const before = styledRebuilds();
    const plugin = new Styled(view);
    expect(read.characters).toBeLessThan(4000 + 60 * 80);
    expect(plugin.decorations.size).toBeGreaterThan(50);
    plugin.update({ docChanged: false, viewportChanged: false, view }); // the cursor moved
    expect(styledRebuilds() - before).toBe(1);
    plugin.update({ docChanged: true, viewportChanged: false, view });
    plugin.update({ docChanged: false, viewportChanged: true, view });
    expect(styledRebuilds() - before).toBe(3);
  });

  it('is 60 lines above it at most, of a paragraph without an end', () => {
    const { view, read } = seen(`${line}\n`.repeat(20_000), 700_000, 704_000);
    new Styled(view);
    expect(read.characters).toBeLessThan(4000 + 62 * 80);
  });

  it('is read once where two parts in sight are of one paragraph', () => {
    const { view } = seen(`${line}\n`.repeat(40), 0, 300);
    view.visibleRanges.push({ from: 900, to: 1200 });
    expect(() => new Styled(view)).not.toThrow(); // marks are added in order
  });

  it('is bounded in a line of a megabyte', () => {
    const { view, read } = seen('x \\emph{y} '.repeat(100_000), 500_000, 503_000);
    expect(new Styled(view).decorations.size).toBeGreaterThan(0);
    expect(read.characters).toBeLessThanOrEqual(WINDOW_CHARS);
  });

  it('is bounded when all of it is in sight', () => {
    const { view, read } = seen('x \\emph{y} '.repeat(100_000), 0, 1_100_000);
    expect(new Styled(view).decorations.size).toBeGreaterThan(0);
    expect(read.characters).toBeLessThanOrEqual(WINDOW_CHARS);
  });

  it('begins at the blank line above, so that a paragraph is read whole', () => {
    const text = `a\n\n\\textbf{one\n${'two\n'.repeat(30)}three} four`;
    const { view } = seen(text, text.indexOf('three'), text.length);
    const classes: string[] = [];
    new Styled(view).decorations.between(text.indexOf('three'), text.length, (_from, _to, { spec }) => void classes.push(spec.class));
    expect(classes).toEqual(['cm-tex-bold', 'cm-tex-markup']);
  });
});
