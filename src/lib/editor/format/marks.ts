// For the tests of this folder only: a text with its selection drawn in it. `«…»` is a selection and
// `‸` a cursor, so that a test's row shows what someone sees instead of three offsets.

export interface Marked {
  text: string;
  from: number;
  to: number;
}

export function read(marked: string): Marked {
  const caret = marked.indexOf('‸');
  if (caret >= 0) return { text: marked.replace('‸', ''), from: caret, to: caret };
  const from = marked.indexOf('«');
  const to = marked.indexOf('»');
  if (from < 0 || to < from) throw new Error(`no selection is drawn in ${JSON.stringify(marked)}`);
  return { text: marked.replace('«', '').replace('»', ''), from, to: to - 1 };
}

export function mark({ text, from, to }: Marked): string {
  return from === to
    ? `${text.slice(0, from)}‸${text.slice(from)}`
    : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`;
}
