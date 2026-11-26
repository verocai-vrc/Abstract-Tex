import { describe, expect, it } from 'vitest';
import { applied, type Declined, type Edit } from './inline';
import { enterInList, toggleList, toggleQuotation } from './list';
import { mark, read } from './marks';

const drawn = (text: string, edit: Edit): string =>
  mark({ text: applied(text, edit.changes), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) });

const draw = (marked: string, press: (text: string, from: number, to: number) => Edit | Declined): string => {
  const { text, from, to } = read(marked);
  const edit = press(text, from, to);
  return 'declined' in edit ? edit.declined : drawn(text, edit);
};

const bullets = (marked: string): string => draw(marked, (text, from, to) => toggleList(text, from, to, 'itemize'));
const numbers = (marked: string): string => draw(marked, (text, from, to) => toggleList(text, from, to, 'enumerate'));
const quotation = (marked: string): string => draw(marked, toggleQuotation);
const enter = (marked: string): string | null => {
  const { text, from } = read(marked);
  const edit = enterInList(text, from);
  return edit && drawn(text, edit);
};

describe('paragraphs become items', () => {
  it.each([
    ['«one\n\ntwo»', '«\\begin{itemize}\n  \\item one\n  \\item two\n\\end{itemize}»'],
    ['a\n\no‸ne\n\nb', 'a\n\n\\begin{itemize}\n  \\item o‸ne\n\\end{itemize}\n\nb'],
    ['one‸', '\\begin{itemize}\n  \\item one‸\n\\end{itemize}'],
    ['‸', '\\begin{itemize}\n  \\item ‸\n\\end{itemize}'],
    ['a\n  ‸\nb', 'a\n  \\begin{itemize}\n    \\item ‸\n  \\end{itemize}\nb'],
    ['«one\ntwo\n\nthree»', '«\\begin{itemize}\n  \\item one\ntwo\n  \\item three\n\\end{itemize}»'],
    ['  «one»\n\n  «two»'.replace('»\n\n  «', '\n\n  '), '  «\\begin{itemize}\n    \\item one\n    \\item two\n  \\end{itemize}»'],
    // Comments are kept, and nothing lands inside one.
    ['«one % n\n\n% m\ntwo»', '«\\begin{itemize}\n  \\item one % n\n\n% m\n  \\item two\n\\end{itemize}»'],
    // What is between two paragraphs stays between two lists.
    [
      '«one\n\n\\section{A}\n\ntwo»',
      '«\\begin{itemize}\n  \\item one\n\\end{itemize}\n\n\\section{A}\n\n\\begin{itemize}\n  \\item two\n\\end{itemize}»',
    ],
    // On a line with something else.
    ['\\section{A} on‸e', '\\section{A} \n\\begin{itemize}\n  \\item on‸e\n\\end{itemize}'],
    ['\\begin{frame}o‸ne\\end{frame}', '\\begin{frame}\n\\begin{itemize}\n  \\item o‸ne\n\\end{itemize}\n\\end{frame}'],
    ['x‸\\begin{enumerate}\n\\item a\n\\end{enumerate}', '\\begin{itemize}\n  \\item x‸\n\\end{itemize}\n\\begin{enumerate}\n\\item a\n\\end{enumerate}'],
    ['\\begin{quote}\no‸ne\n\\end{quote}', '\\begin{quote}\n\\begin{itemize}\n  \\item o‸ne\n\\end{itemize}\n\\end{quote}'],
  ])('%s', (before, after) => expect(bullets(before)).toBe(after));

  it.each([
    ['\\maketi‸tle', 'paragraph'],
    ['\\section{A‸}', 'paragraph'],
    ['«\\maketitle»', 'noWords'],
    // S18.19: a heading selected whole has words, but they are not a paragraph's.
    ['«\\section{Results come first}»', 'paragraph'],
    ['% a‸', 'comment'],
    ['\\begin{verbatim}\na‸\n\\end{verbatim}', 'verbatim'],
    ['\\begin{tabular}{l}\na‸ & b\n\\end{tabular}', 'notHere'],
    ['\\begin{tabular}{l}\n‸\n\\end{tabular}', 'notHere'],
    ['\\begin{figure}\na‸\n\\end{figure}', 'notHere'],
    ['\\begin{description}\n\\item[a] b‸\n\\end{description}', 'notHere'],
    ['«x\n\n\\begin{description}\n\\item[a] b\n\\end{description}»', 'notHere'],
    ['\\begin{thebibliography}{9}\n\\bibitem{a} b‸\n\\end{thebibliography}', 'notHere'],
    ['\\begin{itemize}\n\\item a‸', 'selectWords'],
    ['a \\textbf{b‸', 'selectWords'],
    ['a «{b»', 'selectWords'],
    ['\\documentclass{article}\n‸\n\\begin{document}\n\\end{document}', 'settings'],
    ['\\begin{document}\na\n\\end{document}\n‸', 'after'],
  ])('%s is declined: %s', (marked, reason) => expect(bullets(marked)).toBe(reason));
});

describe('items become paragraphs', () => {
  it.each([
    ['\\begin{itemize}\n  \\item a‸\n\\end{itemize}', 'a‸'],
    ['«\\begin{itemize}\n  \\item one\n  \\item two\n\\end{itemize}»', '«one\n\ntwo»'],
    ['\\begin{ite‸mize}\n  \\item one\n  \\item two\n\\end{itemize}', '‸one\n\ntwo'],
    [
      '\\begin{itemize}\n  \\item a\n  \\item b‸\n  \\item c\n\\end{itemize}',
      '\\begin{itemize}\n  \\item a\n\\end{itemize}\n\nb‸\n\n\\begin{itemize}\n  \\item c\n\\end{itemize}',
    ],
    ['\\begin{itemize}\n  \\item a‸\n  \\item b\n\\end{itemize}', 'a‸\n\n\\begin{itemize}\n  \\item b\n\\end{itemize}'],
    ['\\begin{itemize}\n  \\item a\n  ‸\\item b\n\\end{itemize}', '\\begin{itemize}\n  \\item a\n\\end{itemize}\n\n‸b'],
    ['\\begin{itemize}\n  \\item a\n  \\item «b\n  \\item c»\n\\end{itemize}', '\\begin{itemize}\n  \\item a\n\\end{itemize}\n\n«b\n\nc»'],
    ['\\begin{itemize}\n  \\item[x] a‸\n\\end{itemize}', 'x a‸'],
    ['\\begin{itemize}\n  \\item[x]a‸\n\\end{itemize}', 'x a‸'],
    ['\\begin{itemize}\n  \\item<1-> a‸\n\\end{itemize}', 'a‸'],
    ['x\n\\begin{itemize}\n  \\item a‸\n\\end{itemize}\ny', 'x\n\na‸\n\ny'],
    ['\\begin{itemize}\n  \\item a‸ % n\n\\end{itemize}\ny', 'a‸ % n\n\ny'],
    ['\\begin{itemize}\n  \\item ‸\n\\end{itemize}', '‸'],
    ['\\begin{itemize}\na‸ word without an item\n\\end{itemize}', 'a‸ word without an item'],
    // A list inside an item is carried as it is; inside it, it is the one that is left.
    [
      '\\begin{itemize}\n  \\item a‸\n  \\begin{enumerate}\n    \\item b\n  \\end{enumerate}\n\\end{itemize}',
      'a‸\n  \\begin{enumerate}\n    \\item b\n  \\end{enumerate}',
    ],
    [
      '\\begin{enumerate}\n  \\item a\n  \\begin{itemize}\n    \\item b‸\n  \\end{itemize}\n\\end{enumerate}',
      '\\begin{enumerate}\n  \\item a\n\n  b‸\n\\end{enumerate}',
    ],
  ])('%s', (before, after) => expect(bullets(before)).toBe(after));

  it('says that it took something off', () => {
    expect(toggleList('\\begin{itemize}\n  \\item a\n\\end{itemize}', 22, 22, 'itemize')).toMatchObject({ off: true });
  });

  it('and is left as it is where several selections go the other way', () => {
    expect(toggleList('\\begin{itemize}\n  \\item a\n\\end{itemize}', 22, 22, 'itemize', true)).toEqual({ changes: [], anchor: 22, head: 22 });
  });

  it('numbers too', () => expect(numbers('\\begin{enumerate}\n  \\item a‸\n\\end{enumerate}')).toBe('a‸'));
});

describe('a list changes its kind', () => {
  it.each([
    ['\\begin{enumerate}[label=(\\alph*)]\n  \\item a‸\n\\end{enumerate}', '\\begin{itemize}\n  \\item a‸\n\\end{itemize}'],
    [
      '\\begin{enumerate}[i]\n  \\item a\n  \\item b‸\n  \\item c\n\\end{enumerate}',
      '\\begin{enumerate}[i]\n  \\item a\n\\end{enumerate}\n\\begin{itemize}\n  \\item b‸\n\\end{itemize}\n\\begin{enumerate}[i]\n  \\item c\n\\end{enumerate}',
    ],
    ['\\begin{enumerate}\n  \\item a\n ‸ \\item b\n\\end{enumerate}', '\\begin{enumerate}\n  \\item a\n\\end{enumerate}\n\\begin{itemize}\n  ‸\\item b\n\\end{itemize}'],
    ['x«\n\\begin{enum»erate}\n  \\item a\n\\end{enumerate}', 'x«\n\\begin{itemize}»\n  \\item a\n\\end{itemize}'],
    [
      '«x\n\n\\begin{enumerate}\n  \\item a\n\\end{enumerate}»',
      '«\\begin{itemize}\n  \\item x\n\\end{itemize}\n\n\\begin{itemize}\n  \\item a\n\\end{itemize}»',
    ],
    [
      '«\\begin{itemize}\n  \\item x\n\\end{itemize}\n\n\\begin{enumerate}\n  \\item a\n\\end{enumerate}»',
      '«\\begin{itemize}\n  \\item x\n\\end{itemize}\n\n\\begin{itemize}\n  \\item a\n\\end{itemize}»',
    ],
  ])('%s', (before, after) => expect(bullets(before)).toBe(after));
});

describe('a quotation', () => {
  it.each([
    ['o‸ne', '\\begin{quote}\no‸ne\n\\end{quote}'],
    ['«one\n\ntwo»', '«\\begin{quote}\none\n\ntwo\n\\end{quote}»'],
    ['‸', '\\begin{quote}\n‸\n\\end{quote}'],
    ['a\n\n  o‸ne\n\nb', 'a\n\n  \\begin{quote}\n  o‸ne\n  \\end{quote}\n\nb'],
    ['\\begin{quote}\no‸ne\n\\end{quote}', 'o‸ne'],
    ['\\begin{quotation}\no‸ne\n\ntwo\n\\end{quotation}', 'o‸ne\n\ntwo'],
    ['«\\begin{quote}\none\n\\end{quote}»', '«one»'],
    ['a\n\\begin{quote}\no‸ne % n\n\\end{quote}\nb', 'a\n\no‸ne % n\n\nb'],
    ['\\begin{quote}\n‸\n\\end{quote}', '‸'],
    // A list selected whole goes in with its neighbours.
    [
      '«one\n\n\\begin{itemize}\n  \\item a\n\\end{itemize}»',
      '«\\begin{quote}\none\n\n\\begin{itemize}\n  \\item a\n\\end{itemize}\n\\end{quote}»',
    ],
    // In an item, what is quoted is in the item.
    [
      '\\begin{itemize}\n  \\item a‸\n\\end{itemize}',
      '\\begin{itemize}\n  \\item \n\\begin{quote}\na‸\n\\end{quote}\n\\end{itemize}',
    ],
  ])('%s', (before, after) => expect(quotation(before)).toBe(after));

  it.each([
    ['\\section{A‸}', 'paragraph'],
    ['«\\section{A}»', 'paragraph'],
    ['% a‸', 'comment'],
    ['\\begin{tabular}{l}\na‸\n\\end{tabular}', 'notHere'],
    ['\\begin{quote}\na‸', 'selectWords'],
    ['a\n\\end{document}‸', 'paragraph'],
  ])('%s is declined: %s', (marked, reason) => expect(quotation(marked)).toBe(reason));
});

it('a quotation is left as it is where several selections go the other way', () => {
  expect(toggleQuotation('\\begin{quote}\na\n\\end{quote}', 14, 14, true)).toEqual({ changes: [], anchor: 14, head: 14 });
});

describe('Enter', () => {
  const inList = (inside: string): string => `\\begin{itemize}\n${inside}\n\\end{itemize}`;
  it.each([
    ['  \\item one‸', '  \\item one\n  \\item ‸'],
    ['  \\item o‸ne', '  \\item o\n  \\item ‸ne'],
    ['    \\item one‸\n  \\item two', '    \\item one\n    \\item ‸\n  \\item two'],
    ['  \\item one\n\n  more‸', '  \\item one\n\n  more\n  \\item ‸'],
    ['  \\item[x] one‸', '  \\item[x] one\n  \\item ‸'],
  ])('in a list, %s', (before, after) => expect(enter(inList(before))).toBe(inList(after)));

  it('in a numbered list too', () =>
    expect(enter('\\begin{enumerate}\\item one‸\\end{enumerate}')).toBe('\\begin{enumerate}\\item one\n  \\item ‸\\end{enumerate}'));

  it.each([
    ['\\begin{itemize}\n  \\item a\n  \\item ‸\n\\end{itemize}', '\\begin{itemize}\n  \\item a\n\\end{itemize}\n‸'],
    ['\\begin{itemize}\n  \\item a\n  \\item‸\n\\end{itemize}\n\nb', '\\begin{itemize}\n  \\item a\n\\end{itemize}\n‸\n\nb'],
    ['x\n\\begin{itemize}\n  \\item ‸\n\\end{itemize}\ny', 'x\n‸\ny'],
    [
      '\\begin{itemize}\n  \\item a\n  \\item ‸\n  \\item b\n\\end{itemize}',
      '\\begin{itemize}\n  \\item a\n\\end{itemize}\n\n‸\n\n\\begin{itemize}\n  \\item b\n\\end{itemize}',
    ],
    ['\\begin{itemize}\n  \\item ‸\n  \\item b\n\\end{itemize}', '‸\n\n\\begin{itemize}\n  \\item b\n\\end{itemize}'],
    ['\\begin{itemize}\n  \\item a % n\n  \\item ‸\n\\end{itemize}', '\\begin{itemize}\n  \\item a % n\n\\end{itemize}\n‸'],
  ])('on an empty item ends the list: %s', (before, after) => expect(enter(before)).toBe(after));

  it.each([
    '\\begin{itemize}\\item \\textbf{a‸b}\\end{itemize}',
    '\\begin{itemize}\\item $a‸b$\\end{itemize}',
    '% \\item a‸',
    '\\begin{itemize}\n\\item a % b‸\n\\end{itemize}',
    '\\begin{itemize}\\begin{verbatim}\na‸\n\\end{verbatim}\\end{itemize}',
    '\\begin{itemize}\\item \\begin{verbatim}\na‸\n\\end{verbatim}\\end{itemize}',
    'a‸',
    '\\begin{description}\\item[a] b‸\\end{description}',
    '\\begin{itemize}\n‸\\item a\n\\end{itemize}',
    '\\begin{itemize}\n\\it‸em a\n\\end{itemize}',
    '\\begin{itemize}‸\n\\item a\n\\end{itemize}',
    '\\begin{itemize}\n\\item a\n  ‸\\item b\n\\end{itemize}',
    '\\begin{itemize}\\item {a‸b}\\end{itemize}',
    '\\begin{itemize}\\item \\begin{quote}a‸\\end{quote}\\end{itemize}',
    '\\begin{itemize}\n\\item a‸',
    '\\begin{itemize}\n\\item a\n\\end{itemize}‸',
  ])('is left alone: %s', (marked) => expect(enter(marked)).toBeNull());
});
