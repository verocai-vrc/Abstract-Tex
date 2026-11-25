// What the document's settings say (S18.6): its class, its packages, and where a line goes. Rust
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
/** Counts the changes to the files the settings are in, and which of them the last answer knows of. */
let changes = 0;
let knows = -1;

/** Whether what is held is what the disk says, as far as is known. A `null` can be known: no main file. */
export function settingsAreKnown(): boolean {
  return knows === changes;
}

/** Nothing is known of the document now open. */
export function forgetSettings(): void {
  clearTimeout(timer);
  question++;
  changes++;
  documentSettings.current = null;
}

/** Asks now, and keeps what is known until the answer is there. `undefined` if none came. */
export async function readSettings(): Promise<Settings | null | undefined> {
  clearTimeout(timer);
  const mine = ++question;
  const asOf = changes;
  const answer = await ipc.documentSettings().catch(() => undefined);
  if (mine === question) {
    documentSettings.current = answer ?? null;
    knows = answer === undefined ? -1 : asOf;
  }
  return answer;
}

/** A file was saved, or changed on disk: asks again in a moment if it is one the settings are in. */
export function settingsMayHaveChanged(path: string): void {
  const isStyle = /\.(sty|cls)$/.test(path);
  if (documentSettings.current && !isStyle && !documentSettings.current.files.includes(path)) return;
  changes++;
  clearTimeout(timer);
  timer = setTimeout(() => void readSettings(), AFTER_A_CHANGE_MS);
}
