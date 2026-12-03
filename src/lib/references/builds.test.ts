// The generated references file built for real by the bundled Tectonic, in the three styles (S21.6): a document
// that reads it prints each citation and the list exactly as the formatter made them, with no BibTeX run.
//
// Slow, and it needs the engine and its cache, so it runs only in its own mode: `pnpm test:builds`.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { CitationUse, CslItem } from '../ipc';
import { loadPdfJs } from '../pdf/pdf-test-support';
import { formatDocument, type StyleId } from './format';
import { referencesFile, writtenFrom, REFERENCES_FILE } from './references-file';

const TECTONIC = resolve('src-tauri/binaries/tectonic-x86_64-unknown-linux-gnu');

/** One reference whose title holds three of TeX's special characters, to prove they are written safely. */
const SILVA: CslItem = {
  id: 'silva2019',
  type: 'book',
  author: [{ family: 'Silva', given: 'Ana' }],
  title: 'R&D at 100% in snake_case',
  publisher: 'Editora Exemplo',
  'publisher-place': 'São Paulo',
  issued: { 'date-parts': [[2019]] },
};
const ECO: CslItem = {
  id: 'eco2016',
  type: 'book',
  author: [{ family: 'Eco', given: 'Umberto' }],
  title: 'Como se faz uma tese',
  publisher: 'Perspectiva',
  'publisher-place': 'São Paulo',
  issued: { 'date-parts': [[2016]] },
};

function use(command: string, keys: string[], prefix: string | null, suffix: string | null): CitationUse {
  return { command, keys, prefix, suffix, file: 'main.tex', line: 1, column: 0 };
}

/** The document, its citations as the index finds them, and hyperref loaded after the file as S21.7 orders it. */
const BODY = String.raw`\documentclass{article}
\input{abstract-references}
\usepackage{hyperref}
\begin{document}
First \citep[p.~12]{silva2019}. Then \citet{silva2019} again, and \cite{eco2016, silva2019}.
Missing: \citep{nobody2000}. Spaced: \citep[ p.~12 ]{ silva2019 }.
\bibliographystyle{plainnat}
\bibliography{references}
\end{document}
`;
const USES = [
  use('citep', ['silva2019'], null, 'p.~12'),
  use('citet', ['silva2019'], null, null),
  use('cite', ['eco2016', 'silva2019'], null, null),
  use('citep', ['nobody2000'], null, null),
  // The index trims what it finds; the file has to find the citation all the same.
  use('citep', ['silva2019'], null, 'p.~12'),
];

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** Build the document in `style`; the PDF's text with every space taken out (pdf.js splits lines its own way), and
 * the log. */
async function built(style: StyleId): Promise<{ text: string; log: string; links: string[] }> {
  const folder = mkdtempSync(join(tmpdir(), `abstract-references-${style}-`));
  folders.push(folder);
  const written = writtenFrom(USES);
  const formatted = formatDocument({ style, items: [SILVA, ECO], cited: written }, 'latex');
  writeFileSync(join(folder, REFERENCES_FILE), referencesFile({ style, bibNames: ['references.bib'], formatted, written }));
  writeFileSync(join(folder, 'main.tex'), BODY);
  writeFileSync(join(folder, 'references.bib'), '');
  mkdirSync(join(folder, 'out'));
  const run = spawnSync(TECTONIC, ['--outdir', join(folder, 'out'), '--keep-logs', '--chatter', 'minimal', 'main.tex'], {
    cwd: folder,
    encoding: 'utf8',
    timeout: 600_000,
  });
  const logPath = join(folder, 'out', 'main.log');
  const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  expect(run.status, `${run.stderr}\n${log.slice(-3000)}`).toBe(0);

  const { getDocument } = await loadPdfJs();
  const pdf = await getDocument({ data: new Uint8Array(readFileSync(join(folder, 'out', 'main.pdf'))) }).promise;
  let text = '';
  const links: string[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    for (const item of (await page.getTextContent()).items) if ('str' in item) text += item.str;
    for (const annotation of await page.getAnnotations()) {
      if (typeof annotation.dest === 'string') links.push(annotation.dest);
    }
  }
  return { text: text.replace(/\s+/g, ''), log, links };
}

const squashed = (text: string) => text.replace(/\s+/g, '');

describe.runIf(import.meta.env.MODE === 'builds')('the references file, built by Tectonic', () => {
  it('in APA 7', async () => {
    const { text, log, links } = await built('apa');
    expect(text.split(squashed('(Silva, 2019, p. 12)')).length - 1).toBe(2);
    expect(text).toContain(squashed('Silva (2019)'));
    expect(text).toContain(squashed('(Eco, 2016; Silva, 2019)'));
    expect(text).toContain(squashed('nobody2000?'));
    expect(text).toContain('References');
    expect(text).toContain(squashed('Silva, A. (2019). R&D at 100% in snake_case.'));
    expect(log).toContain("Citation `nobody2000' on page 1 undefined");
    expect(log).not.toMatch(/^Missing character/m);
    // hyperref is loaded: each citation found links to its entry, a group to its first key. (A link broken across
    // two lines is two rectangles, so the targets are counted as a set.)
    expect(links.filter((dest) => dest === 'abx:silva2019').length).toBeGreaterThanOrEqual(3);
    expect(new Set(links)).toEqual(new Set(['abx:eco2016', 'abx:silva2019']));
  }, 600_000);

  it('in ABNT', async () => {
    const { text } = await built('abnt');
    expect(text).toContain(squashed('(Silva, 2019, p. 12)'));
    expect(text).toContain(squashed('Silva (2019)'));
    expect(text).toContain('Referências');
    expect(text).toContain(squashed('SILVA, Ana. R&D at 100% in snake_case.'));
  }, 600_000);

  it('in IEEE', async () => {
    const { text } = await built('ieee');
    expect(text).toContain(squashed('[1, p. 12]'));
    expect(text).toContain(squashed('Silva [1]'));
    expect(text).toContain('References');
    expect(text).toContain(squashed('[1]A. Silva, R&D at 100% in snake_case.'));
  }, 600_000);
});
