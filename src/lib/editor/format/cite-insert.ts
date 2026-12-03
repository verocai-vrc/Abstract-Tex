// What *Cite* writes (S18.13): `\cite{key}` where the cursor is, or one more key in the `\cite` it is in;
// the list it is chosen from, searched as completion searches; and, for a document's first reference, the
// lines that print the list of references and where they go.
//
// Pure, as the rest of `format/` is.

import type { BibEntrySummary, Settings } from '../../ipc';
import type { LineEdit } from '../../document';
import { fuzzyMatch } from '../../fuzzy';
import { citeContextAt, citeLabel } from '../cite';
import type { Family } from './heading';
import type { Declined, Edit } from './inline';
import { placeIn, tree, type Reason } from './reader';
import { escapeLatex } from '../../references/latex';

/** How *Cite* writes a citation (S21.8): `\citep` in parentheses, `\citet` with the name in the sentence, or plain
 * `\cite` for a document that keeps its own style without natbib; and a page, as typed. */
export interface CiteHow {
  command: 'cite' | 'citep' | 'citet';
  page: string;
}

const PLAIN: CiteHow = { command: 'cite', page: '' };

const PAGE = /^(pp?\.\s*)?([0-9]+|[ivxlcdm]+)(?:\s*(?:-{1,3}|–|—)\s*([0-9]+|[ivxlcdm]+))?$/i;

/** A page as typed, written as the optional text of a citation: `12` → `p.~12`, `12-15` → `pp.~12--15`, `p. xiv` in
 * Roman numerals too, but only after `p.`: `civil` and `mix` are words, not pages. Anything else (`chap. 2`) as typed,
 * with TeX's special characters made to print as themselves. */
export function pageText(typed: string): string {
  const page = PAGE.exec(typed.trim());
  const isNumber = (text: string | undefined): boolean => text === undefined || /^[0-9]+$/.test(text);
  if (!page || (page[1] === undefined && !(isNumber(page[2]) && isNumber(page[3])))) return escapeLatex(typed.trim());
  return page[3] === undefined ? `p.~${page[2]}` : `pp.~${page[2]}--${page[3]}`;
}

/** `\cite{key}` after the selection or at the cursor, tied to a word it follows; inside a `\cite{…}`, the key added to its
 * list. `how` gives the command and the page (S21.8). */
export function insertCite(text: string, from: number, to: number, key: string, how: CiteHow = PLAIN): Edit | Declined {
  const inCite = citeContextAt(text.slice(0, to), to);
  if (inCite) {
    if (keysAround(text, to).includes(key)) return { declined: 'citedHere' };
    const before = text[to - 1];
    const insert = before === '{' || before === ',' ? key : `,${key}`;
    return { changes: [{ from: to, to, insert }], anchor: to + insert.length, head: to + insert.length };
  }
  const { place } = placeIn(tree(text), from, to);
  if (place !== 'text') return { declined: place };
  if (keysJustBefore(text, to).includes(key)) return { declined: 'citedHere' };
  // Tied to the word it follows, as a cross-reference is, so that "too[1]" is never printed.
  const glued = to > 0 && /[\p{L}\p{N}.,;:!?'’)\]}]/u.test(text[to - 1]!);
  const page = pageText(how.page);
  const insert = `${glued ? '~' : ''}\\${how.command}${page === '' ? '' : `[${page}]`}{${key}}`;
  return { changes: [{ from: to, to, insert }], anchor: to + insert.length, head: to + insert.length };
}

/** The keys of the `{…}` the cursor at `at` is inside: from its `{` to its `}`, on the cursor's line. */
function keysAround(text: string, at: number): string[] {
  const open = text.lastIndexOf('{', at - 1);
  let close = text.indexOf('}', at);
  const lineEnd = text.indexOf('\n', at);
  if (close < 0 || (lineEnd >= 0 && lineEnd < close)) close = lineEnd < 0 ? text.length : lineEnd;
  return splitKeys(text.slice(open + 1, close));
}

/**
 * The keys of a cite that ends just before `at` on the same line, a `~` and spaces between allowed; none if
 * there is none. Only the last few hundred letters are looked at: a cite is never longer.
 */
function keysJustBefore(text: string, at: number): string[] {
  const cite = /\\[a-zA-Z]*cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^{}]*)\}~?[ \t]*$/.exec(text.slice(Math.max(0, at - 400), at));
  return cite ? splitKeys(cite[1]!) : [];
}

const splitKeys = (list: string): string[] => list.split(',').map((each) => each.trim());

/** The entries whose author, year, title or key have every word typed, best first. */
export function searchEntries(entries: readonly BibEntrySummary[], typed: string): BibEntrySummary[] {
  const wanted = typed.trim().split(/\s+/).filter((word) => word !== '');
  if (wanted.length === 0) return [...entries];
  return entries
    .map((entry) => {
      const haystack = `${citeLabel(entry)} ${entry.title ?? ''} ${entry.key}`;
      let score = 0;
      for (const word of wanted) {
        const match = fuzzyMatch(word, haystack);
        if (!match) return null;
        score += match.score;
      }
      return { entry, score };
    })
    .filter((row): row is { entry: BibEntrySummary; score: number } => row !== null)
    .sort((a, b) => b.score - a.score)
    .map((row) => row.entry);
}

/** What prints the list of references, for a document that has none: in slides, on slides of its own. A
 * document in one of the app's styles (S21.7) gets no `\\bibliographystyle`: its generated file sets the look. */
export function bibliographyLines(family: Family, withStyle = true): string {
  const lines = withStyle ? '\\bibliographystyle{plain}\n\\bibliography{references}' : '\\bibliography{references}';
  return family === 'beamer' ? `\\begin{frame}[allowframebreaks]{References}\n${lines}\n\\end{frame}` : lines;
}

/** Each line without what a `%` makes a comment of. */
export const uncommented = (text: string): string => text.replace(/(^|[^\\])%.*$/gm, '$1');

/** Why a document's first reference cannot be added here, or `null`. `texts` are its files' texts. */
export function bibliographyRefusal(settings: Settings | null, texts: readonly string[]): Reason | null {
  const all = texts.map(uncommented).join('\n');
  if (settings?.class?.name === 'letter') return 'noReferences';
  if (/\\begin\{thebibliography\}/.test(all)) return 'byHand';
  if (settings?.loaded.includes('biblatex') && !/\\addbibresource/.test(all)) return 'biblatex';
  if (!/\\end\{document\}/.test(all)) return 'noEnd';
  return null;
}

/** The lines before the root's `\end{document}`, unless it prints a list of references already. */
export function whereTheyGo(file: string, rootText: string, family: Family, withStyle = true): LineEdit | null {
  const plain = uncommented(rootText);
  if (/\\bibliography\{|\\printbibliography/.test(plain)) return null;
  const lines = plain.split('\n');
  const at = lines.findIndex((line) => /^\s*\\end\{document\}/.test(line));
  if (at < 0) return null;
  return { file, line: at + 1, expected: rootText.split('\n')[at]!, text: bibliographyLines(family, withStyle), how: 'before' };
}
