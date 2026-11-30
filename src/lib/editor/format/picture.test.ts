import { describe, expect, it } from 'vitest';
import type { Family } from './heading';
import { applied } from './inline';
import { mark, read } from './marks';
import { insertFigure, paragraphEnd, pictureLabel } from './picture';

const figure = (marked: string, written: string, label: string, family: Family): string => {
  const { text, from, to } = read(marked);
  const edit = insertFigure(text, from, to, written, label, family);
  if ('declined' in edit) return edit.declined;
  return mark({ text: applied(text, edit.changes), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) });
};

const FIGURE = (written: string, label: string, caret = '‸'): string =>
  `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${written}}\n  \\caption{${caret}}\n  \\label{${label}}\n\\end{figure}`;

describe('a figure', () => {
  it('goes after the paragraph, with the cursor in its caption', () => {
    expect(figure('First li‸ne\nsecond line.\n\nNext.', 'figures/a.png', 'fig:a', 'article')).toBe(
      `First line\nsecond line.\n\n${FIGURE('figures/a.png', 'fig:a')}\n\nNext.`,
    );
  });

  it('after the last paragraph, before what closes the document', () => {
    expect(figure('\\begin{document}\nWords‸ here.\n\\end{document}\n', 'a.png', 'fig:a', 'report')).toBe(
      `\\begin{document}\nWords here.\n\n${FIGURE('a.png', 'fig:a')}\n\n\\end{document}\n`,
    );
  });

  it('from a selection, after the paragraph of its end', () => {
    expect(figure('«One.\n\nTwo»\nmore.\n\nThree.', 'a.png', 'fig:a', 'article')).toBe(
      `One.\n\nTwo\nmore.\n\n${FIGURE('a.png', 'fig:a')}\n\nThree.`,
    );
  });

  it('on a blank line, there', () => {
    expect(figure('One.\n‸\nTwo.', 'a.png', 'fig:a', 'article')).toBe(`One.\n\n${FIGURE('a.png', 'fig:a')}\n\nTwo.`);
  });

  it('a paragraph ends where a list or a heading begins', () => {
    expect(paragraphEnd('Ab\n\\begin{itemize}', 1)).toBe(2);
    expect(paragraphEnd('Ab\nc\n\\section{x}', 0)).toBe(4);
    expect(paragraphEnd('Ab\nc\n\\end{frame}', 0)).toBe(4);
  });

  it('in a letter and a CV it is centred, with no caption or label', () => {
    for (const family of ['letter', 'moderncv'] as const) {
      expect(figure('Dear‸ Ana,\n\nBye.', 'sign.png', 'fig:sign', family)).toBe(
        'Dear Ana,\n\n\\begin{center}\n  \\includegraphics[width=0.8\\linewidth]{sign.png}\n\\end{center}\n\n‸Bye.',
      );
    }
  });

  it('in slides it is the same figure, inside the frame', () => {
    expect(figure('\\begin{frame}{A}\nWo‸rds.\n\\end{frame}', 'a.png', 'fig:a', 'beamer')).toBe(
      `\\begin{frame}{A}\nWords.\n\n${FIGURE('a.png', 'fig:a')}\n\n\\end{frame}`,
    );
  });

  it.each([
    ['inside a figure', '\\begin{figure}\nA‸\n\\end{figure}', 'inFloat'],
    ['inside a table', '\\begin{table}\nA‸\n\\end{table}', 'inFloat'],
    ['in a formula', '$a‸$', 'formula'],
    ['in a footnote', 'a\\footnote{b‸}', 'notHere'],
    ['in a caption', '\\caption{b‸}', 'notHere'],
    ['in a heading', '\\section{b‸}', 'notHere'],
    ['in verbatim', '\\begin{verbatim}\na‸\n\\end{verbatim}', 'verbatim'],
    ['in a comment', '% a‸', 'comment'],
    ['in the settings', '\\documentclass{article}\nA‸\n\\begin{document}\n\\end{document}', 'settings'],
    ['after \\end{document}', '\\begin{document}\n\\end{document}\nA‸', 'after'],
  ])('is declined %s', (_, marked, reason) => {
    expect(figure(marked, 'a.png', 'fig:a', 'article')).toBe(reason);
  });
});

describe('a label', () => {
  it('is made from the name and is never taken twice', () => {
    expect(pictureLabel('figures/field-site.png', new Set())).toBe('fig:field-site');
    expect(pictureLabel('figures/field-site.png', new Set(['fig:field-site']))).toBe('fig:field-site-2');
    expect(pictureLabel('figures/field-site.png', new Set(['fig:field-site', 'fig:field-site-2']))).toBe('fig:field-site-3');
    expect(pictureLabel('Plot_A.v2.pdf', new Set())).toBe('fig:plot-a-v2');
    expect(pictureLabel('figures/.png', new Set())).toBe('fig:picture');
  });
});
