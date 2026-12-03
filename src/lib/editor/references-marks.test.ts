import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import type { BibliographyIndex, Diagnostic } from '../ipc';
import { markAt, missingFrom, nameRanges, referenceMarks, referenceMarksField, setMissing, type Missing } from './references-marks';

const shown = (text: string, ranges: { from: number; to: number }[]): string[] => ranges.map(({ from, to }) => text.slice(from, to));

describe('nameRanges', () => {
  it('finds every key of every citation command and every label of every reference command', () => {
    const text = 'As \\citep[see][p.~3]{ silva2019 , eco2016} and \\Citet*{knuth} say, in~\\cref{fig:a,tab:b} and \\eqref{eq:1}.';
    const ranges = nameRanges(text);
    expect(ranges.filter((each) => each.kind === 'citation').map((each) => each.name)).toEqual(['silva2019', 'eco2016', 'knuth']);
    expect(ranges.filter((each) => each.kind === 'label').map((each) => each.name)).toEqual(['fig:a', 'tab:b', 'eq:1']);
    expect(shown(text, ranges)).toEqual(['silva2019', 'eco2016', 'knuth', 'fig:a', 'tab:b', 'eq:1']);
  });

  it('skips comments and \\verb, as the lost letters do', () => {
    const text = '% \\cite{commented}\n50\\% \\cite{real} \\verb|\\cite{code}| \\\\% \\ref{after}\n';
    expect(nameRanges(text).map((each) => each.name)).toEqual(['real']);
  });

  it('reads a command whose braces are not closed on the line as nothing', () => {
    expect(nameRanges('\\cite{silva2019\nand more')).toEqual([]);
  });
});

describe('referenceMarks', () => {
  const missing: Missing = { keys: new Set(['silva2019']), labels: new Set(['fig:map', 'fig:old']) };

  it('marks only the names that are missing', () => {
    const text = '\\cite{eco2016,silva2019} in \\ref{fig:map} and \\ref{fig:ok}.';
    expect(shown(text, referenceMarks(text, missing))).toEqual(['silva2019', 'fig:map']);
  });

  it('does not mark a label this text now gives, though the last build missed it', () => {
    const text = '\\ref{fig:old} \\label{fig:old}';
    expect(referenceMarks(text, missing)).toEqual([]);
  });

  it('reads nothing when nothing is missing', () => {
    expect(referenceMarks('\\cite{silva2019}', { keys: new Set(), labels: new Set() })).toEqual([]);
  });
});

describe('missingFrom', () => {
  it('takes the keys no reference has, even ignoring capitals, and the labels the build could not find', () => {
    const index = {
      entries: [{ key: 'eco2016' }, { key: 'Knuth1984' }],
      citations: [
        { key: 'eco2016', file: 'main.tex', line: 1 },
        { key: 'knuth1984', file: 'main.tex', line: 2 },
        { key: 'silva2019', file: 'main.tex', line: 3 },
      ],
    } as unknown as BibliographyIndex;
    const diagnostics = [
      { rule: 'undefined-reference', rawMessage: "LaTeX Warning: Reference `fig:map' on page 1 undefined on input line 12." },
      { rule: 'undefined-citation', rawMessage: "LaTeX Warning: Citation `x' on page 1 undefined on input line 3." },
    ] as Diagnostic[];
    const missing = missingFrom(index, diagnostics);
    expect([...missing.keys]).toEqual(['silva2019']);
    expect([...missing.labels]).toEqual(['fig:map']);
    expect([...missingFrom(null, []).keys]).toEqual([]);
  });
});

describe('the field', () => {
  it('draws the marks when told what is missing, and forgets one whose name is typed over', () => {
    let state = EditorState.create({ doc: 'See \\cite{silva2019}.', extensions: [referenceMarksField] });
    state = state.update({ effects: setMissing.of({ keys: new Set(['silva2019']), labels: new Set() }) }).state;
    const at = state.doc.toString().indexOf('silva') + 2;
    expect(markAt(state, at)?.name).toBe('silva2019');
    // A key mended by hand is no longer the missing one, before any build says so.
    state = state.update({ changes: { from: at, to: at + 1, insert: 'L' } }).state;
    expect(markAt(state, at)).toBeNull();
  });
});
