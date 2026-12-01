// The editor someone is writing in (S18.4): its CodeMirror view, the file it shows, and what is under the
// cursor. `Editor.svelte` says which view it is, as it does the cursor's line; the toolbar, the keys and
// the palette read it.
//
// What is under the cursor is read after the paint, never in the keystroke: a frame after the cursor has
// moved, and 100 ms after the last letter.

import type { EditorView } from '@codemirror/view';
import { isCitingSource } from '../paths';
import { pictureAt } from './format/picture';
import { columnCount, tableAt } from './format/table';
import { factsAt, NO_FACTS, WINDOW_CHARS, windowAround, type Facts } from './format/reader';

class ActiveEditor {
  /** Raw, because CodeMirror's view must never be proxied. `null` while a conflict stands in front. */
  view = $state.raw<EditorView | null>(null);
  path = $state<string | null>(null);
  facts = $state.raw<Facts>(NO_FACTS);
}

export const activeEditor = new ActiveEditor();

const AFTER_TYPING_MS = 100;
/** `activeEditor.view`, to be compared without being read: an effect says it, and would depend on it. */
let front: EditorView | null = null;
let typing: ReturnType<typeof setTimeout> | undefined;
/** The frame that was asked for, if one was: another view in front makes it nothing. */
let frame: object | undefined;

export function setActiveView(view: EditorView | null, path: string | null): void {
  clearTimeout(typing);
  typing = undefined;
  frame = undefined;
  front = view;
  activeEditor.view = view;
  activeEditor.path = path;
  activeEditor.facts = NO_FACTS;
  if (view) factsMayHaveChanged(view, false);
}

/** The cursor moved, or the text changed, in a view. */
export function factsMayHaveChanged(view: EditorView, textChanged: boolean): void {
  if (front !== view) return; // one that is being taken down, say
  if (textChanged) {
    clearTimeout(typing);
    typing = setTimeout(() => {
      typing = undefined;
      readFacts(view);
    }, AFTER_TYPING_MS);
  } else if (frame === undefined) {
    const asked = (frame = {});
    requestAnimationFrame(() => {
      // Not here: a frame's callback runs before it is painted.
      setTimeout(() => {
        if (frame !== asked) return;
        frame = undefined;
        if (typing === undefined) readFacts(view);
      });
    });
  }
}

function readFacts(view: EditorView): void {
  const { from, to } = view.state.selection.main;
  // A selection of a whole book would be read whole, for a button that looks pressed.
  if (!isCitingSource(activeEditor.path ?? '') || to - from > WINDOW_CHARS) {
    activeEditor.facts = NO_FACTS;
    return;
  }
  const { text, base } = windowAround(view.state.doc, from, to);
  const picture = pictureAt(text, from - base, to - base);
  const table = tableAt(text, from - base, to - base);
  activeEditor.facts = {
    ...factsAt(text, from - base, to - base),
    picture: picture && { size: picture.size },
    table: table && { columns: columnCount(table), row: table.row },
  };
}
