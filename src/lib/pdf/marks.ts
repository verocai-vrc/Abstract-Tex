// Purple in the PDF (S21.11): where a citation with no reference, or a cross-reference to a label nothing gives,
// was printed, so the viewer can draw a wavy line under it. Drawn in the viewer only, never into the PDF.
//
// Finding the place: SyncTeX takes the line it was written on to the printed lines it was set on (`synctex_places`);
// on those, the page's text is searched for what LaTeX printed there. Found more than once, the nth printed is the
// nth written on that line; not found, there is no mark: a mark in the wrong place is worse than none.
//
// Pure: the controller hands in the index, the build's warnings and the page's text.

import type { BibliographyIndex, Diagnostic } from '../ipc';

/** One piece of a page's text as pdf.js lays it out, in PDF points from the page's top-left corner; `y` is the
 * baseline, `height` about the size of the letters. */
export interface PrintedText {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A box on the page, in PDF points from its top-left corner. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A citation or cross-reference that leads nowhere, where it was written, and how many like it come before it on
 * that line. */
export interface WantedPlace {
  file: string;
  line: number;
  kind: 'citation' | 'label';
  name: string;
  nth: number;
}

/** How far from a printed line's baseline a piece of text may sit and still be on it, in points. */
const ON_THE_LINE = 2;

/** One printed line's text with its spaces taken out, and where each letter left came from. */
interface Row {
  letters: string;
  from: Array<{ piece: PrintedText; at: number }>;
}

function rowAt(text: readonly PrintedText[], baseline: number): Row {
  const row: Row = { letters: '', from: [] };
  const on = text.filter((piece) => Math.abs(piece.y - baseline) <= ON_THE_LINE).sort((a, b) => a.x - b.x);
  for (const piece of on) {
    [...piece.str].forEach((letter, at) => {
      if (/\s/.test(letter)) return;
      row.letters += letter;
      row.from.push({ piece, at });
    });
  }
  return row;
}

/** Where letter `at` of `piece` begins (`end` false) or ends, read as if every letter were as wide as the next. */
function edge(piece: PrintedText, at: number, end: boolean): number {
  const count = [...piece.str].length || 1;
  return piece.x + (piece.width * (at + (end ? 1 : 0))) / count;
}

/**
 * The box of the `nth` (0-based) place one of `printed` stands on the printed lines at the `baselines`, read top to
 * bottom and left to right; each of `printed` is tried in order, and the first that is printed at all is the one
 * counted. Spaces do not count: LaTeX may print `[?]` as `[ ? ]`. `null` when it is not there that many times.
 */
export function placeMark(baselines: readonly number[], text: readonly PrintedText[], printed: readonly string[], nth: number): Rect | null {
  const rows = [...new Set(baselines)].sort((a, b) => a - b).map((baseline) => rowAt(text, baseline));
  for (const wanted of printed) {
    const squeezed = wanted.replace(/\s/g, '');
    if (squeezed === '') continue;
    const found: Rect[] = [];
    for (const row of rows) {
      for (let at = row.letters.indexOf(squeezed); at !== -1; at = row.letters.indexOf(squeezed, at + squeezed.length)) {
        const first = row.from[at]!;
        const last = row.from[at + squeezed.length - 1]!;
        const left = edge(first.piece, first.at, false);
        const right = edge(last.piece, last.at, true);
        const size = Math.max(first.piece.height, last.piece.height);
        found.push({ x: left, y: first.piece.y - size * 0.85, width: right - left, height: size * 1.2 });
      }
    }
    if (found.length > 0) return found[nth] ?? null;
  }
  return null;
}

/** What LaTeX prints where a citation or cross-reference leads nowhere, most particular first: an app style prints the
 * key and a question mark in bold (S21.6); natbib and plain BibTeX `[?]` or `(?)`; a cross-reference `??`; biblatex
 * the key itself. */
export function printedFor(kind: WantedPlace['kind'], name: string, style: string | null | undefined): string[] {
  if (kind === 'label') return ['??'];
  if (style === 'abnt' || style === 'apa' || style === 'ieee') return [`${name}?`];
  return ['[?]', '(?)', '??', name];
}

/**
 * Every citation whose key no reference has, from the index (each place it is written), then every broken
 * cross-reference, from the build's warnings; each counted among those of its kind before it on its line. `place` says
 * which file and line a warning belongs to (`drawer.diagnosticPlace`).
 */
export function wantedPlaces(
  index: BibliographyIndex | null,
  diagnostics: readonly Diagnostic[],
  place: (diagnostic: Diagnostic) => { file: string | null; line: number | null },
): WantedPlace[] {
  const places: WantedPlace[] = [];
  const counted = new Map<string, number>();
  const add = (file: string, line: number, kind: WantedPlace['kind'], name: string): void => {
    const onTheLine = `${kind} ${file}:${line}`;
    const nth = counted.get(onTheLine) ?? 0;
    counted.set(onTheLine, nth + 1);
    places.push({ file, line, kind, name, nth });
  };
  if (index) {
    const defined = new Set(index.entries.map((entry) => entry.key.toLowerCase()));
    for (const { key, file, line } of index.citations) if (!defined.has(key.toLowerCase())) add(file, line, 'citation', key);
  }
  for (const diagnostic of diagnostics) {
    if (diagnostic.rule !== 'undefined-reference') continue;
    const label = /Reference `([^']+)'/.exec(diagnostic.rawMessage)?.[1];
    const { file, line } = place(diagnostic);
    if (label !== undefined && file !== null && line !== null) add(file, line, 'label', label);
  }
  return places;
}
