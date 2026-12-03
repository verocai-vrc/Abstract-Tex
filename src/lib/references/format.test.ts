import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { escapeLatex, breakableAddress } from './latex';
import { formatDocument, formatOne, formatReferences, writtenId, type Written } from './format';
import type { CslItem } from '../ipc';

// The items are what Rust sends: made by `cargo run -p texbib --example csl_json` from the brainstorm's
// `.bib` files (`crates/texbib/tests/csl-examples/`).
const items = (set: string): CslItem[] =>
  JSON.parse(readFileSync(new URL(`./test-items/${set}.json`, import.meta.url), 'utf8')) as CslItem[];
const apa = items('apa');
const ieee = items('ieee');

/** The LaTeX made, read back with the brainstorm's marks: `*italic*`, `**bold**`. */
function marks(latex: string): string {
  return latex
    .replace(/\\allowbreak\{\}/g, '')
    .replace(/\\emph\{([^{}]*)\}/g, '*$1*')
    .replace(/\\textbf\{([^{}]*)\}/g, '**$1**')
    .replace(/\\abxlabel\{([^{}]*)\}/g, '$1 ')
    .replace(/\\([&%_#$])/g, '$1')
    .replace(/~/g, ' ');
}

const p = (keys: string, suffix?: string): Written => ({ form: 'parens', keys: keys.split(','), suffix });
const n = (keys: string, suffix?: string): Written => ({ form: 'name', keys: keys.split(','), suffix });

function cite(set: CslItem[], style: 'apa' | 'ieee' | 'abnt', cited: Written[]) {
  const made = formatDocument({ style, items: set, cited }, 'latex');
  return {
    texts: cited.map((written) => marks(made.citations.get(writtenId(written)) ?? '(none)')),
    list: made.list.map((entry) => marks(entry.text)),
    missing: made.missing,
  };
}

describe('APA 7, the manual’s examples', () => {
  const cited = [
    p('grady2019'),
    n('grady2019'),
    p('jackson2019', 'p.~12'),
    n('jackson2019', 'p. 12'),
    p('kalnay2003'),
    n('kalnay2003'),
    p('who2018'),
    p('smith2019a'),
    p('smith2019b'),
    p('sapolsky2017,aron2019'),
    p('bologna2019'),
    p('jerrentrup2018'),
    p('zambrano2016'),
  ];
  const made = cite(apa, 'apa', cited);

  it('makes each citation as the manual prints it', () => {
    expect(made.texts).toEqual([
      '(Grady et al., 2019)',
      'Grady et al. (2019)',
      '(Jackson, 2019, p. 12)',
      'Jackson (2019, p. 12)',
      '(Kalnay & Cai, 2003)',
      'Kalnay and Cai (2003)',
      '(World Health Organization, 2018)',
      '(Smith, 2019a)',
      '(Smith, 2019b)',
      '(Aron et al., 2019; Sapolsky, 2017)',
      '(Bologna, 2019)',
      '(Jerrentrup et al., 2018)',
      '(Zambrano-Vazquez, 2016)',
    ]);
  });

  it('makes the list as the manual prints it, sorted by author', () => {
    const expected = readFileSync(new URL('./test-items/apa.expected', import.meta.url), 'utf8')
      .split('## Reference list')[1]!
      .split('\n')
      .slice(1)
      .filter((line) => line.trim() !== '');
    expect(made.list).toEqual(expected);
  });
});

describe('IEEE, its reference guide’s examples', () => {
  const cited = [
    p('liu1997'),
    p('klaus1986'),
    p('payne1985,williams1993'),
    p('liu1997,klaus1986,chen1993'),
    p('many2020', 'p.~12'),
    n('klaus1986'),
  ];
  const made = cite(ieee, 'ieee', cited);

  it('numbers references by first citation and makes the name form from the names', () => {
    expect(made.texts).toEqual(['[1]', '[2]', '[3], [4]', '[1], [2], [5]', '[6, p. 12]', 'Klaus and Horn [2]']);
  });

  it('makes the list in citation order', () => {
    const expected = readFileSync(new URL('./test-items/ieee.expected', import.meta.url), 'utf8')
      .split('## Reference list')[1]!
      .split('\n')
      .slice(1)
      .filter((line) => line.trim() !== '');
    expect(made.list).toEqual(expected);
  });
});

describe('what the author types', () => {
  it('prints an optional text that is not a page as typed, LaTeX and all', () => {
    const made = formatDocument(
      { style: 'apa', items: apa, cited: [{ form: 'parens', keys: ['kalnay2003'], prefix: 'see', suffix: 'chap.~2' }] },
      'latex',
    );
    expect([...made.citations.values()]).toEqual(['(see Kalnay \\& Cai, 2003, chap.~2)']);
  });

  it("puts the author's text back as typed, whatever dollar signs and quotes it has", () => {
    // `$'` and `$&` mean something to `String.replace` when the text is given as a replacement string.
    const made = formatDocument(
      { style: 'apa', items: apa, cited: [{ form: 'parens', keys: ['kalnay2003'], prefix: "see $\\alpha$'s", suffix: 'at $&' }] },
      'latex',
    );
    expect([...made.citations.values()]).toEqual(["(see $\\alpha$'s Kalnay \\& Cai, 2003, at $&)"]);
  });

  it('reads a page range with two hyphens as a range', () => {
    expect(formatOne('apa', apa, p('kalnay2003', 'pp.~528--529'), 'text')).toBe('(Kalnay & Cai, 2003, pp. 528–529)');
  });

  it('leaves a citation with a key that has no reference out, and says which keys are missing', () => {
    const made = formatDocument({ style: 'apa', items: apa, cited: [p('kalnay2003'), p('nobody2020,kalnay2003')] }, 'latex');
    expect(made.missing).toEqual(['nobody2020']);
    expect(made.citations.has(writtenId(p('nobody2020,kalnay2003')))).toBe(false);
    expect(made.list).toHaveLength(1);
  });

  it('lists every reference for \\nocite{*}, and none that is not cited otherwise', () => {
    expect(formatDocument({ style: 'apa', items: apa, cited: [p('kalnay2003')] }, 'latex').list).toHaveLength(1);
    expect(formatDocument({ style: 'apa', items: apa, cited: [p('kalnay2003')], all: true }, 'latex').list).toHaveLength(apa.length);
  });

  it('makes HTML for the windows, escaping what the author typed', () => {
    const one = formatOne('apa', apa, { form: 'parens', keys: ['kalnay2003'], suffix: 'a <b> & c' }, 'html');
    expect(one).toBe('(Kalnay &#38; Cai, 2003, a &#60;b&#62; &#38; c)');
    expect(formatReferences('apa', apa, 'html').length).toBe(apa.length);
  });
});

describe('escapeLatex', () => {
  it('writes each of TeX’s special characters so it prints as itself', () => {
    expect(escapeLatex('a & b % c $ d # e _ f { g } h ~ i ^ j \\ k l')).toBe(
      'a \\& b \\% c \\$ d \\# e \\_ f \\{ g \\} h \\textasciitilde{} i \\textasciicircum{} j \\textbackslash{} k~l',
    );
  });

  it('lets an address break after its slashes and dots', () => {
    expect(breakableAddress('https://doi.org/10.1/x')).toBe(
      'https:/\\allowbreak{}/\\allowbreak{}doi.\\allowbreak{}org/\\allowbreak{}10.\\allowbreak{}1/\\allowbreak{}x',
    );
  });
});

describe('speed', () => {
  const many: CslItem[] = Array.from({ length: 300 }, (_, i) => ({
    ...apa[i % apa.length]!,
    id: `ref${i}`,
    author: [{ family: `Author${i}`, given: 'A.' }],
    title: `Title number ${i}`,
  }));
  const cited: Written[] = Array.from({ length: 1000 }, (_, i) =>
    i % 3 === 0 ? n(`ref${i % 300}`) : p(`ref${i % 300}`, i % 5 === 0 ? `p.~${i}` : undefined),
  );

  // Measured alone on the Linux machine: 0.88 s (the design's 0.5 s is met only by the incremental path below);
  // 1.7 s with the whole suite running beside it. The bound here catches a regression, not the target.
  it('formats 300 references and 1,000 citations, once the style is built, in seconds, not tens of them', () => {
    formatDocument({ style: 'apa', items: apa, cited: [p('kalnay2003')] }, 'latex'); // builds APA's engine
    const started = performance.now();
    const made = formatDocument({ style: 'apa', items: many, cited }, 'latex');
    const took = performance.now() - started;
    expect(made.list).toHaveLength(300);
    expect(took).toBeLessThan(5000);
  });

  it('formats only what is new when the references and the order they are cited in are the same', () => {
    formatDocument({ style: 'apa', items: many, cited }, 'latex');
    const started = performance.now();
    const made = formatDocument({ style: 'apa', items: many, cited: [...cited, p('ref7', 'p.~99')] }, 'latex');
    const took = performance.now() - started;
    expect(made.citations.get(writtenId(p('ref7', 'p.~99')))).toBe('(Author7, 2019, p.~99)'.replace('p.~99', 'p. 99'));
    expect(took).toBeLessThan(50);
  });

  it('sees a reference that changed, with the engine kept', () => {
    const before = formatOne('apa', apa, p('kalnay2003'), 'text');
    const changed = apa.map((item) => (item.id === 'kalnay2003' ? { ...item, issued: { 'date-parts': [[2004]] } } : item));
    expect(before).toBe('(Kalnay & Cai, 2003)');
    expect(formatOne('apa', changed, p('kalnay2003'), 'text')).toBe('(Kalnay & Cai, 2004)');
  });
});
