import { describe, expect, it } from 'vitest';
import { applied, type Declined, type Edit } from './inline';
import {
  address,
  insertContents,
  insertFootnote,
  insertLink,
  insertPageBreak,
  setAlign,
  setSize,
} from './insert';
import { mark, read } from './marks';

type Press = (text: string, from: number, to: number) => Edit | Declined;

const draw = (marked: string, press: Press): string => {
  const { text, from, to } = read(marked);
  const edit = press(text, from, to);
  if ('declined' in edit) return edit.declined;
  return mark({ text: applied(text, edit.changes), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) });
};

const large: Press = (text, from, to) => setSize(text, from, to, 'large');
const normal: Press = (text, from, to) => setSize(text, from, to, null);
const centre: Press = (text, from, to) => setAlign(text, from, to, 'centre');
const right: Press = (text, from, to) => setAlign(text, from, to, 'right');
const asTheRest: Press = (text, from, to) => setAlign(text, from, to, null);
const link = (to: string, words: string): string => {
  const edit = insertLink('', 0, 0, to, words);
  return 'declined' in edit ? edit.declined : applied('', edit.changes);
};

describe('a press', () => {
  it.each<[string, Press, string, string]>([
    ['footnote', insertFootnote, 'wo‸rd, x', 'word\\footnote{‸}, x'],
    ['footnote', insertFootnote, 'a «b» c', 'a b\\footnote{‸} c'],
    ['footnote', insertFootnote, 'a «b »c', 'a b\\footnote{‸} c'],
    ['footnote', insertFootnote, '\\uline{a ‸b} c', '\\uline{a b}\\footnote{‸} c'],
    ['footnote', insertFootnote, '\\textbf{a b‸} c', '\\textbf{a b\\footnote{‸}} c'],
    ['page break', insertPageBreak, 'a‸\nb', 'a\n\n\\newpage\n\n‸b'],
    ['page break', insertPageBreak, 'a ‸b\n\nc', 'a b\n\n\\newpage\n\n‸c'],
    ['page break', insertPageBreak, '\\begin{letter}{X}\na‸\n\\end{letter}', '\\begin{letter}{X}\na\n\n\\newpage\n\n‸\\end{letter}'],
    ['size', large, 'a «b» c', 'a {\\large «b»} c'],
    ['size', large, 'a w‸ord c', 'a {\\large w‸ord} c'],
    ['size', large, '«a\n\nb»', '{\\large «a\n\nb»\\par}'],
    ['size', (t, f, e) => setSize(t, f, e, 'LARGE'), '{\\large «a»}', '{\\LARGE «a»}'],
    ['size', normal, '{\\large «a»}', '«a»'],
    ['size', normal, '{\\large a\n\n‸b\\par}', 'a\n\n‸b'],
    ['size', large, 'a «b {c» d}', 'selectWords'],
    ['align', centre, 'a‸\n\nb', '\\begin{center}\na‸\n\\end{center}\n\nb'],
    ['align', right, '\\begin{center}\na‸\n\\end{center}', '\\begin{flushright}\na‸\n\\end{flushright}'],
    ['align', asTheRest, '\\begin{center}\na‸\n\\end{center}', 'a‸'],
    ['align', asTheRest, 'a‸', 'a‸'],
    ['align', centre, '\\begin{frame}{T}\na‸\n\\end{frame}', '\\begin{frame}{T}\n\\begin{center}\na‸\n\\end{center}\n\\end{frame}'],
    ['align', centre, '«a\n\n»b', '\\begin{center}\n«a»\n\\end{center}\n\nb'],
    ['size', large, 'x «a\n% b\n% c» d', 'x {\\large «a»}\n% b\n% c d'],
  ])('%s: %s', (_name, press, before, after) => expect(draw(before, press)).toBe(after));

  it('a footnote is declined in a heading, a caption and a formula', () => {
    expect(draw('\\section{A ‸b}', insertFootnote)).toBe('noteInHeading');
    expect(draw('\\caption{A ‸b}', insertFootnote)).toBe('noteInHeading');
    expect(draw('$a‸b$', insertFootnote)).toBe('formula');
    expect(draw('% a‸b', insertFootnote)).toBe('comment');
    expect(draw('a «b\n\\begin{fi»gure}\n\\end{figure}', insertFootnote)).toBe('name');
  });

  it('a block goes nowhere it cannot stand', () => {
    expect(draw('$a‸b$', insertPageBreak)).toBe('formula');
    expect(draw('\\begin{tabular}{l}\na‸\n\\end{tabular}', centre)).toBe('notHere');
    expect(draw('\\begin{itemize}\n\\item a‸\n\\end{itemize}', insertPageBreak)).toBe('notHere');
    expect(draw('\\documentclass{article}\n‸\n\\begin{document}\n\\end{document}', insertPageBreak)).toBe('settings');
  });

  it('nothing it writes is read as part of a command, a comment or a table', () => {
    expect(draw('\\maketitle‸\nx', large)).toBe('selectWords');
    expect(draw('% a w«ord\n»b', large)).toBe('comment');
    expect(draw('\\section{«S}\n\\begin{tabular}{l}\na»\n\\end{tabular}', centre)).toBe('notHere');
    expect(draw('a\n\n«b \\emph{c\n\nd»', centre)).toBe('notHere');
    expect(draw('a «\\emph{b» c}', (text, from, to) => insertLink(text, from, to, 'a.org', 'b'))).toBe('selectWords');
  });
});

describe('a link', () => {
  it('an address is written so that LaTeX takes it', () => {
    expect(link('www.a.org/x%20y#z', 'x & y')).toBe('\\href{https://www.a.org/x\\%20y\\#z}{x \\& y}');
    expect(address('a@b.c')).toBe('mailto:a@b.c');
    expect(address('mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(address(' https://a.org/{x} ')).toBe('https://a.org/\\%7Bx\\%7D');
    expect(address('a.org')).toBe('https://a.org');
    expect(link('a.org', '')).toBe('\\href{https://a.org}{a.org}');
    expect(link('a.org', '50% of $x_1$ ~ {y}')).toBe('\\href{https://a.org}{50\\% of \\$x\\_1\\$ \\textasciitilde{} \\{y\\}}');
  });

  it('takes the place of what was selected, and leaves the cursor after it', () => {
    const edit = insertLink('see here now', 4, 8, 'a.org', 'here');
    expect('declined' in edit ? edit : [applied('see here now', edit.changes), edit.head]).toEqual([
      'see \\href{https://a.org}{here} now',
      30,
    ]);
    expect(insertLink('$a$', 1, 1, 'a.org', 'x')).toEqual({ declined: 'formula' });
  });

  it('keeps the words as they are written when they are left as they were, and takes only words', () => {
    const kept = insertLink('see \\emph{here} now', 4, 15, 'a.org', '\\emph{here}');
    expect('declined' in kept ? kept : applied('see \\emph{here} now', kept.changes)).toBe('see \\href{https://a.org}{\\emph{here}} now');
    expect(insertLink('a\n\nb', 0, 4, 'a.org', 'a\n\nb')).toEqual({ declined: 'selectWords' });
    expect(insertLink('a} b', 0, 4, 'a.org', 'a} b')).toEqual({ declined: 'selectWords' });
  });
});

describe('contents', () => {
  const contents = (marked: string, family: Parameters<typeof insertContents>[3]): string =>
    draw(marked, (text, from, to) => insertContents(text, from, to, family));

  it('a line of its own in a document, a frame in slides, and declined where there is one', () => {
    expect(contents('a‸\n\nb', 'article')).toBe('a\n\n\\tableofcontents\n\n‸b');
    expect(contents('\\begin{frame}{A}\nx\n\\end{frame}\n‸\n', 'beamer')).toBe(
      '\\begin{frame}{A}\nx\n\\end{frame}\n\n\\begin{frame}{Contents}\n  \\tableofcontents\n\\end{frame}‸\n',
    );
    expect(contents('\\begin{frame}{A}\nx‸\n\\end{frame}', 'beamer')).toBe('insideSlide');
    expect(contents('\\tableofcontents\n\na‸', 'report')).toBe('hasContents');
    expect(contents('a‸', 'letter')).toBe('noContents');
    expect(contents('a‸', 'moderncv')).toBe('noContents');
  });
});
