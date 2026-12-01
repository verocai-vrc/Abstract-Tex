import { describe, expect, it } from 'vitest';
import type { Family } from './heading';
import { applied } from './inline';
import { mark, read } from './marks';
import { insertFigure, paragraphEnd, pictureAt, pictureLabel, replacePicture, setPictureSize, type PictureSize } from './picture';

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

  it('with the cursor where another figure or a list begins, it goes after that one, not into it', () => {
    const other = '\\begin{figure}[h]\n\\centering\n\\includegraphics{b}\n\\caption{B.}\n\\end{figure}';
    expect(figure(`One.\n\n‸${other}\n`, 'a.png', 'fig:a', 'article')).toBe(`One.\n\n${other}\n\n${FIGURE('a.png', 'fig:a')}\n`);
    const list = '\\begin{itemize}\n\\item A\n\\end{itemize}';
    expect(figure(`‸${list}\nNext.`, 'a.png', 'fig:a', 'article')).toBe(`${list}\n\n${FIGURE('a.png', 'fig:a')}\n\nNext.`);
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
    ['inside a minipage', '\\begin{minipage}{0.5\\linewidth}\nSome te‸xt.\n\\end{minipage}', 'inBox'],
    ['in a table\'s cell', '\\begin{center}\n\\begin{tabular}{ll}\na‸ & b \\\\\n\\end{tabular}\n\\end{center}', 'inBox'],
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

describe('a picture near the cursor', () => {
  const sized = (marked: string, size: PictureSize): string => {
    const { text, from, to } = read(marked);
    const edit = setPictureSize(text, from, to, size);
    if ('declined' in edit) return edit.declined;
    return mark({ text: applied(text, edit.changes), from: edit.anchor, to: edit.head });
  };

  it.each([
    ['medium', '\\includegraphics{a.png}‸', '\\includegraphics[width=0.8\\linewidth]{a.png}‸'],
    ['small', '\\includegraphics[width=0.8\\linewidth,angle=90]{a}‸', '\\includegraphics[width=0.5\\linewidth,angle=90]{a}‸'],
    ['full', '\\includegraphics[scale=0.3, trim=1 2 3 4, clip]{a}‸', '\\includegraphics[width=1\\linewidth, trim=1 2 3 4, clip]{a}‸'],
    ['small', '\\includegraphics[angle=90]{a}‸', '\\includegraphics[width=0.5\\linewidth,angle=90]{a}‸'],
    ['medium', '\\includegraphics[height=3cm,width=2cm]{a}‸', '\\includegraphics[width=0.8\\linewidth]{a}‸'],
    ['small', '\\includegraphics[]{a}‸', '\\includegraphics[width=0.5\\linewidth]{a}‸'],
  ] as const)('is made %s', (size, marked, expected) => {
    expect(sized(marked, size)).toBe(expected);
  });

  it('from the caption of a figure, its picture is the one changed', () => {
    const figure = '\\begin{figure}\n  \\includegraphics{a}\n  \\includegraphics{b}\n  \\caption{Ri‸ver}\n\\end{figure}';
    expect(sized(figure, 'small')).toBe(figure.replace('\\includegraphics{a}', '\\includegraphics[width=0.5\\linewidth]{a}'));
  });

  it('from the caption, a picture put out of use with % is passed over (S19 review)', () => {
    const figure = '\\begin{figure}\n  % \\includegraphics{old.png}\n  \\includegraphics[width=3cm]{new.png}\n  \\caption{Ri‸ver}\n\\end{figure}';
    expect(sized(figure, 'small')).toBe(figure.replace('[width=3cm]', '[width=0.5\\linewidth]'));
  });

  it('on its own line, the cursor anywhere on that line', () => {
    expect(sized('A‸ \\includegraphics{a}\n\\includegraphics{b}', 'full')).toBe('A‸ \\includegraphics[width=1\\linewidth]{a}\n\\includegraphics{b}');
  });

  it('the size marked is the one written, and none for width=5cm', () => {
    const size = (text: string) => pictureAt(text, text.length, text.length)?.size;
    expect(size('\\includegraphics[width=0.5\\linewidth]{a}')).toBe('small');
    expect(size('\\includegraphics[width=0.8\\textwidth]{a}')).toBe('medium');
    expect(size('\\includegraphics[width=\\linewidth]{a}')).toBe('full');
    expect(size('\\includegraphics[width=1\\linewidth]{a}')).toBe('full');
    expect(size('\\includegraphics[width=5cm]{a}')).toBeNull();
    expect(size('\\includegraphics{a}')).toBeNull();
  });

  it('replace swaps the name only', () => {
    const { text, from, to } = read('\\includegraphics[width=0.5\\linewidth]{figures/a.png}‸');
    const edit = replacePicture(text, from, to, 'figures/b.jpg');
    expect('declined' in edit ? edit.declined : applied(text, edit.changes)).toBe('\\includegraphics[width=0.5\\linewidth]{figures/b.jpg}');
  });

  it('is declined with no picture near: noPicture', () => {
    expect(sized('Words‸ % \\includegraphics{a}', 'small')).toBe('noPicture');
    expect(sized('Words‸ here.\n\\includegraphics{a}', 'small')).toBe('noPicture');
    const { text, from, to } = read('Wo‸rds');
    expect(replacePicture(text, from, to, 'a.png')).toEqual({ declined: 'noPicture' });
    expect(pictureAt(text, from, to)).toBeNull();
  });
});
