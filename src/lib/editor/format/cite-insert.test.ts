import { describe, expect, it } from 'vitest';
import type { BibEntrySummary, Settings } from '../../ipc';
import { bibliographyLines, bibliographyRefusal, insertCite, searchEntries, whereTheyGo } from './cite-insert';
import { applied } from './inline';
import { mark, read } from './marks';

const draw = (marked: string): string => {
  const { text, from, to } = read(marked);
  const edit = insertCite(text, from, to, 'k');
  if ('declined' in edit) return edit.declined;
  return mark({ text: applied(text, edit.changes), from: edit.anchor, to: edit.head });
};

describe('a citation', () => {
  it.each([
    ['a ‸', 'a \\cite{k}‸'],
    ['\\cite{a‸}', '\\cite{a,k‸}'],
    ['\\cite{‸}', '\\cite{k‸}'],
    ['a«b»', 'ab~\\cite{k}‸'],
    // S18.19: after a word, tied to it, as Cross-reference does, so the PDF never prints "too[1]".
    ['say so too‸).', 'say so too~\\cite{k}‸).'],
    ['(‸', '(\\cite{k}‸'],
    ['a~‸', 'a~\\cite{k}‸'],
    ['‸', '\\cite{k}‸'],
  ])('%s', (before, after) => expect(draw(before)).toBe(after));

  it('is declined in a formula, a comment and a name', () => {
    expect(draw('$a‸$')).toBe('formula');
    expect(draw('% a‸')).toBe('comment');
    expect(draw('\\begin{fi‸gure}')).toBe('name');
  });

  it('the same reference twice in a row is declined, and says so', () => {
    expect(draw('as said~\\cite{k}‸')).toBe('citedHere');
    expect(draw('as said~\\cite{k} ‸')).toBe('citedHere');
    expect(draw('as said~\\citep[p.~3]{a, k}‸')).toBe('citedHere');
    expect(draw('\\cite{k,a‸}')).toBe('citedHere');
    expect(draw('\\cite{a‸,k}')).toBe('citedHere');
    // Another key, or the same one further on, is cited as before.
    expect(draw('\\cite{kk}‸')).toBe('\\cite{kk}~\\cite{k}‸');
    expect(draw('\\cite{k} and so ‸')).toBe('\\cite{k} and so \\cite{k}‸');
    expect(draw('\\cite{k}\n\n‸')).toBe('\\cite{k}\n\n\\cite{k}‸');
  });
});

const entry = (key: string, author: string, year: string, title: string): BibEntrySummary =>
  ({ key, entryType: 'article', author, year, title, file: 'r.bib' }) as BibEntrySummary;

describe('the list', () => {
  const entries = [
    entry('silva2019', 'Silva, Ana', '2019', 'Rivers'),
    entry('silva2021', 'Silva, Ana', '2021', 'Lakes'),
    entry('jones2019', 'Jones, Bo', '2019', 'Silva of the north'),
  ];

  it('searches author, title and year', () => {
    expect(searchEntries(entries, 'silva 2019').map((e) => e.key)[0]).toBe('silva2019');
    expect(searchEntries(entries, 'lakes').map((e) => e.key)).toEqual(['silva2021']);
    expect(searchEntries(entries, 'nothing like it')).toEqual([]);
    expect(searchEntries(entries, '')).toHaveLength(3);
  });
});

const settings = (over: Partial<Settings> = {}): Settings => ({
  class: { name: 'article', options: [], place: { file: 'main.tex', line: 1, text: '\\documentclass{article}' } },
  usesChapters: false,
  files: ['main.tex'],
  packages: [],
  loaded: [],
  addAt: null,
  addHyperrefAt: null,
  language: null,
  graphicsPaths: [],
  ...over,
});
const BODY = '\\begin{document}\na\n\\end{document}\n';

describe('a first reference', () => {
  it.each([
    ['article', '\\bibliographystyle{plain}\n\\bibliography{references}'],
    ['beamer', '\\begin{frame}[allowframebreaks]{References}\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{frame}'],
  ] as const)('%s', (family, lines) => expect(bibliographyLines(family)).toBe(lines));

  it('is refused, with why', () => {
    const refusal = (kind: 'letter' | 'biblatex' | 'byHand' | 'noEnd' | 'fine'): string | null => {
      if (kind === 'letter') return bibliographyRefusal(settings({ class: { name: 'letter', options: [], place: { file: 'main.tex', line: 1, text: '' } } }), [BODY]);
      if (kind === 'biblatex') return bibliographyRefusal(settings({ loaded: ['biblatex'] }), [BODY]);
      if (kind === 'byHand') return bibliographyRefusal(settings(), [BODY.replace('a\n', '\\begin{thebibliography}{9}\n\\end{thebibliography}\n')]);
      if (kind === 'noEnd') return bibliographyRefusal(settings(), ['\\begin{document}\na\n% \\end{document}\n']);
      return bibliographyRefusal(settings(), [BODY]);
    };
    expect(refusal('letter')).toBe('noReferences');
    expect(refusal('biblatex')).toBe('biblatex');
    expect(refusal('byHand')).toBe('byHand');
    expect(refusal('noEnd')).toBe('noEnd');
    expect(refusal('fine')).toBeNull();
    expect(bibliographyRefusal(settings({ loaded: ['biblatex'] }), [`\\addbibresource{a.bib}\n${BODY}`])).toBeNull();
  });

  it('the lines go before \\end{document} of the root, once', () => {
    expect(whereTheyGo('main.tex', `x\n${BODY}`, 'article')).toEqual({
      file: 'main.tex',
      line: 4,
      expected: '\\end{document}',
      text: '\\bibliographystyle{plain}\n\\bibliography{references}',
      how: 'before',
    });
    expect(whereTheyGo('main.tex', `${BODY}\\bibliography{references}\n`, 'article')).toBeNull();
    expect(whereTheyGo('main.tex', 'no end', 'article')).toBeNull();
  });
});
