// The word count's sentences and its timing, with nothing reactive in them (S20.6): what the status bar
// says, how a number is written, and a throttle that counts a document at most once a second.

import { words } from './words';

/** English at launch: digits grouped by threes, "2,345". */
const numbers = new Intl.NumberFormat('en');

export function formatCount(n: number): string {
  return numbers.format(n);
}

/** "2,345 words", "1 word", "120 of 2,345 words" with a selection, "… in this file" with no main file. */
export function statusLabel(total: number, selected: number | null, wholeDocument: boolean): string {
  const shown = selected ?? total;
  return words.wordCount.status({
    total: formatCount(total),
    selected: selected === null ? null : formatCount(selected),
    one: shown === 1 && selected === null,
    wholeDocument,
  });
}

/**
 * A function that calls `run` at once, and then no more than once every `ms`: a call within `ms` of the
 * last run makes one more run `ms` after it, however many calls there were.
 */
export function createThrottle(run: () => void, ms: number): () => void {
  let lastRun = -Infinity;
  let waiting: ReturnType<typeof setTimeout> | null = null;
  return () => {
    if (waiting !== null) return;
    // Never longer than `ms`: a clock set back (a computer's, or a test's) must not hold the count off.
    const wait = Math.min(ms, lastRun + ms - Date.now());
    if (wait <= 0) {
      lastRun = Date.now();
      run();
      return;
    }
    waiting = setTimeout(() => {
      waiting = null;
      lastRun = Date.now();
      run();
    }, wait);
  };
}
