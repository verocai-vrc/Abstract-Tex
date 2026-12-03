import { describe, expect, it } from 'vitest';
import type { Diagnostic, Finding } from './ipc';
import { countsOf, kindOfDiagnostic, kindOfFinding, nextSpot, problemsFrom, withPlaceholders, type Spot } from './problems';

const diagnostic = (over: Partial<Diagnostic>): Diagnostic =>
  ({ title: 't', explanation: 'e', line: 1, file: 'main.tex', openFiles: ['main.tex'], severity: 'warning', rule: null, rawMessage: '', fix: null, ...over }) as Diagnostic;
const finding = (rule: string, file: string, line: number | null): Finding => ({
  rule,
  severity: 'warning',
  message: rule,
  jump: line === null ? { kind: 'bibEntry', file, span: { start: 0, end: 1 } } : { kind: 'texLine', file, line },
  fix: null,
});

describe('kinds', () => {
  it('counts the build errors and lost letters as the PDF, a broken cross-reference as references', () => {
    expect(kindOfDiagnostic(diagnostic({ severity: 'error', rule: 'missing-dollar' }))).toBe('pdf');
    expect(kindOfDiagnostic(diagnostic({ rule: 'lost-letter' }))).toBe('pdf');
    expect(kindOfDiagnostic(diagnostic({ rule: 'undefined-reference' }))).toBe('references');
    expect(kindOfDiagnostic(diagnostic({ rule: 'overfull-hbox' }))).toBe('small');
  });

  it("drops the log's undefined citation: the index counts it", () => {
    expect(kindOfDiagnostic(diagnostic({ rule: 'undefined-citation' }))).toBeNull();
  });

  it("lists the index's findings as references, but not a reference nobody cites, nor a dash an app style writes", () => {
    for (const rule of ['undefined-citation', 'missing-field', 'duplicate-doi', 'missing-bib-file', 'citation-case']) {
      expect(kindOfFinding(finding(rule, 'main.tex', 1), true), rule).toBe('references');
    }
    expect(kindOfFinding(finding('never-cited', 'r.bib', null), false)).toBeNull();
    expect(kindOfFinding(finding('page-range-dash', 'r.bib', null), true)).toBeNull();
    expect(kindOfFinding(finding('page-range-dash', 'r.bib', null), false)).toBe('references');
  });
});

describe('the list', () => {
  const order = ['main.tex', 'ch1.tex', 'r.bib'];
  const problems = problemsFrom({
    diagnostics: [
      diagnostic({ severity: 'error', rule: 'x', file: 'ch1.tex', line: 9 }),
      diagnostic({ rule: 'undefined-citation', file: 'main.tex', line: 3 }),
      diagnostic({ rule: 'overfull-hbox', file: 'main.tex', line: 2 }),
    ],
    findings: [finding('missing-field', 'r.bib', null), finding('undefined-citation', 'main.tex', 3), finding('never-cited', 'r.bib', null)],
    appStyle: true,
    place: (each) => ({ file: each.file, line: each.line }),
    order,
  });

  it('is in reading order, file by file and line by line', () => {
    expect(problems.map((each) => `${each.kind} ${each.file}:${each.line}`)).toEqual([
      'small main.tex:2',
      'references main.tex:3',
      'pdf ch1.tex:9',
      'references r.bib:null',
    ]);
  });

  it('is counted by kind, the small things not', () => {
    expect(countsOf(problems)).toEqual({ pdf: 1, references: 2, writing: 0 });
  });
});

describe('F8 and Shift F8', () => {
  const order = ['main.tex', 'ch1.tex'];
  const spots: Spot[] = [
    { file: 'main.tex', line: 3 },
    { file: 'main.tex', line: 8 },
    { file: 'ch1.tex', line: 1 },
  ];

  it('go to the next and the one before, across files, wrapping round', () => {
    const at = (file: string, line: number, direction: 1 | -1) => nextSpot(spots, order, { file, line }, direction);
    expect(at('main.tex', 3, 1)).toBe(spots[1]);
    expect(at('main.tex', 5, 1)).toBe(spots[1]);
    expect(at('main.tex', 9, 1)).toBe(spots[2]);
    expect(at('ch1.tex', 1, 1)).toBe(spots[0]);
    expect(at('main.tex', 8, -1)).toBe(spots[0]);
    expect(at('ch1.tex', 1, -1)).toBe(spots[1]);
    expect(at('main.tex', 3, -1)).toBe(spots[2]);
    expect(nextSpot(spots, order, null, -1)).toBe(spots[2]);
    expect(nextSpot([], order, null, 1)).toBeNull();
  });

  it('visit placeholders and problems together, in reading order', () => {
    const problems = problemsFrom({
      diagnostics: [diagnostic({ severity: 'error', file: 'ch1.tex', line: 4 })],
      findings: [],
      appStyle: false,
      place: (each) => ({ file: each.file, line: each.line }),
      order,
    });
    const together = withPlaceholders(problems, new Map([['main.tex', [2]], ['ch1.tex', [7]]]), order);
    expect(together.map((spot) => `${spot.file}:${spot.line}${spot.problem ? ' problem' : ''}`)).toEqual([
      'main.tex:2',
      'ch1.tex:4 problem',
      'ch1.tex:7',
    ]);
  });
});
