// The one list of problems (S21.9): the build's and the references', each of a kind the status bar counts, in
// reading order; and where F8 and Shift F8 go from the cursor.
//
// Pure: the controller hands in the build's diagnostics, the index's findings and where each diagnostic belongs.

import type { Diagnostic, Finding } from './ipc';

/** What the status bar counts: red for the PDF, purple for references, yellow for writing (hidden until Sprint 24). */
export type Kind = 'pdf' | 'references' | 'writing';

/** The kinds the status bar shows today, in its order. */
export const COUNTED: readonly Kind[] = ['pdf', 'references'];

/** One problem, from the build (`diagnostic`) or from the index (`finding`). `small` is one of LaTeX's minor warnings:
 * listed under *Small things*, never counted. */
export interface Problem {
  kind: Kind | 'small';
  /** Project-relative; `null` when nothing says which file. */
  file: string | null;
  /** 1-based; `null` when the place is not a line (a `.bib` entry, a file that is not there). */
  line: number | null;
  diagnostic?: Diagnostic;
  finding?: Finding;
}

/**
 * The kind of a build's diagnostic, or `null` for one not listed at all: the log's `undefined-citation`, since a
 * citation's problem is counted once, from the index, and in an app style the log may come from a build that read the
 * file before it was made again.
 */
export function kindOfDiagnostic(diagnostic: Diagnostic): Problem['kind'] | null {
  if (diagnostic.rule === 'undefined-citation') return null;
  if (diagnostic.rule === 'undefined-reference') return 'references';
  if (diagnostic.severity === 'error' || diagnostic.rule === 'lost-letter') return 'pdf';
  return 'small';
}

/** The kind of a finding of the index, or `null` for one not listed: a reference nobody cites (greyed in *References*
 * instead), and the wrong dash in a page range where the app's style writes ranges itself. */
export function kindOfFinding(finding: Finding, appStyle: boolean): Kind | null {
  if (finding.rule === 'never-cited') return null;
  if (finding.rule === 'page-range-dash' && appStyle) return null;
  return 'references';
}

function placeOfFinding(finding: Finding): { file: string; line: number | null } {
  const { jump } = finding;
  return { file: jump.file, line: jump.kind === 'texLine' ? jump.line : null };
}

/** The rank of a file in reading order; a file `order` does not list comes after every one it does. */
function rankIn(order: readonly string[], file: string | null): number {
  const index = file === null ? -1 : order.indexOf(file);
  return index === -1 ? order.length : index;
}

/**
 * Every problem in reading order: by file as `order` lists them (the document's files, then its `.bib` files), then
 * by line, a problem with no line first in its file. Ties keep the order they came in, the build's first.
 */
export function problemsFrom(input: {
  diagnostics: readonly Diagnostic[];
  findings: readonly Finding[];
  appStyle: boolean;
  place: (diagnostic: Diagnostic) => { file: string | null; line: number | null };
  order: readonly string[];
}): Problem[] {
  const problems: Problem[] = [];
  for (const diagnostic of input.diagnostics) {
    const kind = kindOfDiagnostic(diagnostic);
    if (kind === null) continue;
    const { file, line } = input.place(diagnostic);
    problems.push({ kind, file, line, diagnostic });
  }
  for (const finding of input.findings) {
    const kind = kindOfFinding(finding, input.appStyle);
    if (kind === null) continue;
    problems.push({ kind, ...placeOfFinding(finding), finding });
  }
  // `sort` is stable, so ties keep the order above.
  return problems.sort((a, b) => rankIn(input.order, a.file) - rankIn(input.order, b.file) || (a.line ?? 0) - (b.line ?? 0));
}

/** How many problems of each counted kind there are. */
export function countsOf(problems: readonly Problem[]): Record<Kind, number> {
  const counts: Record<Kind, number> = { pdf: 0, references: 0, writing: 0 };
  for (const problem of problems) if (problem.kind !== 'small') counts[problem.kind]++;
  return counts;
}

/** A place F8 can go: a problem, or a `% FILL IN:` placeholder. */
export interface Spot {
  file: string | null;
  line: number | null;
  problem?: Problem;
}

/**
 * The spot after the cursor (`direction` 1) or before it (-1), in reading order, wrapping round; `null` when there
 * are none. `spots` must already be in reading order. The cursor is a file and a line; a spot in the cursor's own line
 * is not "after" it, so pressing F8 again always moves on.
 */
export function nextSpot<T extends Spot>(
  spots: readonly T[],
  order: readonly string[],
  from: { file: string; line: number } | null,
  direction: 1 | -1,
): T | null {
  if (spots.length === 0) return null;
  if (from === null) return direction === 1 ? spots[0]! : spots[spots.length - 1]!;
  const compare = (spot: Spot): number =>
    rankIn(order, spot.file) - rankIn(order, from.file) || (spot.file === from.file ? (spot.line ?? 0) - from.line : 0);
  if (direction === 1) return spots.find((spot) => compare(spot) > 0) ?? spots[0]!;
  for (let index = spots.length - 1; index >= 0; index--) if (compare(spots[index]!) < 0) return spots[index]!;
  return spots[spots.length - 1]!;
}

/** Problems and placeholders together, in reading order: what F8 visits when no kind is chosen. */
export function withPlaceholders(
  problems: readonly Problem[],
  placeholders: ReadonlyMap<string, readonly number[]>,
  order: readonly string[],
): Spot[] {
  const spots: Spot[] = problems.map((problem) => ({ file: problem.file, line: problem.line, problem }));
  for (const [file, lines] of placeholders) for (const line of lines) spots.push({ file, line });
  return spots.sort((a, b) => rankIn(order, a.file) - rankIn(order, b.file) || (a.line ?? 0) - (b.line ?? 0));
}
