import { describe, expect, it } from 'vitest';
import type { Settings } from '../../ipc';
import { applied, type Edit } from './inline';
import { insertReference, labelFor, labelled, labelsIn, referenceTo, scanTargets, type Target } from './targets';

const settings: Settings = {
  class: null,
  usesChapters: false,
  files: [],
  packages: [],
  loaded: [],
  addAt: null,
  addHyperrefAt: null,
  language: null,
  graphicsPaths: [],
};

const target = (kind: Target['kind'], title = 'T'): Target => ({ kind, title, line: 1, label: null, labelAt: null });
const section = target('section');

/** The text once a target's label is made, as the controller makes it. */
function withLabel(text: string, found: Target, label: string): string {
  const edit = labelled({ ...found.labelAt!, file: 'main.tex' }, label);
  const lines = text.split('\n');
  expect(lines[edit.line - 1]).toBe(edit.expected);
  lines[edit.line - 1] = edit.text;
  return lines.join('\n');
}

describe('scanTargets', () => {
  it('finds headings, captioned figures and tables and numbered formulas, with their labels, not in comments', () => {
    const text = [
      '\\chapter{Rivers}\\label{ch:rivers}',
      '\\section{Method}',
      '% \\section{Not this}',
      '\\subsection[Short]{The \\emph{long} one}',
      '\\label{sec:long}',
      '\\begin{figure}',
      '  \\includegraphics{a}',
      '  \\caption{A map}',
      '\\end{figure}',
      '\\begin{figure}',
      '  \\includegraphics{b}',
      '\\end{figure}',
      '\\begin{table}',
      '  \\caption{Counts}\\label{tab:counts}',
      '\\end{table}',
      '\\begin{equation}',
      '  E = mc^2',
      '\\end{equation}',
    ].join('\n');
    const found = scanTargets(text);
    expect(found.map((t) => [t.kind, t.title, t.line, t.label])).toEqual([
      ['chapter', 'Rivers', 1, 'ch:rivers'],
      ['section', 'Method', 2, null],
      ['section', 'The \\emph{long} one', 4, 'sec:long'],
      ['figure', 'A map', 6, null],
      ['table', 'Counts', 13, 'tab:counts'],
      ['formula', 'E = mc^2', 16, null],
    ]);
    expect(found[0]!.labelAt).toBeNull();
  });

  it('a starred heading, \\[ \\] and align* cannot be referred to', () => {
    const text = '\\section*{Thanks}\n\\[ x \\]\n\\begin{align*}\na &= b\n\\end{align*}\n\\begin{equation*}\ny\n\\end{equation*}\n';
    expect(scanTargets(text)).toEqual([]);
  });

  it('a label is made at the end of the heading’s line, after the caption, or after \\begin{equation}', () => {
    const text = [
      '\\section{Method} % how',
      '\\begin{figure}',
      '  \\caption{A {nested} map} more',
      '\\end{figure}',
      '\\begin{align}',
      '  a &= b',
      '\\end{align}',
    ].join('\n');
    const [heading, figure, formula] = scanTargets(text);
    let made = withLabel(text, heading!, 'sec:method');
    made = withLabel(made, figure!, 'fig:map');
    made = withLabel(made, formula!, 'eq:a');
    expect(made.split('\n')).toEqual([
      '\\section{Method}\\label{sec:method} % how',
      '\\begin{figure}',
      '  \\caption{A {nested} map}\\label{fig:map} more',
      '\\end{figure}',
      '\\begin{align}\\label{eq:a}',
      '  a &= b',
      '\\end{align}',
    ]);
    expect(scanTargets(made).map((t) => t.label)).toEqual(['sec:method', 'fig:map', 'eq:a']);
  });

  it('a heading’s label is on its line or alone on the next, not further among words', () => {
    expect(scanTargets('\\section{A}\nWords \\label{other} here.\n')[0]!.label).toBeNull();
  });

  it('a heading whose title runs past its line cannot be given a label', () => {
    expect(scanTargets('\\section{A long\ntitle}\n')[0]?.labelAt ?? null).toBeNull();
  });
});

describe('labelFor', () => {
  it.each([
    ['A “study” of São Paulo', 'sec:a-study-of-sao-paulo'],
    ['$x$', 'sec:1'],
    ['Method', 'sec:method-2'],
  ])('%s', (title, label) => {
    expect(labelFor(target('section', title), new Set(['sec:method']))).toBe(label);
  });

  it.each([
    ['part', 'part:t'],
    ['chapter', 'ch:t'],
    ['figure', 'fig:t'],
    ['table', 'tab:t'],
    ['formula', 'eq:1'],
  ] as const)('a %s', (kind, label) => {
    expect(labelFor(target(kind), new Set())).toBe(label);
  });

  it('a long title is cut at a word', () => {
    expect(labelFor(target('section', 'What the rivers of the south carried in the dry years of the long drought'), new Set())).toBe(
      'sec:what-the-rivers-of-the-south-carried',
    );
  });

  it('the labels a text has', () => {
    expect([...labelsIn('\\label{a} % \\label{b}\n\\label{ c }')]).toEqual(['a', 'c']);
  });
});

describe('referenceTo', () => {
  it.each([
    ['section', 'Section~\\ref{l}'],
    ['figure', 'Figure~\\ref{l}'],
    ['formula', 'Equation~(\\ref{l})'],
    ['chapter', 'Chapter~\\ref{l}'],
    ['table', 'Table~\\ref{l}'],
    ['part', 'Part~\\ref{l}'],
  ] as const)('%s', (kind, written) => {
    expect(referenceTo(target(kind), 'l', settings)).toBe(written);
  });

  it('a formula uses \\eqref where amsmath is loaded', () => {
    expect(referenceTo(target('formula'), 'l', { ...settings, loaded: ['amsmath'] })).toBe('Equation~\\eqref{l}');
  });

  it('the word is in the document’s language', () => {
    expect(referenceTo(section, 'l', { ...settings, language: 'brazil' })).toBe('Seção~\\ref{l}');
    expect(referenceTo(target('figure'), 'l', { ...settings, language: 'ngerman' })).toBe('Abbildung~\\ref{l}');
    expect(referenceTo(target('table'), 'l', { ...settings, language: 'french' })).toBe('Tableau~\\ref{l}');
    expect(referenceTo(target('chapter'), 'l', { ...settings, language: 'spanish' })).toBe('Capítulo~\\ref{l}');
    expect(referenceTo(target('formula'), 'l', { ...settings, language: 'italian' })).toBe('Equazione~(\\ref{l})');
    expect(referenceTo(section, 'l', { ...settings, language: 'portuguese' })).toBe('Seção~\\ref{l}');
    expect(referenceTo(section, 'l', { ...settings, language: 'dutch' })).toBe('Section~\\ref{l}');
  });
});

describe('insertReference', () => {
  it('writes the reference after the selection, among words', () => {
    const text = 'As said in \n';
    const edit = insertReference(text, 11, 11, 'Section~\\ref{l}') as Edit;
    expect(applied(text, edit.changes)).toBe('As said in Section~\\ref{l}\n');
    expect(edit.anchor).toBe(26);
  });

  // S18.19: typed straight after a word, it is not glued to it: "As inChapter 2" was printed.
  it('stands a space from a word it would touch', () => {
    const text = 'As in\n';
    const edit = insertReference(text, 5, 5, 'Chapter~\\ref{l}') as Edit;
    expect(applied(text, edit.changes)).toBe('As in Chapter~\\ref{l}\n');
    expect(edit.anchor).toBe(5 + ' Chapter~\\ref{l}'.length);
    expect(applied('(see', (insertReference('(see', 4, 4, 'x') as Edit).changes)).toBe('(see x');
    expect(applied('(', (insertReference('(', 1, 1, 'x') as Edit).changes)).toBe('(x');
  });

  it('is declined in a formula', () => {
    expect(insertReference('$x + y$', 3, 3, 'Section~\\ref{l}')).toEqual({ declined: 'formula' });
  });
});
