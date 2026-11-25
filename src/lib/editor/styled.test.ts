import { EditorState, Text } from '@codemirror/state';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { corpus } from './format/corpus';
import { WINDOW_CHARS } from './format/reader';
import { Styled, styledRebuilds, styleRanges } from './styled';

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
    ['\\begin{verbatim}\\textbf{a}\\end{verbatim}', []],
    ['\\verb|\\textbf{a}|', []],
    ['% \\textbf{a}', []],
    ['$x_\\mathbf{a}$', []],
    ['\\textbf{a $x$ % b\n c}', ['markup 0-8', 'bold 8-10', 'bold 13-14', 'bold 17-20', 'markup 20-21']],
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
