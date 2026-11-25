// Styled source (S18.8): what bold encloses is drawn bold, headings are larger, and the commands round
// them are small and muted.
//
// Every character stays where it is and can be read and selected: this only ever marks text. DESIGN.md
// §1.3 says why that is not the same as drawing the document. It reads what is in sight and no more, so
// the length of a document costs nothing.

import { RangeSetBuilder, type EditorState, Prec, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { DISPLAY, INLINE, tree, VERBATIM, WINDOW_CHARS, type Inline, type Node } from './format/reader';

export interface StyleRange {
  from: number;
  to: number;
  class: string;
}

const KINDS: Record<Inline, string> = {
  bold: 'bold',
  italic: 'italic',
  underline: 'underline',
  superscript: 'sup',
  subscript: 'sub',
  strike: 'strike',
  smallCaps: 'caps',
  typewriter: 'mono',
};

/** What a command's argument is drawn as. A heading's level is LaTeX's own, in every class. */
const DRAWN: ReadonlyMap<string, string> = new Map([
  ...(Object.keys(KINDS) as Inline[]).flatMap((kind) => INLINE[kind].reads.map((name) => [name, KINDS[kind]] as const)),
  ['part', 'h0'],
  ['chapter', 'h0'],
  ['section', 'h1'],
  ['subsection', 'h2'],
  ['subsubsection', 'h3'],
  ['paragraph', 'h4'],
  ['subparagraph', 'h4'],
]);

/** Environments whose columns stand under each other in the text. */
const TABLES: ReadonlySet<string> = new Set(['tabular', 'tabularx', 'tabulary', 'longtable', 'supertabular', 'array', 'tabbing']);

const plain = (name: string): string => name.replace(/\*$/, '');

/** In order, and no character twice. `inside` is the environment the text begins in, when that matters. */
export function styleRanges(text: string, inside: string | null = null): StyleRange[] {
  const out: StyleRange[] = [];
  const add = (from: number, to: number, names: readonly string[]): void => {
    if (from >= to || names.length === 0) return;
    const name = names.map((each) => `cm-tex-${each}`).join(' ');
    const last = out[out.length - 1];
    if (last && last.to === from && last.class === name) last.to = to;
    else out.push({ from, to, class: name });
  };
  /** `\begin{itemize}`, without what it is given. */
  const begins = (n: Node): number => n.from + /^\\(?:begin|end)\{[^}]*\}/.exec(text.slice(n.from, n.from + 90))![0].length;

  const walk = (nodes: readonly Node[], names: readonly string[]): void => {
    const inTable = names[0] === 'mono';
    const markup = (from: number, to: number): void => add(from, to, inTable ? ['mono', 'markup'] : ['markup']);
    for (const n of nodes) {
      switch (n.type) {
        case 'text':
        case 'space':
        case 'char':
          add(n.from, n.to, names);
          break;
        case 'math':
        case 'display':
        case 'verb':
        case 'verbatim':
        case 'atom':
          add(n.from, n.to, ['mono']);
          break;
        case 'amp':
        case 'comment':
        case 'blank':
          if (inTable) add(n.from, n.to, ['mono']);
          break;
        case 'break':
          markup(n.from, n.to);
          break;
        case 'item':
          markup(n.from, n.from + '\\item'.length);
          break;
        case 'edge':
          markup(n.from, begins(n));
          break;
        case 'env':
          markup(n.from, begins(n));
          walk(n.parts[0]!.nodes, TABLES.has(n.name!) ? ['mono'] : names);
          markup(n.parts[0]!.to, n.to);
          break;
        case 'script':
          for (const part of n.parts) walk(part.nodes, names);
          break;
        case 'group':
        case 'command': {
          const drawn = n.type === 'command' ? DRAWN.get(n.name!) : undefined;
          let at = n.from;
          for (const part of n.parts) {
            markup(at, part.from);
            walk(part.nodes, drawn ? [...names, drawn] : names);
            at = part.to;
          }
          markup(at, n.to);
          break;
        }
      }
    }
  };
  if (inside === null) walk(tree(text), []);
  else {
    const end = text.indexOf(`\\end{${inside}}`);
    const stop = end < 0 ? text.length : end;
    if (TABLES.has(plain(inside))) walk(tree(text.slice(0, stop)), ['mono']);
    else add(0, stop, ['mono']);
    for (const { from, to, class: name } of styleRanges(text.slice(stop))) out.push({ from: from + stop, to: to + stop, class: name });
  }
  return out;
}

const LINES_LOOKED_UP = 400;
const LONG_LINE = 2000;

/** The table, the formula or the verbatim text that `at` is inside of, and that began on a line above. */
export function openAbove(doc: Text, at: number): string | null {
  const ended = new Map<string, number>();
  const last = doc.lineAt(at).number - 1;
  for (let number = last; number > 0 && number > last - LINES_LOOKED_UP; number--) {
    const { text } = doc.line(number);
    if (text.length > LONG_LINE || !text.includes('\\')) continue;
    const found = [...text.replace(/(^|[^\\])%.*/, '$1').matchAll(/\\(begin|end)\{([A-Za-z]+\*?)\}/g)].reverse();
    for (const [, which, name] of found) {
      if (!TABLES.has(plain(name!)) && !VERBATIM.has(plain(name!)) && !DISPLAY.has(plain(name!))) continue;
      const count = ended.get(name!) ?? 0;
      if (which === 'end') ended.set(name!, count + 1);
      else if (count > 0) ended.set(name!, count - 1);
      else return name!;
    }
  }
  return null;
}

const LINES_ABOVE = 60;
/** Of a part in sight, however long its lines are, with what is read above it. */
const CHARS_ABOVE = 10_000;

/** Where the paragraph a place is in begins, as far up as anyone looks. */
function readFrom(doc: Text, from: number): number {
  let line = doc.lineAt(from);
  for (let up = 0; up < LINES_ABOVE && line.number > 1 && line.text.trim() !== ''; up++) {
    line = doc.line(line.number - 1);
  }
  return Math.max(line.from, from - CHARS_ABOVE);
}

let rebuilds = 0;

/** How often the marks have been worked out, for the tests: moving the cursor does not. */
export function styledRebuilds(): number {
  return rebuilds;
}

const marks = new Map<string, Decoration>();
const markOf = (name: string): Decoration => {
  let mark = marks.get(name);
  if (!mark) marks.set(name, (mark = Decoration.mark({ class: name })));
  return mark;
};

/** What of a view this needs, which is little enough to make one up in a test. */
type Seen = Pick<EditorView, 'visibleRanges'> & { state: Pick<EditorState, 'doc'> };

export class Styled {
  decorations: DecorationSet;

  constructor(view: Seen) {
    this.decorations = build(view);
  }

  update({ docChanged, viewportChanged, view }: Pick<ViewUpdate, 'docChanged' | 'viewportChanged'> & { view: Seen }): void {
    if (docChanged || viewportChanged) this.decorations = build(view);
  }
}

function build({ state, visibleRanges }: Seen): DecorationSet {
  rebuilds++;
  const builder = new RangeSetBuilder<Decoration>();
  let done = 0;
  for (const { from, to } of visibleRanges) {
    const start = Math.max(done, readFrom(state.doc, from));
    done = Math.min(to, start + WINDOW_CHARS);
    for (const range of styleRanges(state.doc.sliceString(start, done), openAbove(state.doc, start))) {
      builder.add(range.from + start, range.to + start, markOf(range.class));
    }
  }
  return builder.finish();
}

const theme = EditorView.baseTheme({
  '.cm-tex-markup': { color: 'var(--markup)', fontFamily: 'var(--font-mono)', fontWeight: 'normal', fontStyle: 'normal' },
  '.cm-tex-markup:not(.cm-tex-mono)': { fontSize: '0.85em' },
  '.cm-tex-bold': { fontWeight: 'bold' },
  '.cm-tex-italic': { fontStyle: 'italic' },
  '.cm-tex-underline': { textDecoration: 'underline' },
  '.cm-tex-strike': { textDecoration: 'line-through' },
  '.cm-tex-underline.cm-tex-strike': { textDecoration: 'underline line-through' },
  '.cm-tex-caps': { fontVariantCaps: 'small-caps' },
  '.cm-tex-mono': { fontFamily: 'var(--font-mono)' },
  '.cm-tex-sup': { verticalAlign: 'super', fontSize: '0.8em' },
  '.cm-tex-sub': { verticalAlign: 'sub', fontSize: '0.8em' },
  '.cm-tex-h0, .cm-tex-h1, .cm-tex-h2, .cm-tex-h3, .cm-tex-h4': { fontWeight: 'bold' },
  '.cm-tex-h0': { fontSize: '1.6em' },
  '.cm-tex-h1': { fontSize: '1.4em' },
  '.cm-tex-h2': { fontSize: '1.25em' },
  '.cm-tex-h3': { fontSize: '1.1em' },
});

/** Innermost, so that its colour and its size are the ones seen. */
export function styled(): Extension {
  return [Prec.highest(ViewPlugin.fromClass(Styled, { decorations: (plugin) => plugin.decorations })), theme];
}

/** Prose as in a book (S18.9). What has columns, or is read letter by letter, is marked `mono` above. */
export const readingLetters: Extension = EditorView.theme({
  '&': { fontSize: '16px' },
  '.cm-scroller': { fontFamily: 'var(--font-ui)' },
  '.cm-gutters': { fontSize: '14px', fontVariantNumeric: 'tabular-nums' },
  '.cm-tex-mono': { fontSize: '0.9em' },
});
