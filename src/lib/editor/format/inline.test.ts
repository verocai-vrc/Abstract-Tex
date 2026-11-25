import { describe, expect, it } from 'vitest';
import { clearFormatting, toggleInline, type Declined, type Edit } from './inline';
import { mark, read } from './marks';
import type { Inline } from './reader';

/** What a press makes of a text, drawn as the text was. */
export function apply(text: string, edit: Edit): string {
  let out = '';
  let last = 0;
  for (const change of edit.changes) {
    expect(change.from).toBeGreaterThanOrEqual(last);
    out += text.slice(last, change.from) + change.insert;
    last = change.to;
  }
  return out + text.slice(last);
}

const press = (kind: Inline | 'clear', marked: string, want?: boolean): string | Declined => {
  const { text, from, to } = read(marked);
  const edit = kind === 'clear' ? clearFormatting(text, from, to) : toggleInline(text, from, to, kind, want);
  if ('declined' in edit) return edit;
  return mark({ text: apply(text, edit), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) });
};

describe('bold', () => {
  it.each([
    ['one «two» three', 'one \\textbf{«two»} three'],
    ['one « two » three', 'one  \\textbf{«two»}  three'],
    ['one «\\textbf{two}» three', 'one «two» three'],
    ['one \\textbf{«two»} three', 'one «two» three'],
    ['\\textbf{one «two» three}', '\\textbf{one} «two» \\textbf{three}'],
    ['\\textbf{a«b»c}', '\\textbf{a}«b»\\textbf{c}'],
    ['a \\textbf{b \\emph{«c» x} d} e', 'a \\textbf{b} \\emph{«c» \\textbf{x}} \\textbf{d} e'],
    ['a «b \\textbf{c} d» e', 'a «\\textbf{b c d}» e'],
    ['a \\textbf{b «c} d» e', 'a «\\textbf{b c d}» e'],
    ['a \\emph{b «c} d» e', 'a \\emph{b «\\textbf{c}} \\textbf{d}» e'],
    ['p «one\n\ntwo» q', 'p «\\textbf{one}\n\n\\textbf{two}» q'],
    ['a «\\begin{itemize}\n\\item one» x\n\\end{itemize}', 'a «\\begin{itemize}\n\\item \\textbf{one}» x\n\\end{itemize}'],
    ['«\\section{Title} text» y', '«\\section{\\textbf{Title}} \\textbf{text}» y'],
    ['a \\\\ «b & c \\\\ d» & e', 'a \\\\ «\\textbf{b} & \\textbf{c} \\\\ \\textbf{d}» & e'],
    ['x «a \\verb|b| c» y', 'x «\\textbf{a} \\verb|b| \\textbf{c}» y'],
    ['a «w\\footnote{n} b» c', 'a \\textbf{«w\\footnote{n} b»} c'],
    ['a \\textb«f{b} c» d', 'a «\\textbf{b c}» d'],
    ['a \\textbf{«\\LaTeX»} is', 'a «\\LaTeX»{} is'],
    ['a «\\textbf{b}»[c] d', 'a «b»[c] d'],
    ['a \\LaTeX\\textbf{« is»} b', 'a \\LaTeX{} «is» b'],
    ['a % c«omment\nword» b', 'a % comment\n\\textbf{«word»} b'],
    ['a «word % com»ment\nb', 'a \\textbf{«word»} % comment\nb'],
    ['\\emph {«a» b}', '\\emph {\\textbf{«a»} b}'],
    ['wo‸rd', '\\textbf{wo‸rd}'],
    ["don‸'t", "\\textbf{don‸'t}"],
    ["``wo‸rd''", "``\\textbf{wo‸rd}''"],
    ['\\textbf{wo‸rd}', 'wo‸rd'],
    ['\\textbf{one tw‸o}', '\\textbf{one} tw‸o'],
    ['word‸ x', 'word\\textbf{‸} x'],
    ['‸', '\\textbf{‸}'],
    ['\\textbf{word‸} x', '\\textbf{word}‸ x'],
    ['\\textbf{‸} x', '‸ x'],
    ['\\textbf{one ‸two}', '\\textbf{one} ‸\\textbf{two}'],
    ['\\textbf{one} a‸ b', '\\textbf{one} a\\textbf{‸} b'],
    ['\\documentclass{article}\n\\title{A «b»}\n', '\\documentclass{article}\n\\title{A \\textbf{«b»}}\n'],
    ['\\footnote{ a «b» c', '\\footnote{ a \\textbf{«b»} c'], // the window may have cut it
  ])('%s', (before, after) => expect(press('bold', before)).toBe(after));

  it.each([
    ['$a + «b»$', '$a + \\mathbf{«b»}$'],
    ['$a + \\mathbf{«b»}$', '$a + «b»$'],
    ['\\[ «a & b \\\\ c» \\]', '\\[ «\\mathbf{a} & \\mathbf{b} \\\\ \\mathbf{c}» \\]'],
    ['$\\left( «a \\right) b»$', '$\\left( «\\mathbf{a} \\right) \\mathbf{b}»$'],
    ['$a + foo‸bar$', '$a + \\mathbf{foo‸bar}$'],
    ['x \\begin{align}\n a &= «b» \\\\\n\\end{align}', 'x \\begin{align}\n a &= \\mathbf{«b»} \\\\\n\\end{align}'],
  ])('in a formula: %s', (before, after) => expect(press('bold', before)).toBe(after));

  it.each([
    ['\\cite{«k»}', 'selectWords'],
    ['a «b} c»', 'selectWords'],
    ['\\foo«bar b» c', 'selectWords'],
    ['a «$x» + y$', 'selectWords'],
    ['«\\verb|x|»', 'noWords'],
    ['« »', 'noWords'],
    ['«\\label{x}»', 'noWords'],
    ['% a‸ b', 'comment'],
    ['% «a» b', 'comment'],
    ['\\label{a‸b}', 'name'],
    ['\\begin{ver‸batim}', 'name'],
    ['\\begin{verbatim}a‸b\\end{verbatim}', 'verbatim'],
    ['\\verb|«a»b|', 'verbatim'],
    ['\\begin{tabular}{l‸l}a\\end{tabular}', 'name'],
    ['\\frac{a}‸{b}', 'name'],
    ['x_{a‸b}', 'formula'],
    ['\\textbf{wo‸rd', 'selectWords'],
    ['\\documentclass{article}\n\\newtheorem{a}{b}‸\n\\begin{document}\n\\end{document}', 'settings'],
    ['\\documentclass{article}\n«stray words»\n', 'settings'],
    ['\\documentclass{article}\n\\author{A}«\n\\title{B} c»\n', 'settings'],
  ])('%s is declined', (before, reason) => expect(press('bold', before)).toEqual({ declined: reason }));

  it('does what it is asked, or nothing, when it is told which way', () => {
    expect(press('bold', '\\textbf{wo‸rd}', true)).toBe('\\textbf{wo‸rd}');
    expect(press('bold', 'wo‸rd', false)).toBe('wo‸rd');
    expect(press('bold', '\\textbf{one ‸two}', true)).toBe('\\textbf{one ‸two}');
    expect(press('bold', '«\\textbf{a} b»', false)).toBe('«a b»');
    expect(press('bold', '«\\textbf{a}»', true)).toBe('«\\textbf{a}»');
  });

  it('says whether it took it off', () => {
    const of = (marked: string): boolean | undefined => {
      const { text, from, to } = read(marked);
      const edit = toggleInline(text, from, to, 'bold');
      return 'declined' in edit ? undefined : (edit.off ?? false);
    };
    expect(of('wo‸rd')).toBe(false);
    expect(of('\\textbf{wo‸rd}')).toBe(true);
  });

  it('changes no more than it must: stepping out of a group changes no text', () => {
    const { text, from, to } = read('\\textbf{word‸} x');
    expect(toggleInline(text, from, to, 'bold')).toMatchObject({ changes: [] });
  });
});

describe('the others', () => {
  it('underline keeps a footnote outside', () =>
    expect(press('underline', 'a «w\\footnote{n} b» c')).toBe('a «\\underline{w}\\footnote{n} \\underline{b}» c'));

  it('takes off either way of writing it, and puts back the rest as it was written', () => {
    expect(press('italic', '\\textit{one «two» three}')).toBe('\\textit{one} «two» \\textit{three}');
    expect(press('italic', 'a «\\textit{b}» c')).toBe('a «b» c');
    expect(press('italic', 'a «b \\textit{c}» d')).toBe('a «\\emph{b c}» d');
  });

  it('italics in a formula are declined', () => expect(press('italic', '$«x»$')).toEqual({ declined: 'formula' }));
  it('underline in a formula is the formula’s own', () => expect(press('underline', '$«x»$')).toBe('$\\underline{«x»}$'));
  it('superscript', () => expect(press('superscript', '1«st»')).toBe('1\\textsuperscript{«st»}'));
});

describe('clear formatting', () => {
  it.each([
    ['«\\textbf{a \\emph{b}} \\href{u}{\\texttt{c}} \\footnote{d}»', '«a b \\href{u}{c} \\footnote{d}»'],
    ['\\textbf{x \\emph{y «z» w} v}', '\\textbf{x \\emph{y}} «z» \\textbf{\\emph{w} v}'],
    ['\\textbf{\\emph{wo‸rd}}', 'wo‸rd'],
    ['$«\\mathbf{x}»$', '$«x»$'],
  ])('%s', (before, after) => expect(press('clear', before)).toBe(after));

  it.each([
    ['«a b»', 'nothingToClear'],
    ['a‸ b', 'nothingToClear'],
    ['% «a»', 'comment'],
    ['\\label{a‸b}', 'name'],
    ['«\\textbf{a} b} c»', 'selectWords'],
  ])('%s is declined', (before, reason) => expect(press('clear', before)).toEqual({ declined: reason }));
});
