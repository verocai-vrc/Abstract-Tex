// Text made safe to stand in a LaTeX file: the generated references file (S21.6) prints what the formatter
// made, and a reference's title or a URL may hold any of TeX's ten special characters.
//
// Pure, no DOM, so the formatter's Worker and the tests both use it.

const SPECIAL: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  // A no-break space from the `.bib` (`Fig.~3`) is TeX's own tie again.
  ' ': '~',
};

/** `text` with every character TeX gives a meaning to written so that it prints as itself. */
export function escapeLatex(text: string): string {
  return text.replace(/[\\{}&%$#_~^ ]/g, (character) => SPECIAL[character]!);
}

/** A URL or DOI already escaped by `escapeLatex`, allowed to break after each `/` and `.`, as a long address must. */
export function breakableAddress(escaped: string): string {
  return escaped.replace(/([/.])(?=.)/g, '$1\\allowbreak{}');
}
