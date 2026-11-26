// What *Cross-reference* lists and writes (S18.14): the headings, captioned figures and tables and numbered
// formulas of a file; the label one is given when it has none, and where; and `Section~\ref{…}` in the
// document's language.
//
// Pure, as the rest of `format/` is: the controller reads the files and makes the label.

import type { LineEdit } from '../../document';
import type { Settings } from '../../ipc';
import { activeText, argumentSpan } from '../../outline';
import type { Declined, Edit } from './inline';
import { placeIn, tree } from './reader';

export type TargetKind = 'part' | 'chapter' | 'section' | 'figure' | 'table' | 'formula';

export interface Target {
  kind: TargetKind;
  title: string;
  /** 1-based, where the heading or the environment begins. */
  line: number;
  label: string | null;
  /** Where a label is made, with `\label{}` empty; `null` when it has one, or no line can take one. The caller fills in `file`. */
  labelAt: LineEdit | null;
}

const HEADING = /\\(part|chapter|section|subsection|subsubsection)(?![a-zA-Z])(\*)?/g;
const FLOAT = /\\begin\{(figure|table)\*?\}/g;
const FORMULA = /\\begin\{(equation|align|gather|multline|flalign|eqnarray)(\*)?\}/g;
const LABEL = /\\label\{\s*([^}]*?)\s*\}/;
const CAPTION = /\\caption(?![a-zA-Z*])/;

const HEADING_KIND: Record<string, TargetKind> = {
  part: 'part',
  chapter: 'chapter',
  section: 'section',
  subsection: 'section',
  subsubsection: 'section',
};

/** The line with an empty `\label{}` at `at`, as the edit that makes it. */
const labelHere = (lines: readonly string[], index: number, at: number): LineEdit => {
  const line = lines[index]!;
  return { file: '', line: index + 1, expected: line, text: `${line.slice(0, at)}\\label{}${line.slice(at)}`, how: 'replace' };
};

/** The first label from line `from` to the line that holds `end` (or the last line), and that line's index. */
function labelUntil(lines: readonly string[], from: number, end: RegExp): { label: string | null; last: number } {
  let label: string | null = null;
  let i = from;
  for (; i < lines.length; i++) {
    const active = activeText(lines[i]!);
    label ??= LABEL.exec(active)?.[1] ?? null;
    if (end.test(active)) break;
  }
  return { label, last: Math.min(i, lines.length - 1) };
}

/** Every target in a file's text, in the order they stand. Comments are passed over. */
export function scanTargets(text: string): Target[] {
  const lines = text.split('\n');
  const found: Target[] = [];
  lines.forEach((line, index) => {
    const active = activeText(line);
    const here: { at: number; target: Target }[] = [];

    for (const m of active.matchAll(HEADING)) {
      if (m[2]) continue; // starred: it has no number
      const span = argumentSpan(active, m.index + m[0].length);
      const after = span ? active.slice(span.endIndex) : '';
      const next = activeText(lines[index + 1] ?? '').trim();
      const label = LABEL.exec(after)?.[1] ?? (next.startsWith('\\label') ? (LABEL.exec(next)?.[1] ?? null) : null);
      if (!span && label === null) continue; // a title over several lines, which cannot be given a label
      const title = span?.title ?? '';
      const labelAt = label === null && span ? labelHere(lines, index, span.endIndex) : null;
      here.push({ at: m.index, target: { kind: HEADING_KIND[m[1]!]!, title, line: index + 1, label, labelAt } });
    }

    for (const m of active.matchAll(FLOAT)) {
      const kind = m[1] as 'figure' | 'table';
      const end = new RegExp(`\\\\end\\{${kind}\\*?\\}`);
      const { label, last } = labelUntil(lines, index, end);
      for (let i = index; i <= last; i++) {
        const inside = activeText(lines[i]!);
        const start = i === index ? m.index : 0;
        const caption = CAPTION.exec(inside.slice(start));
        if (!caption) continue;
        const span = argumentSpan(inside, start + caption.index + caption[0].length);
        if (!span && label === null) break;
        const labelAt = label === null && span ? labelHere(lines, i, span.endIndex) : null;
        here.push({ at: m.index, target: { kind, title: span?.title ?? '', line: index + 1, label, labelAt } });
        break;
      }
    }

    for (const m of active.matchAll(FORMULA)) {
      if (m[2]) continue;
      const end = new RegExp(`\\\\end\\{${m[1]}\\}`);
      const { label, last } = labelUntil(lines, index, end);
      const body = [active.slice(m.index + m[0].length), ...lines.slice(index + 1, last).map(activeText)];
      const title = (body.map((each) => each.trim()).find((each) => each !== '' && !each.startsWith('\\label')) ?? '').slice(0, 60);
      const labelAt = label === null ? labelHere(lines, index, m.index + m[0].length) : null;
      here.push({ at: m.index, target: { kind: 'formula', title, line: index + 1, label, labelAt } });
    }

    here.sort((a, b) => a.at - b.at);
    for (const { target } of here) found.push(target);
  });
  return found;
}

/** The labels a file's text has, outside its comments. */
export function labelsIn(text: string): Set<string> {
  const labels = new Set<string>();
  for (const line of text.split('\n')) {
    for (const m of activeText(line).matchAll(/\\label\{\s*([^}]*?)\s*\}/g)) labels.add(m[1]!);
  }
  return labels;
}

/** The edit with its label's name written in. */
export const labelled = (edit: LineEdit, label: string): LineEdit => ({ ...edit, text: edit.text.replace('\\label{}', `\\label{${label}}`) });

const PREFIX: Record<TargetKind, string> = { part: 'part:', chapter: 'ch:', section: 'sec:', figure: 'fig:', table: 'tab:', formula: 'eq:' };

/** A title's words, as a label has them: no formula, no command, no accent; at most seven. */
function slug(title: string): string {
  return title
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\[a-zA-Z]+\*?/g, ' ')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '')
    .slice(0, 7)
    .join('-');
}

/** A new label for a target, from its title, that no other has. A formula's is numbered. */
export function labelFor(target: Target, taken: ReadonlySet<string>): string {
  const prefix = PREFIX[target.kind];
  const words = target.kind === 'formula' ? '' : slug(target.title);
  if (words === '') {
    let n = 1;
    while (taken.has(`${prefix}${n}`)) n++;
    return `${prefix}${n}`;
  }
  const base = `${prefix}${words}`;
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

type Language = 'en' | 'pt' | 'es' | 'fr' | 'de' | 'it';

const NAMES: Record<Language, Record<TargetKind, string>> = {
  en: { part: 'Part', chapter: 'Chapter', section: 'Section', figure: 'Figure', table: 'Table', formula: 'Equation' },
  pt: { part: 'Parte', chapter: 'Capítulo', section: 'Seção', figure: 'Figura', table: 'Tabela', formula: 'Equação' },
  es: { part: 'Parte', chapter: 'Capítulo', section: 'Sección', figure: 'Figura', table: 'Tabla', formula: 'Ecuación' },
  fr: { part: 'Partie', chapter: 'Chapitre', section: 'Section', figure: 'Figure', table: 'Tableau', formula: 'Équation' },
  de: { part: 'Teil', chapter: 'Kapitel', section: 'Abschnitt', figure: 'Abbildung', table: 'Tabelle', formula: 'Gleichung' },
  it: { part: 'Parte', chapter: 'Capitolo', section: 'Sezione', figure: 'Figura', table: 'Tabella', formula: 'Equazione' },
};

/** The language as `babel` or `polyglossia` names it, among those six; any other is English. */
function languageOf(name: string | null): Language {
  const said = (name ?? '').toLowerCase();
  if (['brazil', 'brazilian', 'portuguese', 'portuges'].includes(said)) return 'pt';
  if (said === 'spanish') return 'es';
  if (['french', 'francais', 'frenchb', 'acadian', 'canadien'].includes(said)) return 'fr';
  if (['german', 'ngerman', 'austrian', 'naustrian', 'swissgerman', 'nswissgerman'].includes(said)) return 'de';
  if (said === 'italian') return 'it';
  return 'en';
}

/** What is written for a target: its kind's word, a tie, and its number; a formula's in brackets. */
export function referenceTo(target: Target, label: string, settings: Settings): string {
  const word = NAMES[languageOf(settings.language)][target.kind];
  if (target.kind !== 'formula') return `${word}~\\ref{${label}}`;
  return settings.loaded.includes('amsmath') ? `${word}~\\eqref{${label}}` : `${word}~(\\ref{${label}})`;
}

/** The reference after the selection or at the cursor, among words only, a space from a word it would touch. */
export function insertReference(text: string, from: number, to: number, written: string): Edit | Declined {
  const { place } = placeIn(tree(text), from, to);
  if (place !== 'text') return { declined: place };
  const insert = to > 0 && /[\p{L}\p{N}]/u.test(text[to - 1]!) ? ` ${written}` : written;
  return { changes: [{ from: to, to, insert }], anchor: to + insert.length, head: to + insert.length };
}
