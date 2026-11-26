import { describe, expect, it } from 'vitest';
import { headingChoices, headingFamily, newSlide, setHeading, toggleNumber, type Heading } from './heading';
import { applied, type Declined, type Edit } from './inline';
import { mark, read } from './marks';

const draw = (marked: string, press: (text: string, from: number, to: number) => Edit | Declined): string => {
  const { text, from, to } = read(marked);
  const edit = press(text, from, to);
  if ('declined' in edit) return edit.declined;
  return mark({ text: applied(text, edit.changes), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) });
};

const set = (marked: string, heading: Exclude<Heading, 'slide'> | null): string =>
  draw(marked, (text, from, to) => setHeading(text, from, to, heading));

it.each([
  ['article', false, 'article'],
  ['scrartcl', false, 'article'],
  ['book', false, 'report'],
  ['memoir', false, 'report'],
  ['scrbook', false, 'report'],
  ['scrreprt', false, 'report'],
  ['abntex2', false, 'report'],
  ['article', true, 'report'],
  ['beamer', false, 'beamer'],
  ['beamer', true, 'beamer'],
  ['moderncv', false, 'moderncv'],
  ['letter', false, 'letter'],
  ['acmart', false, 'article'],
  [null, false, 'article'],
] as const)('%s, chapters %s: %s', (name, chapters, family) => expect(headingFamily(name, chapters)).toBe(family));

it('offers the headings each kind of document has', () => {
  expect(headingChoices('report')).toEqual(['chapter', 'section', 'subsection', 'subsubsection', 'paragraph']);
  expect(headingChoices('article')).toEqual(['section', 'subsection', 'subsubsection', 'paragraph']);
  expect(headingChoices('beamer')).toEqual(['section', 'subsection', 'slide']);
  expect(headingChoices('moderncv')).toEqual(['section', 'subsection']);
  expect(headingChoices('letter')).toEqual([]);
});

describe('a heading', () => {
  it.each([
    ['a\n\nRe‸sults\n\nb', 'section', 'a\n\n\\section{Re‸sults}\n\nb'],
    ['‸Results', 'section', '\\section{‸Results}'],
    ['Results‸', 'section', '\\section{Results‸}'],
    ['Results  ‸\n', 'section', '\\section{Results‸}  \n'],
    ['\\section{A‸}\\label{s}', 'subsection', '\\subsection{A‸}\\label{s}'],
    ['\\section{A}\\label{s}‸', 'subsection', '\\subsection{A}\\label{s}‸'],
    ['\\section*[x]{A‸}', 'chapter', '\\chapter*[x]{A‸}'],
    ['\\sec‸tion{A}', 'section', '\\sec‸tion{A}'],
    ['% FILL IN: x\nTwo\nli‸nes', 'section', '% FILL IN: x\nTwo\n\\section{li‸nes}'],
    // One Enter is not a new paragraph, but a heading chosen on one line is that line, as in Word.
    ['Intro‸duction\nThe text begins here.', 'section', '\\section{Intro‸duction}\nThe text begins here.'],
    ['One line.\n  Head‸ing  \nmore', 'section', 'One line.\n  \\section{Head‸ing}  \nmore'],
    ['Head‸ing % note\nText', 'section', '\\section{Head‸ing} % note\nText'],
    // A line that does not stand on its own takes its paragraph with it, as before.
    ['The \\textbf{bo‸ld\none} more', 'section', '\\section{The \\textbf{bo‸ld\none} more}'],
    ['The $x‸\n+ y$ sum', 'section', '\\section{The $x‸\n+ y$ sum}'],
    ['a\n\\[ x \\]\nb‸', 'section', 'a\n\\[ x \\]\n\\section{b‸}'],
    ['one\n\n‸\n\ntwo', 'section', 'one\n\n\\section{‸}\n\ntwo'],
    ['\\begin{document}\nWo‸rds % note\n\\end{document}', 'section', '\\begin{document}\n\\section{Wo‸rds} % note\n\\end{document}'],
    ['\\begin{document}\n\\maketitle\nWo‸rds\n\n\\end{document}', 'section', '\\begin{document}\n\\maketitle\n\\section{Wo‸rds}\n\n\\end{document}'],
    ['«one\n\ntwo»\n\nthree', 'section', '\\section{«one}\n\n\\section{two»}\n\nthree'],
    ['«\\section{one}\n\ntwo»', 'subsection', '«\\subsection{one}\n\n\\subsection{two»}'],
    ['The $x‸$ axis', 'section', '\\section{The $x‸$ axis}'],
    ['The \\textbf{bo‸ld} one', 'section', '\\section{The \\textbf{bo‸ld} one}'],
    ['{\\small a‸}\n', 'section', '\\section{{\\small a‸}}\n'],
    ['\\paragraph{A‸} text', 'section', '\\section{A‸} text'],
    ['\\begin{center}\n\\section{A‸}\n\\end{center}', 'subsection', '\\begin{center}\n\\subsection{A‸}\n\\end{center}'],
  ] as const)('%s, %s', (before, heading, after) => expect(set(before, heading)).toBe(after));

  it.each([
    ['p\n\\section{A‸}\nWe found', 'p\n\nA‸\n\nWe found'],
    ['p\n\n\\section{A‸}\n\nWe found', 'p\n\nA‸\n\nWe found'],
    ['\\section*[x]{A \\emph{b}‸}\\label{s}\nWe', 'A \\emph{b}‸\\label{s}\n\nWe'],
    ['\\section{A‸} We found', 'A‸\n\nWe found'],
    ['p \\section{A‸}', 'p\n\nA‸'],
    ['% note\n\\section{A‸}', '% note\n\nA‸'],
    ['\\section{\\LaTeX‸}\nis', '\\LaTeX‸\n\nis'],
    ['a\n\n\\section{‸}\n\nb', 'a\n\n‸\n\nb'],
    ['pla‸in', 'pla‸in'],
    ['«\\section{a}\n\nb»', '«a\n\nb»'],
  ])('is words again, which do not run into their neighbours: %s', (before, after) => expect(set(before, null)).toBe(after));

  it.each([
    ['a\\footnote{b}‸', 'noteInHeading'],
    ['a \\thanks{b}‸', 'noteInHeading'],
    ['\\begin{itemize}\\item a‸\\end{itemize}', 'notHere'],
    ['\\begin{quote}a‸\\end{quote}', 'notHere'],
    ['\\begin{figure}\\caption{a‸}\\end{figure}', 'notHere'],
    ['\\begin{tabular}{l}a‸ & b\\end{tabular}', 'notHere'],
    ['a \\verb|x|‸', 'selectWords'],
    ['a\n\\[ x \\] y‸\nb', 'selectWords'],
    ['«a\n\\[ x \\]\nb»', 'selectWords'],
    ['\\begin{frame}a‸\\end{frame}', 'insideSlide'],
    ['\\frame{a‸}', 'insideSlide'],
    ['\\begin{itemize}\n‸\n\\end{itemize}', 'notHere'],
    ['\\begin{frame}\\begin{itemize}\\item a‸\\end{itemize}\\end{frame}', 'insideSlide'],
    ['% a‸', 'comment'],
    ['\\begin{verbatim}\na‸\n\\end{verbatim}', 'verbatim'],
    ['\\documentclass{article}\n\\title{A‸}\n\\begin{document}\n\\end{document}', 'settings'],
    ['\\documentclass{article}\n‸\n\\begin{document}\n\\end{document}', 'settings'],
    ['\\begin{document}\na\n\\end{document}\n‸', 'after'],
    ['\\emph{a\n\nb‸}', 'selectWords'],
    ['\\maketi‸tle', 'notHere'],
    ['«\\maketitle»', 'noWords'],
    ['« »', 'noWords'],
  ])('%s is declined: %s', (marked, reason) => expect(set(marked, 'section')).toBe(reason));
});

describe('the number', () => {
  const toggle = (marked: string): string => draw(marked, toggleNumber);
  it.each([
    ['\\section{A‸}', '\\section*{A‸}'],
    ['\\section*{A‸}', '\\section{A‸}'],
    ['\\section[x]{A‸}\\label{a}', '\\section*{A‸}\\label{a}'], // \section* has no short form: it would be printed
    ['«\\section{a}\n\n\\section*{b}»', '«\\section*{a}\n\n\\section*{b}»'],
    ['«\\section*{a}\n\n\\section*{b}»', '«\\section{a}\n\n\\section{b}»'],
    ['a wo‸rd', 'noHeading'],
    ['% \\section{A‸}', 'noHeading'],
  ])('%s', (before, after) => expect(toggle(before)).toBe(after));
});

describe('a new slide', () => {
  const slide = (marked: string): string => draw(marked, newSlide);
  it.each([
    [
      '\\begin{frame}{One}\n  a‸\n\\end{frame}\n\n\\begin{frame}b\\end{frame}',
      '\\begin{frame}{One}\n  a\n\\end{frame}\n\n\\begin{frame}{‸}\n\n\\end{frame}\n\n\\begin{frame}b\\end{frame}',
    ],
    ['\\section{One‸}\n\\begin{frame}b\\end{frame}', '\\section{One}\n\n\\begin{frame}{‸}\n\n\\end{frame}\n\n\\begin{frame}b\\end{frame}'],
    ['\\begin{document}\n‸\n\\end{document}', '\\begin{document}\n\n\\begin{frame}{‸}\n\n\\end{frame}\n\n\\end{document}'],
    ['\\begin{document}\n\\frame{a‸}\n\\end{document}', '\\begin{document}\n\\frame{a}\n\n\\begin{frame}{‸}\n\n\\end{frame}\n\n\\end{document}'],
    ['\\documentclass{beamer}\n‸\n\\begin{document}\n\\end{document}', 'settings'],
    ['\\begin{document}\na\n\\end{document}\n‸', 'after'],
    ['\\begin{frame}a‸', 'selectWords'],
  ])('%s', (before, after) => expect(slide(before)).toBe(after));
});
