// What the window needs to know of the formatter's answers without loading the formatter itself: the types, and
// the key a citation as written is found by. `format.ts` pulls in citeproc-js and the styles, which belong in the
// Worker alone; anything the main window imports from here stays out of its bundle.

export type StyleId = 'abnt' | 'apa' | 'ieee';
/** In parentheses, "(Silva, 2019)", or with the name in the sentence, "Silva (2019)". */
export type Form = 'parens' | 'name';
export type Output = 'latex' | 'html' | 'text';

/** A citation as written in the text: its form, its keys, and natbib's optional texts. */
export interface Written {
  form: Form;
  keys: string[];
  prefix?: string | null;
  suffix?: string | null;
}

/** What `formatDocument` makes. */
export interface Formatted {
  /** The text of each citation as written, keyed by `writtenId`. A citation with a key that has no
   * reference is not here: the generated file prints its keys in bold with a question mark. */
  citations: Map<string, string>;
  /** The list of references, in the style's order: each cited reference once. */
  list: Array<{ id: string; text: string }>;
  /** Cited keys that have no reference, in the order first cited. */
  missing: string[];
}

/** The key a citation as written is found by in `Formatted.citations` and in the generated file. */
export function writtenId(written: Written): string {
  return [written.form, written.prefix ?? '', written.suffix ?? '', written.keys.join(',')].join('|');
}
