// What the document's settings say (S18.6): its class, and from Task 10 of the toolbar its packages. Rust
// reads them from the disk (`crates/abstract-tex-includes/src/settings.rs`); this holds the last answer and
// knows when to ask again. Nothing waits for it: with no answer, a document is taken for an article.

import { ipc, type Settings } from './ipc';

class DocumentSettings {
  current = $state.raw<Settings | null>(null);
}

export const documentSettings = new DocumentSettings();

const AFTER_A_CHANGE_MS = 300;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Counts the questions, and the documents left: an older answer is not kept. */
let question = 0;

/** Nothing is known of the document now open. */
export function forgetSettings(): void {
  clearTimeout(timer);
  question++;
  documentSettings.current = null;
}

/** Asks now, and keeps what is known until the answer is there. */
export async function readSettings(): Promise<void> {
  clearTimeout(timer);
  const mine = ++question;
  const answer = await ipc.documentSettings().catch(() => null);
  if (mine === question) documentSettings.current = answer;
}

/** A file was saved, or changed on disk: asks again in a moment if it is one the settings are in. */
export function settingsMayHaveChanged(path: string): void {
  if (documentSettings.current && !documentSettings.current.files.includes(path)) return;
  clearTimeout(timer);
  timer = setTimeout(() => void readSettings(), AFTER_A_CHANGE_MS);
}
