import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { dropMarker, showDropAt } from './pictures';

const at = (state: EditorState): number[] => {
  const found: number[] = [];
  state.field(dropMarker).between(0, state.doc.length, (from) => void found.push(from));
  return found;
};

describe('where a drop will go', () => {
  const start = EditorState.create({ doc: 'One.\n\nTwo.', extensions: dropMarker });

  it('is marked at the place given, and nowhere after null', () => {
    const shown = start.update({ effects: showDropAt.of(4) }).state;
    expect(at(shown)).toEqual([4]);
    expect(at(shown.update({ effects: showDropAt.of(null) }).state)).toEqual([]);
  });

  it('moves with the text typed before it', () => {
    const shown = start.update({ effects: showDropAt.of(4) }).state;
    expect(at(shown.update({ changes: { from: 0, insert: 'ab' } }).state)).toEqual([6]);
  });
});
