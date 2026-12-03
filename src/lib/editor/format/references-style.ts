// A style for the document (S21.7): whether its settings set its references up themselves, and the edits that
// give it one of the app's styles — the generated file read among the settings, natbib's and cite's lines and
// `\bibliographystyle` taken out, and a `\bibliography{references}` where the list is to print.
//
// Pure, as the rest of `format/` is: the controller applies the edits.

import type { Settings } from '../../ipc';
import type { LineEdit } from '../../document';
import type { StyleId } from '../../references/written';
import { uncommented, whereTheyGo } from './cite-insert';
import type { Family } from './heading';

/** What `[references] style` holds: a style the app formats in, or the document's own. */
export type DocumentStyle = StyleId | 'own';

/** The line that reads the generated file. */
export const INPUT_LINE = '\\input{abstract-references}';

/** Packages whose lines an app style takes out: they would define the same commands differently. */
const OWN_PACKAGES = ['natbib', 'cite'];

const STYLE_COMMAND = /\\bibliographystyle\s*\{([^{}]*)\}/g;

/**
 * Whether the document sets its references up itself: `'biblatex'` (never switched), `'own'` for `natbib`,
 * `cite` or a `\bibliographystyle` other than `plain` — `plain` alone is what the app's templates wrote, so
 * those documents are simply asked — and `null` for neither.
 */
export function detectOwnStyle(settings: Settings | null, texts: readonly string[]): 'biblatex' | 'own' | null {
  const loaded = settings?.loaded ?? [];
  if (loaded.includes('biblatex')) return 'biblatex';
  if (OWN_PACKAGES.some((name) => loaded.includes(name))) return 'own';
  for (const text of texts) {
    for (const found of uncommented(text).matchAll(STYLE_COMMAND)) {
      if (found[1]!.trim() !== 'plain') return 'own';
    }
  }
  return null;
}

/** `line` without `names` in its `\usepackage{…}` list; the whole command goes when nothing else is in it. */
function withoutPackages(line: string, names: readonly string[]): string {
  const changed = line.replace(/\\usepackage\s*(\[[^\]]*\])?\s*\{([^{}]*)\}/, (whole, _options, list: string) => {
    const kept = list.split(',').filter((name) => !names.includes(name.trim()));
    if (kept.length === list.split(',').length) return whole;
    return kept.length === 0 ? '' : whole.replace(`{${list}}`, `{${kept.join(',')}}`);
  });
  return changed.trim() === '' ? '' : changed;
}

/** A line without its `\bibliographystyle{…}`; empty when nothing else was on it. */
function withoutStyleCommand(line: string): string {
  const changed = line.replace(STYLE_COMMAND, '');
  return changed.trim() === '' ? '' : changed;
}

/** The order edits are applied in: from the last line up, so earlier line numbers still hold; on one line, what
 * goes after it, then the line itself, then what goes before it, so each still finds the text it expects. */
const SAME_LINE_ORDER: Record<LineEdit['how'], number> = { after: 0, replace: 1, before: 2 };

/**
 * The edits that give a document one of the app's styles, or `null` when there is no safe place for the line
 * that reads the generated file. `texts` are the open texts of the document's files by project path, the root
 * and the settings' files among them; `root` is the main file.
 */
export function planStyleEdits(
  settings: Settings,
  texts: Readonly<Record<string, string>>,
  root: string,
  family: Family,
): LineEdit[] | null {
  const edits: LineEdit[] = [];
  const all = Object.values(texts).map(uncommented).join('\n');

  // The generated file, before hyperref as S18 orders what is added, else where a package line would go.
  if (!all.includes(INPUT_LINE)) {
    const hyperref = settings.packages.find((each) => each.name === 'hyperref');
    const at = hyperref ? { place: hyperref.place, side: 'before' as const } : settings.addAt;
    if (!at) return null;
    edits.push({ file: at.place.file, line: at.place.line, expected: at.place.text, text: INPUT_LINE, how: at.side });
  }

  // natbib's and cite's lines, each line once whatever it loads.
  const seen = new Set<string>();
  for (const each of settings.packages) {
    if (!OWN_PACKAGES.includes(each.name)) continue;
    const { file, line, text } = each.place;
    if (seen.has(`${file}:${line}`)) continue;
    seen.add(`${file}:${line}`);
    edits.push({ file, line, expected: text, text: withoutPackages(text, OWN_PACKAGES), how: 'replace' });
  }

  // Every `\bibliographystyle`, wherever it is written.
  for (const [file, text] of Object.entries(texts)) {
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      if (!/\\bibliographystyle\s*\{/.test(uncommented(line))) return;
      edits.push({ file, line: index + 1, expected: line, text: withoutStyleCommand(line), how: 'replace' });
    });
  }

  // The list prints where `\bibliography` is; a document with none gets one before `\end{document}`.
  const rootText = texts[root];
  if (rootText !== undefined && !/\\bibliography\s*\{/.test(all)) {
    const list = whereTheyGo(root, rootText, family, false);
    if (list) edits.push(list);
  }

  return edits.sort((a, b) =>
    a.file !== b.file ? a.file.localeCompare(b.file) : b.line - a.line || SAME_LINE_ORDER[a.how] - SAME_LINE_ORDER[b.how],
  );
}
