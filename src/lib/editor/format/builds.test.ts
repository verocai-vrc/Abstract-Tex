// Every press of Sprint 18 in every template, built by the bundled Tectonic (S18.11). A press is only as
// good as the document it leaves: this is where one that writes what LaTeX refuses is found.
//
// Slow, and it needs the engine and its cache, so it runs only in its own mode: `pnpm test:builds`.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { headingChoices, headingFamily, newSlide, setHeading, toggleNumber, type Family, type Heading } from './heading';
import { applied, toggleInline, type Declined, type Edit } from './inline';
import { toggleList, toggleQuotation } from './list';
import { insertContents, insertFootnote, insertFormula, insertLink, insertPageBreak, setAlign, setSize } from './insert';
import { INLINE, type Inline } from './reader';
import { insertSign, SIGNS } from './signs';
import { insertCite, whereTheyGo } from './cite-insert';
import { insertFigure, pictureLabel } from './picture';
import { insertTable, pasteCells } from './table';
import { cellsOf } from '../sheet-paste';

const TECTONIC = resolve('src-tauri/binaries/tectonic-x86_64-unknown-linux-gnu');
const TEMPLATES = ['blank', 'essay', 'paper', 'report', 'thesis', 'slides', 'letter', 'cv'];

type Press = (text: string, from: number, to: number) => Edit | Declined;

/** The text after a press, which must not be declined here: every paragraph is plain words. */
function pressed(id: string, press: Press, text: string, from: number, to: number): { text: string; from: number; to: number } {
  const edit = press(text, from, to);
  if ('declined' in edit) throw new Error(`${id} was declined (${edit.declined})`);
  return { text: applied(text, edit.changes), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) };
}

/** What each template's family can be given, by name. */
function pressesFor(family: Family): Record<string, Press> {
  const presses: Record<string, Press> = {};
  for (const kind of Object.keys(INLINE) as Inline[]) presses[kind] = (text, from, to) => toggleInline(text, from, to, kind);
  for (const name of headingChoices(family)) {
    presses[`heading ${name}`] =
      name === 'slide' ? newSlide : (text, from, to) => setHeading(text, from, to, name as Exclude<Heading, 'slide'>);
  }
  if (headingChoices(family).some((name) => name !== 'slide')) {
    const first = headingChoices(family).find((name) => name !== 'slide') as Exclude<Heading, 'slide'>;
    presses['unnumbered heading'] = (text, from, to) => {
      const made = pressed('heading', (t, f, e) => setHeading(t, f, e, first), text, from, to);
      const unnumbered = toggleNumber(made.text, made.from, made.to);
      if ('declined' in unnumbered) return unnumbered;
      return { changes: [{ from: 0, to: text.length, insert: applied(made.text, unnumbered.changes) }], anchor: 0, head: 0 };
    };
  }
  presses.bullets = (text, from, to) => toggleList(text, from, to, 'itemize');
  presses.numbers = (text, from, to) => toggleList(text, from, to, 'enumerate');
  presses.quotation = toggleQuotation;
  if (family !== 'moderncv') presses.footnote = insertFootnote; // grey there: moderncv has no \\footnote
  presses.link = (text, from, to) => insertLink(text, from, to, 'www.example.org/a%20b#c', 'the words & 50%');
  if (family !== 'beamer') presses['page break'] = insertPageBreak;
  for (const kind of ['line', 'own', 'numbered'] as const) presses[`formula ${kind}`] = (text, from, to) => insertFormula(text, from, to, kind);
  for (const size of ['small', 'large', 'Large', 'LARGE'] as const) presses[`size ${size}`] = (text, from, to) => setSize(text, from, to, size);
  for (const align of ['left', 'centre', 'right'] as const) presses[`align ${align}`] = (text, from, to) => setAlign(text, from, to, align);
  return presses;
}

/** A paragraph for one press, as the template's body takes it: in slides, on a slide of its own, but for a heading. */
const paragraph = (family: Family, id: string, n: number): string => {
  const words = `Pressing zq${n}x words here.`;
  const slide = family === 'beamer' && !id.includes('heading');
  return slide ? `\\begin{frame}{Press}\n${words}\n\\end{frame}\n\n` : `${words}\n\n`;
};

/** Where the paragraphs go: before what closes the body. */
function bodyEnd(text: string, family: Family): number {
  if (family === 'letter') return text.indexOf('\\closing');
  return text.lastIndexOf('\\end{document}');
}

/** The file that has the body's words: the first chapter of a thesis, or else the main file. */
function wordsFile(folder: string): string {
  const main = readFileSync(join(folder, 'main.tex'), 'utf8');
  const included = /\\include\{([^}]+)\}/.exec(main);
  return included ? `${included[1]}.tex` : 'main.tex';
}

/** Builds a folder's `main.tex` with pdfLaTeX, where it is installed: whether it built, and what it said. `null`
 * when there is no pdfLaTeX here. */
function buildWithPdfLatex(folder: string): { status: number | null; said: string } | null {
  const run = spawnSync('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', 'main.tex'], { cwd: folder, encoding: 'utf8', timeout: 600_000 });
  if (run.error) return null;
  return { status: run.status, said: run.stdout.slice(-3000) };
}

/** Builds a folder's `main.tex`: whether it built, what it said, and the characters it could not print. */
function build(folder: string): { status: number | null; said: string; missing: Set<string> } {
  mkdirSync(join(folder, 'out'), { recursive: true });
  const run = spawnSync(TECTONIC, ['--outdir', join(folder, 'out'), '--keep-logs', '--chatter', 'minimal', 'main.tex'], {
    cwd: folder,
    encoding: 'utf8',
    timeout: 600_000,
  });
  const log = existsSync(join(folder, 'out', 'main.log')) ? readFileSync(join(folder, 'out', 'main.log'), 'utf8') : '';
  const missing = new Set(log.split('\n').filter((line) => line.startsWith('Missing character')));
  return { status: run.status, said: `${run.stderr}\n${log.slice(-3000)}`, missing };
}

describe.runIf(import.meta.env.MODE === 'builds')('every press, built', () => {
  it.each(TEMPLATES)('%s', (template) => {
    expect(existsSync(TECTONIC), 'the bundled engine').toBe(true);
    const folder = mkdtempSync(join(tmpdir(), `abstract-tex-builds-${template}-`));
    try {
      cpSync(join('templates', template), join(folder, 'as-it-is'), { recursive: true });
      // What the template cannot print itself is not a press's doing (the slides' theme has one).
      const before = build(join(folder, 'as-it-is'));
      expect(before.status, before.said).toBe(0);
      cpSync(join('templates', template), folder, { recursive: true });
      const main = readFileSync(join(folder, 'main.tex'), 'utf8');
      const className = /\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/.exec(main)![1]!;
      const family = headingFamily(className, className === 'report' || className === 'book');
      const presses = pressesFor(family);
      const ids = Object.keys(presses);

      const file = wordsFile(folder);
      let text = readFileSync(join(folder, file), 'utf8');
      const end = file === 'main.tex' ? bodyEnd(text, family) : text.length;
      text = text.slice(0, end) + ids.map((id, n) => paragraph(family, id, n)).join('') + text.slice(end);

      ids.forEach((id, n) => {
        const at = text.indexOf(`zq${n}x words`) + `zq${n}x `.length;
        text = pressed(id, presses[id]!, text, at, at + 'words'.length).text;
      });
      if (family !== 'letter' && family !== 'moderncv' && !text.includes('\\tableofcontents')) {
        const at = family === 'beamer' ? text.lastIndexOf('\\end{document}') : text.indexOf('Pressing zq0x');
        text = pressed('contents', (t, f, e) => insertContents(t, f, e, family), text, at, at).text;
      }
      writeFileSync(join(folder, file), text);

      // The lines the presses need, where the document does not load them already.
      const everything = [main, readFileSync(join(folder, file), 'utf8'), existsSync(join(folder, 'preamble.tex')) ? readFileSync(join(folder, 'preamble.tex'), 'utf8') : ''].join('\n');
      const needs = ['\\usepackage[normalem]{ulem}'];
      if (!everything.includes('{hyperref}') && family !== 'beamer' && family !== 'moderncv') needs.push('\\usepackage{hyperref}');
      const settled = readFileSync(join(folder, 'main.tex'), 'utf8').replace('\\begin{document}', `${needs.join('\n')}\n\\begin{document}`);
      writeFileSync(join(folder, 'main.tex'), settled);

      const after = build(folder);
      expect(after.status, after.said).toBe(0);
      expect([...after.missing].filter((line) => !before.missing.has(line))).toEqual([]);
    } finally {
      if (!process.env.KEEP_BUILDS) rmSync(folder, { recursive: true, force: true });
    }
  }, 1_200_000); // two builds; a cold cache fetches what they load

  it('every sign, among words and in a formula', () => {
    const folder = mkdtempSync(join(tmpdir(), 'abstract-tex-builds-signs-'));
    try {
      let text = 'A\n';
      for (const sign of SIGNS) {
        text = applied(text, (insertSign(text, text.length - 1, text.length - 1, sign) as Edit).changes);
        const inFormula = `${text.slice(0, -1)} $x  y$\n`;
        const at = inFormula.length - 4;
        text = applied(inFormula, (insertSign(inFormula, at, at, sign) as Edit).changes);
        text = `${text.slice(0, -1)}\n\nB\n`;
      }
      writeFileSync(
        join(folder, 'main.tex'),
        `\\documentclass{article}\n\\usepackage{amssymb}\n\\begin{document}\n${text}\\end{document}\n`,
      );
      const made = build(folder);
      expect(made.status, made.said).toBe(0);
      expect([...made.missing]).toEqual([]);
    } finally {
      if (!process.env.KEEP_BUILDS) rmSync(folder, { recursive: true, force: true });
    }
  }, 600_000);

  // A document's first reference, as Cite makes it: `references.bib`, `\cite`, and the lines before `\end{document}`.
  it.each(['blank', 'essay', 'report', 'slides'])('a first reference in %s', (template) => {
    const folder = mkdtempSync(join(tmpdir(), `abstract-tex-builds-cite-${template}-`));
    try {
      cpSync(join('templates', template), folder, { recursive: true });
      writeFileSync(join(folder, 'references.bib'), '@book{silva2019,\n  author = {Silva, Ana},\n  title = {Rivers},\n  year = {2019},\n  publisher = {P},\n}\n');
      let text = readFileSync(join(folder, 'main.tex'), 'utf8');
      const className = /\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/.exec(text)![1]!;
      const family = headingFamily(className, className === 'report');
      const end = text.lastIndexOf('\\end{document}');
      const words = family === 'beamer' ? '\\begin{frame}{A}\nAs said here.\n\\end{frame}\n' : 'As said here.\n';
      text = `${text.slice(0, end)}${words}${text.slice(end)}`;
      const at = text.indexOf('said') + 'said'.length;
      text = applied(text, (insertCite(text, at, at, 'silva2019') as Edit).changes);
      const lines = whereTheyGo('main.tex', text, family)!;
      const all = text.split('\n');
      all.splice(lines.line - 1, 0, lines.text);
      writeFileSync(join(folder, 'main.tex'), all.join('\n'));
      const made = build(folder);
      expect(made.status, made.said).toBe(0);
      const log = readFileSync(join(folder, 'out', 'main.log'), 'utf8');
      expect(log).not.toMatch(/Citation .* undefined/);
    } finally {
      if (!process.env.KEEP_BUILDS) rmSync(folder, { recursive: true, force: true });
    }
  }, 600_000);

  // S19.3: a figure of each kind the engines read, put in as *Picture* puts it, in every template.
  it.each(TEMPLATES)('a picture of each kind in %s', (template) => {
    const folder = mkdtempSync(join(tmpdir(), `abstract-tex-builds-picture-${template}-`));
    try {
      cpSync(join('templates', template), folder, { recursive: true });
      const pdfLatexBefore = buildWithPdfLatex(folder);
      cpSync('fixtures/pictures', join(folder, 'figures'), { recursive: true });
      const main = readFileSync(join(folder, 'main.tex'), 'utf8');
      const className = /\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/.exec(main)![1]!;
      const family = headingFamily(className, className === 'report' || className === 'book');
      const file = wordsFile(folder);
      let text = readFileSync(join(folder, file), 'utf8');
      const end = file === 'main.tex' ? bodyEnd(text, family) : text.length;
      const words = 'Pictures zqx go here.';
      text = `${text.slice(0, end)}${family === 'beamer' ? `\\begin{frame}{P}\n${words}\n\\end{frame}\n\n` : `${words}\n\n`}${text.slice(end)}`;
      let at = text.indexOf('zqx');
      for (const written of ['figures/field-site.png', 'figures/river.jpg', 'figures/plot.pdf']) {
        const edit = insertFigure(text, at, at, written, pictureLabel(written, new Set()), family);
        if ('declined' in edit) throw new Error(`${written} was declined (${edit.declined})`);
        text = applied(text, edit.changes);
        const floats = family !== 'letter' && family !== 'moderncv';
        // After the block just put in: a figure's cursor is in its caption, a centred picture's after it.
        at = floats ? text.indexOf('\\end{figure}', edit.anchor) : text.lastIndexOf('\\end{center}', edit.anchor);
        at = text.indexOf('\n', at);
      }
      writeFileSync(join(folder, file), text);
      const everything = [readFileSync(join(folder, 'main.tex'), 'utf8'), existsSync(join(folder, 'preamble.tex')) ? readFileSync(join(folder, 'preamble.tex'), 'utf8') : ''].join('\n');
      if (!everything.includes('{graphicx}') && family !== 'beamer') {
        writeFileSync(join(folder, 'main.tex'), readFileSync(join(folder, 'main.tex'), 'utf8').replace('\\begin{document}', '\\usepackage{graphicx}\n\\begin{document}'));
      }
      const made = build(folder);
      expect(made.status, made.said).toBe(0);
      expect(readFileSync(join(folder, 'out', 'main.log'), 'utf8')).not.toMatch(/Unable to load picture|File `[^']*' not found/);
      // pdfLaTeX, for a template that it builds as it is.
      if (pdfLatexBefore?.status === 0) {
        const again = buildWithPdfLatex(folder)!;
        expect(again.status, again.said).toBe(0);
      }
    } finally {
      if (!process.env.KEEP_BUILDS) rmSync(folder, { recursive: true, force: true });
    }
  }, 1_200_000);

  // S19.9: a 3 × 2 table and a 41-row one, put in as *Table* puts them, with the lines they need, in every template.
  it.each(TEMPLATES)('tables in %s', (template) => {
    const folder = mkdtempSync(join(tmpdir(), `abstract-tex-builds-table-${template}-`));
    try {
      cpSync(join('templates', template), folder, { recursive: true });
      const pdfLatexBefore = buildWithPdfLatex(folder);
      const main = readFileSync(join(folder, 'main.tex'), 'utf8');
      const className = /\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/.exec(main)![1]!;
      const family = headingFamily(className, className === 'report' || className === 'book');
      const file = wordsFile(folder);
      let text = readFileSync(join(folder, file), 'utf8');
      const end = file === 'main.tex' ? bodyEnd(text, family) : text.length;
      const words = 'Tables zqx go here.';
      text = `${text.slice(0, end)}${family === 'beamer' ? `\\begin{frame}{T}\n${words}\n\\end{frame}\n\n` : `${words}\n\n`}${text.slice(end)}`;
      let at = text.indexOf('zqx');
      for (const [rows, columns, label] of [[3, 2, 'tab:table-1'], [41, 3, 'tab:table-2']] as const) {
        const edit = insertTable(text, at, at, rows, columns, family, label);
        if ('declined' in edit) throw new Error(`${rows} × ${columns} was declined (${edit.declined})`);
        text = applied(text, edit.changes);
        // On after the table just put in: the first block that closes after where it went.
        const closes = [...text.matchAll(/\\end\{(?:table|xltabular|center)\}/g)].filter((m) => m.index! > at);
        at = text.indexOf('\n', closes[0]!.index!);
      }
      writeFileSync(join(folder, file), text);
      const lines = ['\\usepackage{booktabs}', '\\usepackage{tabularx}', '\\usepackage{xltabular}'];
      writeFileSync(join(folder, 'main.tex'), readFileSync(join(folder, 'main.tex'), 'utf8').replace('\\begin{document}', `${lines.join('\n')}\n\\begin{document}`));
      const made = build(folder);
      expect(made.status, made.said).toBe(0);
      if (pdfLatexBefore?.status === 0) {
        const again = buildWithPdfLatex(folder)!;
        expect(again.status, again.said).toBe(0);
      }
    } finally {
      if (!process.env.KEEP_BUILDS) rmSync(folder, { recursive: true, force: true });
    }
  }, 1_200_000);

  // S19.11: each clipboard fixture pasted in prose, its rows pasted again inside the first, and a long range of
  // numbers (a longtable, with no X column), in every template.
  it.each(TEMPLATES)('pasted ranges in %s', (template) => {
    const folder = mkdtempSync(join(tmpdir(), `abstract-tex-builds-sheet-${template}-`));
    try {
      cpSync(join('templates', template), folder, { recursive: true });
      const pdfLatexBefore = buildWithPdfLatex(folder);
      const main = readFileSync(join(folder, 'main.tex'), 'utf8');
      const className = /\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/.exec(main)![1]!;
      const family = headingFamily(className, className === 'report' || className === 'book');
      const file = wordsFile(folder);
      let text = readFileSync(join(folder, file), 'utf8');
      const end = file === 'main.tex' ? bodyEnd(text, family) : text.length;
      const words = 'Ranges zqx go here.';
      text = `${text.slice(0, end)}${family === 'beamer' ? `\\begin{frame}{T}\n${words}\n\\end{frame}\n\n` : `${words}\n\n`}${text.slice(end)}`;
      let at = text.indexOf('zqx');
      const ranges = ['calc', 'excel', 'sheets'].map((name) => cellsOf(readFileSync(join('fixtures/clipboard', `${name}.txt`), 'utf8'))!);
      ranges.push(Array.from({ length: 42 }, (_, n) => [`${n}`, `${n * 2},5`]));
      for (const [k, cells] of ranges.entries()) {
        const edit = pasteCells(text, at, at, cells, family, `tab:sheet-${k}`);
        if ('declined' in edit) throw new Error(`range ${k} was declined (${edit.declined})`);
        text = applied(text, edit.changes);
        if (k === 0) {
          // Its own rows again, inside it.
          const inside = text.indexOf('January');
          const again = pasteCells(text, inside, inside, cells.slice(1), family, 'x');
          if ('declined' in again) throw new Error(`rows inside were declined (${again.declined})`);
          text = applied(text, again.changes);
        }
        const closes = [...text.matchAll(/\\end\{(?:table|xltabular|longtable|center)\}/g)].filter((m) => m.index! > at);
        at = text.indexOf('\n', closes[0]!.index!);
      }
      writeFileSync(join(folder, file), text);
      const lines = ['\\usepackage{booktabs}', '\\usepackage{tabularx}', '\\usepackage{xltabular}', '\\usepackage{longtable}'];
      writeFileSync(join(folder, 'main.tex'), readFileSync(join(folder, 'main.tex'), 'utf8').replace('\\begin{document}', `${lines.join('\n')}\n\\begin{document}`));
      const made = build(folder);
      expect(made.status, made.said).toBe(0);
      if (pdfLatexBefore?.status === 0) {
        const again = buildWithPdfLatex(folder)!;
        expect(again.status, again.said).toBe(0);
      }
    } finally {
      if (!process.env.KEEP_BUILDS) rmSync(folder, { recursive: true, force: true });
    }
  }, 1_200_000);
});
