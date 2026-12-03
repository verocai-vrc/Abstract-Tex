import { describe, expect, it } from 'vitest';
import type { BibliographyIndex, Diagnostic } from '../ipc';
import { placeMark, printedFor, wantedPlaces, type PrintedText } from './marks';

/** A piece of a page's text as pdf.js gives it, at a baseline `y` points from the top. */
const piece = (str: string, x: number, y: number, size = 10): PrintedText => ({ str, x, y, width: str.length * size * 0.5, height: size });

describe('placeMark', () => {
  const page = [
    piece('Earlier text, cited ', 72, 100),
    piece('silva2019?', 172, 100),
    piece(' and more.', 222, 100),
    piece('A line with [?] and [ ? ] in it.', 72, 112),
    piece('Far below: silva2019?', 72, 400),
  ];

  it('finds what LaTeX printed on the printed lines the citation is set on, and nowhere else', () => {
    const rect = placeMark([100], page, ['silva2019?'], 0)!;
    expect(rect.x).toBeCloseTo(172);
    expect(rect.width).toBeCloseTo(50);
    expect(rect.y).toBeLessThan(100);
    expect(rect.y + rect.height).toBeGreaterThan(100);
    // The same words far down the page are another line's.
    expect(placeMark([400], page, ['silva2019?'], 1)).toBeNull();
  });

  it('takes the nth printed for the nth written, spaces or not', () => {
    const first = placeMark([112], page, ['[?]'], 0)!;
    const second = placeMark([112], page, ['[?]'], 1)!;
    expect(second.x).toBeGreaterThan(first.x);
    expect(placeMark([112], page, ['[?]'], 2)).toBeNull();
  });

  it('tries what may have been printed in order, and finds nothing rather than a wrong place', () => {
    expect(placeMark([100, 112], page, ['(?)', '[?]'], 0)?.y).toBeGreaterThan(100);
    expect(placeMark([100], page, ['??'], 0)).toBeNull();
    expect(placeMark([], page, ['silva2019?'], 0)).toBeNull();
  });

  it('reads a citation broken across two pieces of text', () => {
    const split = [piece('see [', 72, 50), piece('?', 97, 50), piece(']', 102, 50)];
    const rect = placeMark([50], split, ['[?]'], 0)!;
    expect(rect.x).toBeCloseTo(92);
    expect(rect.x + rect.width).toBeCloseTo(107);
  });
});

describe('wantedPlaces', () => {
  const index = {
    entries: [{ key: 'eco2016' }],
    citations: [
      { key: 'silva2019', file: 'main.tex', line: 3 },
      { key: 'eco2016', file: 'main.tex', line: 3 },
      { key: 'nobody', file: 'main.tex', line: 3 },
      { key: 'silva2019', file: 'ch1.tex', line: 9 },
    ],
  } as unknown as BibliographyIndex;
  const diagnostics = [
    { rule: 'undefined-reference', file: 'main.tex', line: 3, rawMessage: "LaTeX Warning: Reference `fig:map' on page 1 undefined on input line 3." },
  ] as Diagnostic[];

  it('lists each missing citation and broken cross-reference where it is written, counting those on one line', () => {
    const places = wantedPlaces(index, diagnostics, (each) => ({ file: each.file, line: each.line }));
    expect(places.map((each) => `${each.file}:${each.line} ${each.kind} ${each.name} #${each.nth}`)).toEqual([
      'main.tex:3 citation silva2019 #0',
      'main.tex:3 citation nobody #1',
      'ch1.tex:9 citation silva2019 #0',
      'main.tex:3 label fig:map #0',
    ]);
  });

  it('looks for the key and a question mark in an app style, and for what LaTeX prints otherwise', () => {
    expect(printedFor('citation', 'silva2019', 'apa')).toEqual(['silva2019?']);
    expect(printedFor('citation', 'silva2019', 'own')).toEqual(['[?]', '(?)', '??', 'silva2019']);
    expect(printedFor('label', 'fig:map', 'apa')).toEqual(['??']);
  });
});
