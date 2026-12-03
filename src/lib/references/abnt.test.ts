import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { formatDocument, writtenId, type Written } from './format';
import type { CslItem } from '../ipc';

// Our ABNT style (S21.5) against NBR 10520:2023 for citations and NBR 6023:2025 for the list: the brainstorm's
// examples (`test-items/abnt.expected`), taken from the standards' own examples as university library guides
// reproduce them. A failing example is a bug in `styles/abnt.csl` or in `format.ts`, never "close enough".

const abnt = JSON.parse(readFileSync(new URL('./test-items/abnt.json', import.meta.url), 'utf8')) as CslItem[];

function marks(latex: string): string {
  return latex
    .replace(/\\allowbreak\{\}/g, '')
    .replace(/\\emph\{([^{}]*)\}/g, '*$1*')
    .replace(/\\textbf\{([^{}]*)\}/g, '**$1**')
    .replace(/\\([&%_#$])/g, '$1')
    .replace(/~/g, ' ');
}

const p = (keys: string, suffix?: string): Written => ({ form: 'parens', keys: keys.split(','), suffix });
const n = (keys: string, suffix?: string): Written => ({ form: 'name', keys: keys.split(','), suffix });

describe('ABNT, NBR 10520:2023: citations', () => {
  const cited = [
    p('luck2010'),
    n('luck2010'),
    p('santos2007', 'p.~12'),
    n('santos2007', 'p.~12'),
    p('marconi2017'),
    n('marconi2017'),
    p('cervo2007'),
    n('cervo2007'),
    p('moura2018'),
    p('abnt2018'),
    p('silva2019a'),
    p('silva2019b'),
    p('luck2010,eco2016'),
  ];
  const made = formatDocument({ style: 'abnt', items: abnt, cited }, 'latex');
  const texts = cited.map((written) => marks(made.citations.get(writtenId(written)) ?? '(none)'));

  it('writes names in upper and lower case, as 10520:2023 does', () => {
    expect(texts).toEqual([
      '(Luck, 2010)',
      'Luck (2010)',
      '(Santos, 2007, p. 12)',
      'Santos (2007, p. 12)',
      '(Marconi; Lakatos, 2017)',
      'Marconi e Lakatos (2017)',
      '(Cervo; Bervian; Silva, 2007)',
      'Cervo, Bervian e Silva (2007)',
      '(Moura *et al.*, 2018)',
      '(Associação Brasileira de Normas Técnicas, 2018)',
      '(Silva, 2019a)',
      '(Silva, 2019b)',
      '(Eco, 2016; Luck, 2010)',
    ]);
  });
});

describe('ABNT, NBR 6023:2025: the list', () => {
  const everyone = abnt.map((item): Written => p(item.id));
  const made = formatDocument({ style: 'abnt', items: abnt, cited: everyone }, 'latex');
  const expected = readFileSync(new URL('./test-items/abnt.expected', import.meta.url), 'utf8')
    .split('## Reference list')[1]!
    .split('\n')
    .slice(1)
    .filter((line) => line.trim() !== '');
  const list = made.list.map((entry) => marks(entry.text));

  for (const [index, line] of expected.entries()) {
    it(`prints ${line.slice(0, 40)}…`, () => {
      expect(list[index]).toBe(line);
    });
  }
});

describe('ABNT, the kinds the form offers beyond the brainstorm’s examples', () => {
  const list = (items: CslItem[]) =>
    formatDocument({ style: 'abnt', items, cited: items.map((item) => p(item.id)) }, 'latex').list.map((entry) =>
      marks(entry.text),
    );

  it('prints a report as the monograph 6023 says it is', () => {
    const report: CslItem = {
      id: 'ibge2016',
      type: 'report',
      author: [{ literal: 'Instituto Brasileiro de Geografia e Estatística' }],
      title: 'Pesquisa nacional por amostra de domicílios',
      subtitle: 'síntese de indicadores 2015',
      'publisher-place': 'Rio de Janeiro',
      publisher: 'IBGE',
      issued: { 'date-parts': [[2016]] },
    };
    expect(list([report])).toEqual([
      'INSTITUTO BRASILEIRO DE GEOGRAFIA E ESTATÍSTICA. **Pesquisa nacional por amostra de domicílios**: síntese de indicadores 2015. Rio de Janeiro: IBGE, 2016.',
    ]);
  });

  it('writes an approximate date with ca. in italics, as a Latin word', () => {
    const old: CslItem = {
      id: 'velho',
      type: 'book',
      author: [{ family: 'Silva', given: 'Maria' }],
      title: 'Livro antigo',
      'publisher-place': 'São Paulo',
      publisher: 'Atlas',
      issued: { 'date-parts': [[1900]], circa: true },
    };
    expect(list([old])).toEqual(['SILVA, Maria. **Livro antigo**. São Paulo: Atlas, [*ca.* 1900].']);
  });
});

describe('ABNT, NBR 10520:2023 as UFSCar’s guide gives it', () => {
  const book = (id: string, family: string, given: string, year: number, title = id): CslItem => ({
    id,
    type: 'book',
    author: [{ family, given }],
    title,
    'publisher-place': 'São Carlos',
    publisher: 'EdUFSCar',
    issued: { 'date-parts': [[year]] },
  });
  const cite = (items: CslItem[], cited: Written[]) => {
    const made = formatDocument({ style: 'abnt', items, cited }, 'latex');
    return cited.map((written) => marks(made.citations.get(writtenId(written)) ?? '(none)'));
  };

  it('tells two authors with one surname apart by their initials, or else their names', () => {
    expect(cite([book('c', 'Silva', 'Cecília', 2016), book('h', 'Silva', 'Helena', 2015)], [p('c'), p('h')])).toEqual([
      '(Silva, C., 2016)',
      '(Silva, H., 2015)',
    ]);
    expect(cite([book('cs', 'Silva', 'Cassio', 2016), book('cl', 'Silva', 'Carlos', 2017)], [p('cs'), p('cl')])).toEqual([
      '(Silva, Cassio, 2016)',
      '(Silva, Carlos, 2017)',
    ]);
  });

  it('gives one author’s works of one year letters, and joins several years after one name', () => {
    const passos = [
      book('p2016a', 'Passos', 'Rosemary', 2016, 'Primeiro'),
      book('p2016b', 'Passos', 'Rosemary', 2016, 'Segundo'),
      book('p2010', 'Passos', 'Rosemary', 2010),
      book('p2014', 'Passos', 'Rosemary', 2014),
      book('p2017', 'Passos', 'Rosemary', 2017),
    ];
    expect(cite(passos, [n('p2016a'), p('p2016b'), n('p2010,p2014,p2017')])).toEqual([
      'Passos (2016a)',
      '(Passos, 2016b)',
      'Passos (2010, 2014, 2017)',
    ]);
  });

  it('puts several authors’ works in one parenthesis, in order', () => {
    const items = [book('mezirow', 'Mezirow', 'Jack', 1991), book('cross', 'Cross', 'Patricia', 1974), book('knox', 'Knox', 'Alan', 1986)];
    expect(cite(items, [p('mezirow,cross,knox')])).toEqual(['(Cross, 1974; Knox, 1986; Mezirow, 1991)']);
  });
});
