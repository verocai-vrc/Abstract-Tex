import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { corpus } from './corpus';
import { read } from './marks';
import {
  blocksIn,
  factsAt,
  NO_FACTS,
  pieces,
  tokens,
  tree,
  WINDOW_CHARS,
  WINDOW_LINES,
  windowAround,
  type Facts,
  type Inline,
} from './reader';

const facts = (marked: string): Facts => {
  const { text, from, to } = read(marked);
  return factsAt(text, from, to);
};

/** The runs one command may hold, as the words in them. */
const runs = (marked: string, kind: Inline = 'bold'): string[] | string => {
  const { text, from, to } = read(marked);
  const found = pieces(tree(text), from, to, kind);
  return typeof found === 'string' ? found : found.map((p) => text.slice(p.from, p.to));
};

const samples = corpus();

describe('tokens', () => {
  it('there is a corpus to read', () => expect(samples.length).toBeGreaterThan(50));

  it.each(samples.map((s) => [s.name, s.text] as const))('%s is covered exactly', (_name, text) => {
    let at = 0;
    for (const token of tokens(text)) {
      expect(token.from).toBe(at);
      expect(token.to).toBeGreaterThan(token.from);
      at = token.to;
    }
    expect(at).toBe(text.length);
  });

  it.each([
    ['a  b\n\n c', 'text space text blank space text'],
    ['\\\\*[2pt]x', 'break text'],
    ['\\item<2>[a] b \\item [c]', 'item space text space item'],
    ['\\begin{tabular}{ll}a&b\\end{tabular}', 'begin text amp text end'],
    ['\\begin{center}{a}', 'begin open text close'],
    ['\\verb|a}|\\lstinline[language=C]!b!\\lstinline{c}', 'verb verb verb'],
    ['$a$ \\(b\\) \\[c\\] $$d$$', 'math space math space display space display'],
    ['\\begin{align*}a\\end{align*}\\begin{lstlisting}b\\end{lstlisting}', 'display verbatim'],
    ['50\\% a % b\nc', 'text char space text space comment space text'],
    ['$a\n\nb$', 'broken text blank text broken'],
    ['\\href{http://a/%20}{b}', 'command open text close open text close'],
    ['\\url{a%b_c}', 'atom'],
  ])('%s', (text, kinds) => expect(tokens(text).map((t) => t.kind).join(' ')).toBe(kinds));
});

describe('the window', () => {
  it('is bounded on one line of a megabyte', () => {
    const { text, base } = windowAround(Text.of(['x'.repeat(1_000_000)]), 500_000);
    expect(text.length).toBeLessThanOrEqual(2 * WINDOW_CHARS);
    expect(base).toBe(500_000 - WINDOW_CHARS);
  });

  it('is bounded in lines, and starts on one', () => {
    const doc = Text.of(Array.from({ length: 10_000 }, (_, i) => `line ${i}`));
    const at = doc.line(5000).from + 2;
    const { text, base } = windowAround(doc, at);
    expect(text.split('\n').length).toBeLessThanOrEqual(2 * WINDOW_LINES + 1);
    expect(doc.lineAt(base).from).toBe(base);
    expect(doc.sliceString(base, base + text.length)).toBe(text);
  });

  it('does not start in the middle of a line when it has to stop for its characters', () => {
    const doc = Text.of(Array.from({ length: 300 }, (_, i) => `% ${i} ${'x'.repeat(400)}`));
    const { base } = windowAround(doc, doc.line(290).from);
    expect(base).toBeGreaterThan(0);
    expect(doc.lineAt(base).from).toBe(base);
  });

  it('holds the whole of a selection', () => {
    const doc = Text.of(Array.from({ length: 3000 }, (_, i) => `line ${i}`));
    const { text, base } = windowAround(doc, doc.line(500).from, doc.line(2500).to);
    expect(base).toBeLessThanOrEqual(doc.line(500).from);
    expect(base + text.length).toBeGreaterThanOrEqual(doc.line(2500).to);
  });
});

describe('what is on at the cursor', () => {
  it.each([
    ['a \\textbf{b‸} c', { bold: true }],
    ['a \\textbf{‸b} c', { bold: true }],
    ['a \\textbf{b}‸ c', { bold: false }],
    ['a ‸\\textbf{b} c', { bold: false }],
    ['a \\textbf {b‸} c', { bold: true }],
    ['{\\bfseries b‸}', { bold: false }],
    ['\\textbf{a \\emph{b‸}}', { bold: true, italic: true }],
    ['\\textit{b‸}', { italic: true }],
    ['\\uline{b‸}', { underline: true }],
    ['\\underline{b‸}', { underline: true }],
    ['a\\textsuperscript{b‸}', { superscript: true, subscript: false }],
    ['\\textbf{a\\footnote{b‸}}', { bold: true }],
    ['«a \\textbf{b}»', { bold: false }],
    ['«\\textbf{b}»', { bold: true }],
    ['\\textbf{a «b» c}', { bold: true }],
    ['«\\textbf{a}\n\n\\textbf{b}»', { bold: true }],
    ['$a \\mathbf{x‸}$', { bold: true, italic: false }],
    ['$a «\\mathbf{x}»$', { bold: true }],
    ['$a‸ \\mathbf{x}$', { bold: false }],
  ])('%s', (marked, inline) => expect(facts(marked).inline).toMatchObject(inline));
});

describe('where the cursor is', () => {
  it.each([
    ['a‸', 'text'],
    ['$x‸$', 'formula'],
    ['$x$‸', 'text'],
    ['\\(x‸\\)', 'formula'],
    ['\\[ x‸ \\]', 'formula'],
    ['\\begin{align*} x‸ \\end{align*}', 'formula'],
    ['\\begin{ali‸gn*} x \\end{align*}', 'name'],
    ['$«x»$', 'formula'],
    ['«$x$»', 'text'],
    ['% a‸', 'comment'],
    ['% a‸\nb', 'comment'],
    ['b‸% a', 'text'],
    ['% a\n‸b', 'text'],
    ['50\\% a‸', 'text'],
    ['\\verb|a‸|', 'verbatim'],
    ['\\begin{lstlisting}\na‸\n\\end{lstlisting}', 'verbatim'],
    ['\\cite{a‸}', 'name'],
    ['\\label{a‸}', 'name'],
    ['\\autoref{a‸}', 'name'],
    ['\\href{a‸}{b}', 'name'],
    ['\\href{a}{b‸}', 'text'],
    ['\\url{a‸}', 'name'],
    ['\\te‸xtbf{a}', 'name'],
    ['\\includegraphics[wi‸dth=1cm]{a}', 'name'],
    ['\\begin{ite‸mize}\\end{itemize}', 'name'],
    ['\\frac{a}‸{b}', 'name'],
    ['\\foo{a‸}', 'text'],
    ['\\documentclass{article}\na‸\n\\begin{document}', 'settings'],
    ['\\begin{document}\na\n\\end{document}\n‸', 'after'],
    ['\\begin{document}\na\n\\end{document}‸', 'after'],
    ['\\begin{document}\na\n‸\\end{document}', 'text'],
    ['\\documentclass{article}\n\\title{A‸}\n', 'settings'],
    ['\\documentclass{article}\n\\begin{document}\na‸', 'text'],
    ['\\documentclass{article}\n% a‸\n\\begin{document}', 'comment'],
    [`$${'x'.repeat(5000)}‸$`, 'formula'],
  ])('%s is %s', (marked, place) => expect(facts(marked).place).toBe(place));
});

describe('what the cursor is in', () => {
  it.each([
    ['\\begin{itemize}\\item a‸\\end{itemize}', { list: 'itemize' }],
    ['\\begin{enumerate}\\item \\begin{itemize}\\item a‸\\end{itemize}\\end{enumerate}', { list: 'itemize' }],
    ['\\begin{enumerate}\\item \\begin{itemize}\\item a\\end{itemize} b‸\\end{enumerate}', { list: 'enumerate' }],
    ['\\begin{description}\\item a‸\\end{description}', { list: null }],
    ['\\begin{quote}a‸\\end{quote}', { quotation: true }],
    ['\\begin{quotation}a‸\\end{quotation}', { quotation: true }],
    ['\\begin{quote}a\\end{quote}‸', { quotation: false }],
    ['\\begin{center}a‸\\end{center}', { align: 'centre' }],
    ['\\begin{flushleft}a‸\\end{flushleft}', { align: 'left' }],
    ['\\begin{flushright}a‸\\end{flushright}', { align: 'right' }],
    ['{\\small a‸}', { size: 'small' }],
    ['{\\LARGE a‸}', { size: 'LARGE' }],
    ['{\\small a}‸', { size: null }],
    ['{a‸ \\small b}', { size: null }],
    ['\\section*{A‸}', { heading: 'section', unnumbered: true }],
    ['\\section{A}\\label{s}‸', { heading: 'section', unnumbered: false }],
    ['‸\\section{A}', { heading: 'section' }],
    ['\\section{A}\n‸b', { heading: null }],
    ['\\section{A} b‸', { heading: null }],
    ['\\section{A «b» c}', { heading: 'section' }],
    ['\\subsection[x]{A‸}', { heading: 'subsection' }],
    ['\\section[x‸]{A}', { heading: 'section' }],
  ])('%s', (marked, expected) => expect(facts(marked)).toMatchObject(expected));

  it('is nothing in an empty file', () => expect(facts('‸')).toEqual(NO_FACTS));

  it('is not thrown by what the window cut', () => {
    expect(facts('} \\end{itemize} a \\textbf{b‸} \\begin{quote} c {').inline.bold).toBe(true);
    expect(facts('\\begin{itemize}\n\\item a‸').list).toBe('itemize');
    expect(facts('\\footnote{ a \\textbf{b‸}').inline.bold).toBe(true);
    expect(facts('\\footnote{ a‸').place).toBe('text');
  });

  it('survives what nobody would write', () => {
    for (const odd of ['{'.repeat(40_000), '\\begin{a}'.repeat(4_000), '$'.repeat(40_001), '\\textbf{'.repeat(10_000), '['.repeat(40_000)]) {
      expect(() => factsAt(odd, odd.length, odd.length)).not.toThrow();
      expect(() => pieces(tree(odd), 0, odd.length, 'bold')).not.toThrow();
    }
  });
});

describe('the runs one command may hold', () => {
  it.each([
    ['«a b»', ['a b']],
    ['« a »', ['a']],
    ['«a\n\nb»', ['a', 'b']],
    ['«a \\\\ b & c»', ['a', 'b', 'c']],
    ['«\\begin{itemize}\\item a\\item b\\end{itemize}»', ['a', 'b']],
    ['«a \\[x\\] b»', ['a', 'b']],
    ['«a $x$ b»', ['a $x$ b']],
    ['«\\section{A}\nb»', ['A', 'b']],
    ['«a \\emph{b} c»', ['a \\emph{b} c']],
    ['a \\emph{b «c} d»', ['c', 'd']],
    ['«a \\label{x}»', ['a']],
    ['«a % b\nc»', ['a % b\nc']],
    ['«a \\par b»', ['a', 'b']],
    ['«\\tikzset{a}\nb»', ['b']],
    ['«\\begin{tikzpicture}\\draw a;\\end{tikzpicture} b»', ['b']],
    ['\\foo{a «b» c}', ['b']],
    ['a & «\\multicolumn{2}{c}{b} & c» \\\\', ['b', 'c']],
    ['«a \\textbf{b} c»', ['a \\textbf{b} c']],
    ['x_{«a b»}', ['a b']],
    ['«\\emph {a} b»', ['\\emph {a} b']],
    ['«\\emph{a\n\nb} c»', ['a', 'b', 'c']],
    ['«{a \\verb|x| b} c»', ['a', 'b', 'c']],
    ['«\\foo{a\n\nb} c»', ['c']],
    ['«\\textbf<2>{a} b»', ['\\textbf<2>{a} b']],
  ])('%s', (marked, expected) => expect(runs(marked)).toEqual(expected));

  it.each([
    ['\\cite{«k»}', 'selectWords'],
    ['a «b} c»', 'selectWords'],
    ['«a {b»', 'selectWords'],
    ['\\foo«bar b» c', 'selectWords'],
    ['a $x« + y$ b»', 'selectWords'],
    ['\\verb|a «b» c|', 'verbatim'],
    ['% a «b» c', 'comment'],
    ['\\frac{a «b}{c» d}', 'selectWords'],
    ['x_«{a} b»', 'selectWords'],
  ])('%s is declined', (marked, reason) => expect(runs(marked)).toBe(reason));

  it('are kept out of notes where the command cannot hold one', () => {
    expect(runs('«a\\footnote{n} b»', 'underline')).toEqual(['a', 'b']);
    expect(runs('«a \\emph{b\\footnote{n}} c»', 'underline')).toEqual(['a', 'b', 'c']);
    expect(runs('«a\\footnote{n} b»', 'bold')).toEqual(['a\\footnote{n} b']);
  });

  it('are none where there are no words', () => {
    expect(runs('«\\verb|x|»')).toEqual([]);
    expect(runs('«\\label{x}»')).toEqual([]);
  });

  it('inside a formula end at fences, and keep whole scripts', () => {
    const inFormula = (marked: string): string[] | string => {
      const { text, from, to } = read(marked);
      const found = pieces(tree(text, true), from, to, 'bold', true);
      return typeof found === 'string' ? found : found.map((p) => text.slice(p.from, p.to));
    };
    expect(inFormula('«a \\left( b \\right) c»')).toEqual(['a', 'b', 'c']);
    expect(inFormula('\\left« ( b \\right»)')).toEqual(['b']);
    expect(inFormula('«x_i + y^{2}»')).toEqual(['x_i + y^{2}']);
    expect(inFormula('«x»_i')).toEqual(['x']);
    expect(inFormula('«x_»i')).toBe('selectWords');
    expect(inFormula('x_«i»')).toBe('selectWords');
    expect(inFormula('\\text{a «b»}')).toBe('formula');
    expect(inFormula('«\\sum»\\limits_{i}')).toBe('selectWords');
    expect(inFormula('«a & b \\\\ c \\tag{1}»')).toEqual(['a', 'b', 'c']);
  });
});

describe('the paragraphs a range touches', () => {
  it.each([
    ['a\n\nb‸ c\nd\n\ne', ['b c\nd']],
    ['a «b\n\nc» d', ['a b', 'c d']],
    ['% x\nTwo\nli‸nes', ['Two\nlines']],
    ['a % x\nli‸nes', ['a % x\nlines']],
    ['\\section{A}\na‸\n\\subsection{B}', ['a']],
    ['\\begin{quote}\na‸\n\\end{quote}\nb', ['a']],
    ['\\begin{itemize}\n\\item a\n\\item b‸\n\\end{itemize}', ['b']],
    ['a\n\\maketitle\nb‸', ['b']],
    ['\\label{x}\na‸', ['a']],
    ['a \\label{x} b‸', ['a \\label{x} b']],
    ['{\\small a\n\nb‸ c}', ['b c']],
    ['a \\[x\\] b‸', ['a \\[x\\] b']],
    ['a\n\n‸\n\nb', []],
    ['\\section{A‸}', []],
  ])('%s', (marked, expected) => {
    const { text, from, to } = read(marked);
    expect(blocksIn(text, from, to).map((b) => text.slice(b.from, b.to))).toEqual(expected);
  });
});
