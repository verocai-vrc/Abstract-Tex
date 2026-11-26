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

/** `\cite{key}` after the selection or at the cursor, tied to a word it follows; inside a `\cite{…}`, the key added to its list. */
export function insertCite(text: string, from: number, to: number, key: string): Edit | Declined {
  const inCite = citeContextAt(text.slice(0, to), to);
  if (inCite) {
    const before = text[to - 1];
    const insert = before === '{' || before === ',' ? key : `,${key}`;
    return { changes: [{ from: to, to, insert }], anchor: to + insert.length, head: to + insert.length };
  }
  const { place } = placeIn(tree(text), from, to);
  if (place !== 'text') return { declined: place };
  // Tied to the word it follows, as a cross-reference is, so that "too[1]" is never printed.
  const glued = to > 0 && /[\p{L}\p{N}.,;:!?'’)\]}]/u.test(text[to - 1]!);
  const insert = `${glued ? '~' : ''}\\cite{${key}}`;
  return { changes: [{ from: to, to, insert }], anchor: to + insert.length, head: to + insert.length };
}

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

/** What prints the list of references, for a document that has none: in slides, on slides of its own. */
export function bibliographyLines(family: Family): string {
  const lines = '\\bibliographystyle{plain}\n\\bibliography{references}';
  return family === 'beamer' ? `\\begin{frame}[allowframebreaks]{References}\n${lines}\n\\end{frame}` : lines;
}

/** Each line without what a `%` makes a comment of. */
const uncommented = (text: string): string => text.replace(/(^|[^\\])%.*$/gm, '$1');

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
export function whereTheyGo(file: string, rootText: string, family: Family): LineEdit | null {
  const plain = uncommented(rootText);
  if (/\\bibliography\{|\\printbibliography/.test(plain)) return null;
  const lines = plain.split('\n');
  const at = lines.findIndex((line) => /^\s*\\end\{document\}/.test(line));
  if (at < 0) return null;
  return { file, line: at + 1, expected: rootText.split('\n')[at]!, text: bibliographyLines(family), how: 'before' };
}
