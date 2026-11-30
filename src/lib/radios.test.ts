import { describe, expect, it } from 'vitest';
import { isTabStop, nextRadio } from './radios';

describe('the Tab stop of a group of radios', () => {
  it('is the chosen one', () => {
    expect([10, 11, 12].map((size) => isTabStop(size, 12, [10, 11, 12]))).toEqual([false, false, true]);
  });

  it('is the first while none is chosen, or what is chosen is not among them', () => {
    expect(['a', 'b'].map((each) => isTabStop(each, null, ['a', 'b']))).toEqual([true, false]);
    expect(['a', 'b'].map((each) => isTabStop(each, undefined, ['a', 'b']))).toEqual([true, false]);
    expect(['a', 'b'].map((each) => isTabStop(each, 'c', ['a', 'b']))).toEqual([true, false]);
  });
});

describe('the arrows in a group of radios', () => {
  it('go forward with Down and Right, wrapping', () => {
    expect(nextRadio(3, 0, 'ArrowDown')).toBe(1);
    expect(nextRadio(3, 2, 'ArrowRight')).toBe(0);
  });

  it('go back with Up and Left, wrapping', () => {
    expect(nextRadio(3, 1, 'ArrowUp')).toBe(0);
    expect(nextRadio(3, 0, 'ArrowLeft')).toBe(2);
  });

  it('leave every other key alone', () => {
    expect(nextRadio(3, 0, ' ')).toBeNull();
    expect(nextRadio(3, 0, 'Tab')).toBeNull();
    expect(nextRadio(0, 0, 'ArrowDown')).toBeNull();
  });
});
