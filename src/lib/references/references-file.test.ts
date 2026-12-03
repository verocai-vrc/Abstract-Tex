import { describe, expect, it } from 'vitest';
import type { CitationUse } from '../ipc';
import type { Formatted } from './format';
import { citedFrom, commandsTheFileLacks, referencesFile, writtenFrom } from './references-file';

function use(command: string, keys: string[], prefix: string | null = null, suffix: string | null = null): CitationUse {
  return { command, keys, prefix, suffix, file: 'main.tex', line: 1, column: 0 };
}

const NOTHING: Formatted = { citations: new Map(), list: [], missing: [] };

describe('writtenFrom', () => {
  it('reads \\cite as in parentheses and leaves the commands the file does not define alone', () => {
    const written = writtenFrom([
      use('cite', ['a']),
      use('citet', ['a', 'b'], 'see', 'p.~3'),
      use('citeauthor', ['a']),
      use('parencite', ['a']),
    ]);
    expect(written).toEqual([
      { form: 'parens', keys: ['a'], prefix: null, suffix: null },
      { form: 'name', keys: ['a', 'b'], prefix: 'see', suffix: 'p.~3' },
    ]);
  });
});

describe('referencesFile', () => {
  it('starts with the comment the design gives, word for word', () => {
    const text = referencesFile({ style: 'abnt', bibNames: ['references.bib'], formatted: NOTHING, written: [] });
    const comment = text
      .split('\n')
      .filter((line) => line.startsWith('% '))
      .slice(0, 3)
      .map((line) => line.slice(2))
      .join(' ');
    expect(text.startsWith('% Made by Abstract')).toBe(true);
    expect(comment).toBe(
      'Made by Abstract from references.bib in the ABNT style. Abstract makes this file again whenever the citations or ' +
        'the references change, so a change made here is lost. Change the references in Abstract\'s References window, ' +
        'or in references.bib.',
    );
  });

  it('names every .bib file it was made from', () => {
    const text = referencesFile({ style: 'apa', bibNames: ['a.bib', 'b.bib'], formatted: NOTHING, written: [] });
    expect(text).toContain('% Made by Abstract from a.bib and b.bib in the APA 7 style.');
    expect(text).toContain("References window, or in a.bib or b.bib.");
  });

  it('writes one table entry per citation as written, and none for a citation with a missing key', () => {
    const written = [
      { form: 'parens' as const, keys: ['silva2019'], prefix: null, suffix: 'p.~12' },
      { form: 'parens' as const, keys: ['silva2019'], prefix: null, suffix: 'p.~12' },
      { form: 'name' as const, keys: ['silva2019', 'eco2016'], prefix: 'see', suffix: null },
      { form: 'parens' as const, keys: ['nobody'], prefix: null, suffix: null },
    ];
    const formatted: Formatted = {
      citations: new Map([
        ['parens||p.~12|silva2019', '(Silva, 2019, p. 12)'],
        ['name|see||silva2019,eco2016', 'see Silva (2019) and Eco (2016)'],
      ]),
      list: [{ id: 'silva2019', text: 'Silva, A. (2019). \\emph{R\\&D}.' }],
      missing: ['nobody'],
    };
    const text = referencesFile({ style: 'apa', bibNames: ['references.bib'], formatted, written });
    const table = text.split('\n').filter((line) => line.startsWith('\\abx@def{'));
    expect(table).toEqual([
      '\\abx@def{parens}{}{p.~12}{silva2019}{(Silva, 2019, p. 12)}',
      '\\abx@def{name}{see}{}{silva2019,eco2016}{see Silva (2019) and Eco (2016)}',
    ]);
    expect(text).toContain('\\abx@entry{silva2019}{Silva, A. (2019). \\emph{R\\&D}.}');
    expect(text).toContain('\\def\\abx@heading{References}');
    expect(text).toContain('\\hangindent=0.5in');
  });

  it('gives ABNT its heading and IEEE no empty list, which LaTeX would refuse', () => {
    expect(referencesFile({ style: 'abnt', bibNames: [], formatted: NOTHING, written: [] })).toContain(
      '\\def\\abx@heading{Referências}',
    );
    const ieee = referencesFile({ style: 'ieee', bibNames: [], formatted: NOTHING, written: [] });
    expect(ieee).not.toContain('\\begin{list}');
    const one = referencesFile({
      style: 'ieee',
      bibNames: [],
      formatted: { citations: new Map(), list: [{ id: 'a', text: '\\abxlabel{[1]}A.' }], missing: [] },
      written: [],
    });
    expect(one).toContain('\\settowidth\\labelwidth{[1]}');
    expect(one).toContain('\\end{list}');
  });

  it('closes every group it opens and ends with \\makeatother', () => {
    for (const style of ['abnt', 'apa', 'ieee'] as const) {
      const text = referencesFile({ style, bibNames: [], formatted: NOTHING, written: [] });
      const opened = text.replace(/\\[{}]/g, '').split('{').length;
      const closed = text.replace(/\\[{}]/g, '').split('}').length;
      expect(opened, style).toBe(closed);
      expect(text.trimEnd().endsWith('\\makeatother')).toBe(true);
    }
  });
});

describe('the formatter stays in its Worker', () => {
  it('is loaded by no module of the window but the Worker', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { dirname, join, resolve } = await import('node:path');
    const format = resolve('src/lib/references/format.ts');
    const loading: string[] = [];
    const walk = (folder: string): void => {
      for (const name of readdirSync(folder)) {
        const path = join(folder, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name) && !name.endsWith('worker.ts')) {
          // A value import, not `import type`: one would put citeproc-js and the styles in the window's bundle.
          for (const found of readFileSync(path, 'utf8').matchAll(/^import (?!type )[^;]*?from '([^']+)'/gm)) {
            const target = resolve(dirname(path), found[1]!);
            if (target === format || `${target}.ts` === format) loading.push(path);
          }
        }
      }
    };
    walk(resolve('src'));
    expect(loading).toEqual([]);
  });
});

describe('citedFrom and commandsTheFileLacks', () => {
  const use = (command: string, keys: string[], suffix: string | null = null): CitationUse =>
    ({ command, keys, prefix: null, suffix, file: 'main.tex', line: 1, column: 0 }) as CitationUse;
  const uses = [use('citep', ['a'], 'p.~3'), use('nocite', ['extra']), use('citeauthor', ['b']), use('citealp', ['c']), use('citeauthor', ['d'])];

  it('lists the keys of a \\nocite, in their place, with nothing to print there', () => {
    expect(citedFrom(uses).map((each) => `${each.form} ${each.keys.join(',')} ${each.suffix}`)).toEqual(['parens a p.~3', 'parens extra null']);
    // The file defines only what is printed at a place.
    expect(writtenFrom(uses).map((each) => each.keys.join(','))).toEqual(['a']);
  });

  it('names each command the file lacks once, as it is written', () => {
    expect(commandsTheFileLacks(uses)).toEqual(['\\citeauthor', '\\citealp']);
    expect(commandsTheFileLacks([use('cite', ['a']), use('citet', ['b']), use('nocite', ['c'])])).toEqual([]);
  });
});
