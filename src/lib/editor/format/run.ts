// From a press to the editor (S18.4): the pure edits of this folder, as one transaction and one undo
// step, for one selection or for several.

import { ChangeSet, EditorSelection, type EditorState, type SelectionRange, type Text, type TransactionSpec } from '@codemirror/state';
import type { EditorView, KeyBinding } from '@codemirror/view';
import type { FormatId } from '../../format-controller.svelte';
import type { Declined, Edit } from './inline';
import { enterInList } from './list';
import { windowAround, type Reason } from './reader';

/** What a button does to a text. `want` is which way, where a press can go two ways. */
export type Press = (text: string, from: number, to: number, want?: boolean) => Edit | Declined;

/** One range's press, in the document's own offsets. */
function pressAt(doc: Text, range: SelectionRange, press: Press, want?: boolean): Edit | Declined {
  const { text, base } = windowAround(doc, range.from, range.to);
  const edit = press(text, range.from - base, range.to - base, want);
  if ('declined' in edit) return edit;
  return {
    ...edit,
    changes: edit.changes.map((c) => ({ from: c.from + base, to: c.to + base, insert: c.insert })),
    anchor: edit.anchor + base,
    head: edit.head + base,
  };
}

/** A press on every range, or on none. Several go one way: on, unless every one of them is on. */
export function pressOn(state: EditorState, press: Press): TransactionSpec | Declined {
  const ranges = state.selection.ranges;
  let want: boolean | undefined;
  if (ranges.length > 1) {
    const alone = ranges.map((range) => pressAt(state.doc, range, press));
    const refusal = alone.find((edit) => 'declined' in edit);
    if (refusal) return refusal as Declined;
    want = !alone.every((edit) => (edit as Edit).off);
  }

  // From the last to the first, each on the text the ones after it have left. On the text alone, never on
  // a state made from `state`: the language's parse context shares its list of skipped ranges with the
  // states made from it, and a parse of the longer text would write its stop into the live one (S19.3).
  let now = state.doc;
  let all = ChangeSet.empty(state.doc.length);
  const done: SelectionRange[] = [];
  for (let i = ranges.length - 1; i >= 0; i--) {
    const range = ranges[i]!.map(all);
    const edit = pressAt(now, range, press, want);
    if ('declined' in edit) return edit;
    const changes = ChangeSet.of(edit.changes, now.length);
    all = all.compose(changes);
    for (let k = 0; k < done.length; k++) done[k] = done[k]!.map(changes, 1);
    const [anchor, head] = range.head < range.anchor ? [edit.head, edit.anchor] : [edit.anchor, edit.head];
    done.push(EditorSelection.range(anchor, head));
    now = changes.apply(now);
  }
  done.reverse();
  return { changes: all, selection: EditorSelection.create(done, state.selection.mainIndex) };
}

/** Presses on the live view, as one step of undo, of which `also` is a part. Answers why nothing was done,
 * or null. */
export function pressIn(view: EditorView, undo: { stopCapturing(): void }, press: Press, also?: () => void): Reason | null {
  if (view.state.readOnly) return null;
  const spec = pressOn(view.state, press);
  if ('declined' in spec) return (spec as Declined).declined;
  undo.stopCapturing();
  view.dispatch({ ...spec, scrollIntoView: true, userEvent: 'input.format' });
  also?.();
  undo.stopCapturing();
  return null;
}

/** The text a press would write. */
export function writtenBy(state: EditorState, press: Press): string {
  const spec = pressOn(state, press);
  let written = '';
  if ('declined' in spec) return written;
  (spec.changes as ChangeSet).iterChanges((_fromA, _toA, _fromB, _toB, insert) => void (written += insert.toString()));
  return written;
}

export interface FormatRequests {
  press(id: FormatId): void;
  /** The cursor moved, or the text changed. */
  moved(view: EditorView, textChanged: boolean): void;
}

/** Enter in a list, or false. One cursor only: with several, each is where the editor puts it. */
function nextItem(view: EditorView): boolean {
  const { state } = view;
  const { main, ranges } = state.selection;
  if (state.readOnly || ranges.length > 1 || !main.empty) return false;
  const spec = pressOn(state, (text, at) => enterInList(text, at) ?? { declined: 'paragraph' });
  if ('declined' in spec) return false;
  view.dispatch({ ...spec, scrollIntoView: true, userEvent: 'input' });
  return true;
}

/** The keys Word has, only with the focus in the text. Each is taken whatever comes of it, so that the
 * webview's own bold never runs; but Enter is only taken in a list. */
export function formatKeymap(requests: Pick<FormatRequests, 'press'>): KeyBinding[] {
  const key = (chord: string, id: FormatId): KeyBinding => ({
    key: chord,
    preventDefault: true,
    run: () => {
      requests.press(id);
      return true;
    },
  });
  return [key('Mod-b', 'bold'), key('Mod-i', 'italic'), key('Mod-u', 'underline'), { key: 'Enter', run: nextItem }];
}
