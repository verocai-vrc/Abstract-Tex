import { describe, expect, it } from 'vitest';
import { FIRST_ANSWER, nextFocusIndex } from './dialog';

describe('nextFocusIndex', () => {
  it('moves forward and wraps from the last to the first', () => {
    expect(nextFocusIndex(3, 0, false)).toBe(1);
    expect(nextFocusIndex(3, 2, false)).toBe(0);
  });

  it('moves back and wraps from the first to the last', () => {
    expect(nextFocusIndex(3, 2, true)).toBe(1);
    expect(nextFocusIndex(3, 0, true)).toBe(2);
  });

  it('starts at an end when focus is on the dialog itself or outside it', () => {
    expect(nextFocusIndex(3, -1, false)).toBe(0);
    expect(nextFocusIndex(3, -1, true)).toBe(2);
  });

  it('has nowhere to go when there is nothing focusable', () => {
    expect(nextFocusIndex(0, -1, false)).toBe(-1);
    expect(nextFocusIndex(0, 0, true)).toBe(-1);
  });

  it('keeps a single control where it is', () => {
    expect(nextFocusIndex(1, 0, false)).toBe(0);
    expect(nextFocusIndex(1, 0, true)).toBe(0);
  });
});

describe('where a dialog puts the caret', () => {
  it('in the first field that takes words, a search field among them', () => {
    expect(FIRST_ANSWER.split(', ')).toEqual(expect.arrayContaining(['input[type="text"]', 'input[type="search"]', 'input:not([type])', 'textarea']));
  });
});
