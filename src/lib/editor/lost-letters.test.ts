import { describe, expect, it } from 'vitest';
import { lineAtOffset, lostLetterRanges } from './lost-letters';

describe('lost letters', () => {
  it('finds every place a letter is written', () => {
    expect(lostLetterRanges('a “b” c “', '“')).toEqual([
      { from: 2, to: 3 },
      { from: 8, to: 9 },
    ]);
  });
  it('leaves comments alone, but not an escaped percent', () => {
    expect(lostLetterRanges('x “ % “ y\n“', '“')).toEqual([
      { from: 2, to: 3 },
      { from: 10, to: 11 },
    ]);
    expect(lostLetterRanges('50\\% “x”', '“')).toEqual([{ from: 5, to: 6 }]);
    expect(lostLetterRanges('a\\\\% “', '“')).toEqual([]); // \\ is a line break, then a comment
  });
  it('measures a letter outside the basic plane in two units', () => {
    expect(lostLetterRanges('a 😀 b', '😀')).toEqual([{ from: 2, to: 4 }]);
  });
  it('finds nothing when the letter is not there', () => {
    expect(lostLetterRanges('plain', '“')).toEqual([]);
    expect(lostLetterRanges('plain', '')).toEqual([]);
  });
  it('says which line an offset is on', () => {
    expect(lineAtOffset('a\nb\nc', 4)).toBe(3);
    expect(lineAtOffset('a\nb\nc', 0)).toBe(1);
  });
});
