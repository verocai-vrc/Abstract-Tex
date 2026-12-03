// Purple in the writing area (S21.10): a wavy purple line under each citation key that names no reference,
// and under each cross-reference to a label nothing has. Hovering, or `Ctrl .` with the cursor on it, says so
// and offers what fixes it: *Find by DOI…* and *Choose another reference…* for a key, *Choose a label…* for a
// label. The actions themselves are the controller's; this file only finds the places and draws them.
//
// What is missing comes from outside: the keys from the references' index, the labels from the last build's
// log (only a build knows every label of every file). The places are found here, in the text, skipping
// comments and `\verb`, as the lost letters' are (S20.13).

import { RangeSetBuilder, StateEffect, StateField, type EditorState } from '@codemirror/state';
import { closeHoverTooltips, Decoration, type DecorationSet, EditorView, hoverTooltip, keymap, showTooltip, type Tooltip } from '@codemirror/view';
import type { BibliographyIndex, Diagnostic } from '../ipc';
import { words } from '../words';
import { labelsIn } from './format/targets';

/** A key in a citation, or a label in a cross-reference, where it is written. */
export interface NameRange {
  from: number;
  to: number;
  kind: 'citation' | 'label';
  name: string;
}

/** What the document lacks: keys no reference has, labels nothing gives. */
export interface Missing {
  keys: ReadonlySet<string>;
  labels: ReadonlySet<string>;
}

const REFERENCE_COMMANDS = new Set(['ref', 'eqref', 'pageref', 'autoref', 'cref', 'Cref', 'nameref', 'vref', 'Vref', 'cpageref', 'Cpageref', 'labelcref']);

/** Whether a command's braces hold citation keys (`\cite`, `\citep`, `\parencite`, `\Citet`…) or labels. */
function kindOfCommand(name: string): NameRange['kind'] | null {
  if (/cite/i.test(name)) return 'citation';
  return REFERENCE_COMMANDS.has(name) ? 'label' : null;
}

/** The names in the braces after a command that ends at `at`, past its `*` and its `[…]`s, pushed on `found`.
 * Answers where reading goes on. Braces that hold anything a name never has (`{`, `\`, `%`) are not names. */
function readNames(text: string, at: number, kind: NameRange['kind'], found: NameRange[]): number {
  let end = at;
  if (text[end] === '*') end++;
  while (text[end] === '[') {
    const close = text.indexOf(']', end);
    if (close === -1) return at;
    end = close + 1;
  }
  if (text[end] !== '{') return at;
  const close = text.indexOf('}', end);
  if (close === -1 || /[{\\%]/.test(text.slice(end + 1, close))) return at;
  let start = end + 1;
  for (const piece of text.slice(end + 1, close).split(',')) {
    const name = piece.trim();
    const lead = piece.length - piece.trimStart().length;
    // `\nocite{*}` cites every reference: `*` names none.
    if (name !== '' && name !== '*') found.push({ from: start + lead, to: start + lead + name.length, kind, name });
    start += piece.length + 1;
  }
  return close + 1;
}

/** Every citation key and cross-reference label written in `text`, outside comments and `\verb`, in order. */
export function nameRanges(text: string): NameRange[] {
  const found: NameRange[] = [];
  let at = 0;
  while (at < text.length) {
    const character = text[at];
    if (character === '%') {
      const lineEnd = text.indexOf('\n', at);
      at = lineEnd === -1 ? text.length : lineEnd + 1;
      continue;
    }
    if (character !== '\\') {
      at++;
      continue;
    }
    const name = /^[A-Za-z]+/.exec(text.slice(at + 1, at + 40))?.[0];
    if (name === undefined) {
      // `\%` is a percent sign and `\\` a line break: the two characters go together, so a `%` read
      // next is one that starts a comment.
      at += 2;
      continue;
    }
    let after = at + 1 + name.length;
    if (name === 'verb') {
      const starred = text[after] === '*' ? 1 : 0;
      const delimiter = text[after + starred];
      const close = delimiter === undefined ? -1 : text.indexOf(delimiter, after + starred + 1);
      if (close !== -1 && !text.slice(after, close).includes('\n')) after = close + 1;
    } else {
      const kind = kindOfCommand(name);
      if (kind) after = readNames(text, after, kind, found);
    }
    at = after;
  }
  return found;
}

/** The places in `text` that name something missing. A label this text gives now is not one, whatever the last
 * build said: it was written since. */
export function referenceMarks(text: string, missing: Missing): NameRange[] {
  if (missing.keys.size === 0 && missing.labels.size === 0) return [];
  const givenHere = missing.labels.size > 0 ? labelsIn(text) : new Set<string>();
  return nameRanges(text).filter((range) =>
    range.kind === 'citation' ? missing.keys.has(range.name) : missing.labels.has(range.name) && !givenHere.has(range.name),
  );
}

/** What is missing, from the index (keys no reference has, even ignoring capitals: a key that differs only in them
 * is another problem) and the last build's warnings (labels it could not find). */
export function missingFrom(index: BibliographyIndex | null, diagnostics: readonly Diagnostic[]): Missing {
  const keys = new Set<string>();
  if (index) {
    const defined = new Set(index.entries.map((entry) => entry.key));
    const definedIgnoringCase = new Set(index.entries.map((entry) => entry.key.toLowerCase()));
    for (const { key } of index.citations) if (!defined.has(key) && !definedIgnoringCase.has(key.toLowerCase())) keys.add(key);
  }
  const labels = new Set<string>();
  for (const diagnostic of diagnostics) {
    if (diagnostic.rule !== 'undefined-reference') continue;
    const label = /Reference `([^']+)'/.exec(diagnostic.rawMessage)?.[1];
    if (label !== undefined) labels.add(label);
  }
  return { keys, labels };
}

/** Tell the editor what is missing; its text is read again for the places. */
export const setMissing = StateEffect.define<Missing>();

function build(text: string, missing: Missing): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const range of referenceMarks(text, missing)) {
    builder.add(range.from, range.to, Decoration.mark({ class: 'cm-reference-missing', range }));
  }
  return builder.finish();
}

/** The underlines. Typing moves them with the text, and drops one whose name is typed over: that key is no longer the
 * missing one. The next index or build draws them all again. */
export const referenceMarksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setMissing)) return build(transaction.newDoc.toString(), effect.value);
    }
    if (!transaction.docChanged || value.size === 0) return value;
    return value.map(transaction.changes).update({
      filter: (from, to, decoration) => transaction.newDoc.sliceString(from, to) === (decoration.spec.range as NameRange).name,
    });
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The underlined name at `pos`, where it stands now, or `null`. */
export function markAt(state: EditorState, pos: number): NameRange | null {
  let found: NameRange | null = null;
  state.field(referenceMarksField, false)?.between(pos, pos, (from, to, decoration) => {
    found = { ...(decoration.spec.range as NameRange), from, to };
    return false;
  });
  return found;
}

/** What the controller does for each action. Each is handed the name and where it stands. */
export interface ReferenceActions {
  findByDoi(range: NameRange, view: EditorView): void;
  chooseReference(range: NameRange, view: EditorView): void;
  chooseLabel(range: NameRange, view: EditorView): void;
}

/** The sentence and its actions, as one box: for the pointer's hover and for `Ctrl .`. */
function explanation(range: NameRange, view: EditorView, actions: ReferenceActions, close: () => void): HTMLElement {
  const box = document.createElement('div');
  box.className = 'cm-reference-hover';
  const sentence = document.createElement('p');
  const said = words.references.marks;
  sentence.textContent = range.kind === 'citation' ? said.noReference(range.name) : said.noLabel(range.name);
  box.append(sentence);
  const offered: [string, (range: NameRange, view: EditorView) => void][] =
    range.kind === 'citation'
      ? [
          [said.findByDoi, actions.findByDoi],
          [said.chooseReference, actions.chooseReference],
        ]
      : [[said.chooseLabel, actions.chooseLabel]];
  for (const [label, run] of offered) {
    const button = document.createElement('button');
    button.textContent = label;
    button.addEventListener('click', () => {
      close();
      run(range, view);
    });
    box.append(button);
  }
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    close();
    view.focus();
  });
  return box;
}

/** Open or close the `Ctrl .` box. */
const showFixes = StateEffect.define<NameRange | null>();

/** The `Ctrl .` box: open on the name the cursor was on until the text or the cursor moves. */
function fixesField(actions: ReferenceActions) {
  return StateField.define<Tooltip | null>({
    create: () => null,
    update(value, transaction) {
      for (const effect of transaction.effects) {
        if (!effect.is(showFixes)) continue;
        const range = effect.value;
        if (range === null) return null;
        return {
          pos: range.from,
          above: true,
          create: (view) => {
            const dom = explanation(range, view, actions, () => view.dispatch({ effects: showFixes.of(null) }));
            // Keyboard first: the box's first action has the focus, Tab goes to the next, Escape back to the text.
            return { dom, mount: () => dom.querySelector('button')?.focus() };
          },
        };
      }
      return transaction.docChanged || transaction.selection ? null : value;
    },
    provide: (field) => showTooltip.from(field),
  });
}

/** The purple of the look in use (`--references`, in `app.css`), wavy, as the build's lost letters are underlined. */
const theme = EditorView.baseTheme({
  '.cm-reference-missing': {
    textDecoration: 'underline wavy var(--references)',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '3px',
  },
  '.cm-reference-hover': {
    // Its own width: near the editor's right edge the box is moved left, not squeezed into a column.
    width: 'max-content',
    maxWidth: '420px',
    padding: '6px 10px',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    fontFamily: 'var(--font-ui)',
    fontSize: '13px',
  },
  '.cm-reference-hover p': { margin: '0', flexBasis: '100%' },
});

/** The extension: the underlines, their hover, and `Ctrl .`. */
export function referenceMarkings(actions: ReferenceActions) {
  const fixes = fixesField(actions);
  return [
    referenceMarksField,
    fixes,
    theme,
    hoverTooltip((view, pos) => {
      // With the `Ctrl .` box open, the pointer's would say the same thing a second time.
      if (view.state.field(fixes) !== null) return null;
      const range = markAt(view.state, pos);
      if (!range) return null;
      return { pos: range.from, end: range.to, above: true, create: () => ({ dom: explanation(range, view, actions, () => view.dispatch({ effects: closeHoverTooltips })) }) };
    }),
    keymap.of([
      {
        key: 'Mod-.',
        run: (view) => {
          const range = markAt(view.state, view.state.selection.main.head);
          if (!range) return false;
          view.dispatch({ effects: [showFixes.of(range), closeHoverTooltips] });
          return true;
        },
      },
    ]),
  ];
}

/** Tell `view` what the document lacks. */
export function applyMissing(view: EditorView, missing: Missing): void {
  view.dispatch({ effects: setMissing.of(missing) });
}
