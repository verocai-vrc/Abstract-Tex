import { afterEach, describe, expect, it, vi } from 'vitest';
import { createThrottle, formatCount, statusLabel } from './word-count';

afterEach(() => {
  vi.useRealTimers();
});

describe('word count', () => {
  it('says the count as Word does', () => {
    expect(statusLabel(2345, null, true)).toBe('2,345 words');
    expect(statusLabel(1, null, true)).toBe('1 word');
    expect(statusLabel(0, null, true)).toBe('0 words');
    expect(statusLabel(2345, 120, true)).toBe('120 of 2,345 words');
    expect(statusLabel(2345, 0, true)).toBe('0 of 2,345 words'); // a selection of maths
    expect(statusLabel(2345, 1, true)).toBe('1 of 2,345 words');
    expect(statusLabel(2345, null, false)).toBe('2,345 words in this file');
  });

  it('groups the digits for reading', () => {
    expect(formatCount(1234567)).toBe('1,234,567');
    expect(formatCount(12)).toBe('12');
  });

  it('runs at once, then at most once a second', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const schedule = createThrottle(run, 1000);
    schedule();
    expect(run).toHaveBeenCalledTimes(1);
    schedule();
    schedule();
    schedule();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(2);
    // Long after the last run, a call runs at once again.
    schedule();
    expect(run).toHaveBeenCalledTimes(3);
  });
});
