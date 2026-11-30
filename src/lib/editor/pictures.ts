// Pictures in the text (S19.5; S19.8 adds the small pictures under each one). Here only the mark of where
// dropped pictures will go: a line across the text at the end of the paragraph under the pointer.

import { StateEffect, StateField, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { paragraphEnd } from './format/picture';

/** Where a drop would go: a paragraph's end, or `null` once the files have left or landed. */
export const showDropAt = StateEffect.define<number | null>();

class DropLine extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const line = document.createElement('div');
    line.className = 'cm-picture-drop';
    line.setAttribute('aria-hidden', 'true');
    return line;
  }
}

const LINE = Decoration.widget({ widget: new DropLine(), block: true, side: 1 });

export const dropMarker = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    let next = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(showDropAt)) continue;
      const at = effect.value;
      const ranges: Range<Decoration>[] = at === null ? [] : [LINE.range(Math.min(at, transaction.state.doc.length))];
      next = Decoration.set(ranges);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const dropTheme = EditorView.baseTheme({
  '.cm-picture-drop': { height: '0', borderTop: '3px solid var(--accent, #6c9ef8)', margin: '2px 0' },
});

/** Where pictures dropped at `x`, `y` (the page's pixels) go: the end of the paragraph there. `null` outside
 * the text. */
export function dropPlace(view: EditorView, x: number, y: number): number | null {
  const box = view.scrollDOM.getBoundingClientRect();
  if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
  return paragraphEnd(view.state.doc.toString(), view.posAtCoords({ x, y }, false));
}
