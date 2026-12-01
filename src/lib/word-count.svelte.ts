// When the word count is asked for, and the answers the status bar and the window read (S20.6). The
// counting is Rust's (`word_count.rs`), on the files on disk: it runs after a save, never on a key.

import { ipc, type DocumentCount, type TextCount } from './ipc';
import { app } from './state.svelte';
import { createThrottle } from './word-count';

/** How long a selection must stay the same before it is counted. */
const SELECTION_SETTLES_MS = 150;
/** The document is counted at most this often. */
const DOCUMENT_AT_MOST_EVERY_MS = 1000;

class WordCountState {
  /** `$state.raw`: an answer is replaced whole, never changed in place, so it needs no deep proxy. */
  document = $state.raw<DocumentCount | null>(null);
  selection = $state.raw<TextCount | null>(null);
  windowOpen = $state(false);
}

export const wordCount = new WordCountState();

/** Bumped when the document changes: an answer to an older question is about another document. */
let generation = 0;
/** The number of the newest question: a slow drive can answer an older one last, and it must not win. */
let documentAsked = 0;

async function countDocument(): Promise<void> {
  const asked = generation;
  const question = ++documentAsked;
  const openFile = app.project?.rootFile ? null : app.activePath;
  try {
    const answer = await ipc.documentWordCount(openFile);
    if (asked === generation && question === documentAsked) wordCount.document = answer;
  } catch {
    // No document open, or the files could not be read: the count is left as it was.
  }
}

/** Count the document soon: at once, or a second after the last count. */
export const scheduleDocumentCount = createThrottle(() => void countDocument(), DOCUMENT_AT_MOST_EVERY_MS);

/** Another document opened, or none is: what was counted is no longer about it. */
export function forgetDocumentCount(): void {
  generation++;
  wordCount.document = null;
  wordCount.selection = null;
}

let selectionTimer: ReturnType<typeof setTimeout> | null = null;
let selectionAsked = 0;

/** The writing area's selection is now `text` (`''` for none). */
export function selectionChanged(text: string): void {
  if (selectionTimer !== null) clearTimeout(selectionTimer);
  selectionTimer = null;
  const asked = ++selectionAsked;
  if (text === '') {
    wordCount.selection = null;
    return;
  }
  selectionTimer = setTimeout(() => {
    selectionTimer = null;
    void ipc.countWords(text).then(
      (counted) => {
        if (asked === selectionAsked) wordCount.selection = counted;
      },
      () => {},
    );
  }, SELECTION_SETTLES_MS);
}

export function showWordCount(): void {
  wordCount.windowOpen = true;
}

export function closeWordCount(): void {
  wordCount.windowOpen = false;
}
