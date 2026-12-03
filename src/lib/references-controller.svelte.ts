// The document's reference style and its generated file (S21.6, S21.7): the style read from `abstract-tex.toml`
// when a document opens, the question asked the first time *Cite* opens without one, the settings edits that give
// a document one of the app's styles, and `abstract-references.tex` made again whenever the index changes.

import { app } from './state.svelte';
import { bibliography } from './bibliography.svelte';
import { ipc, type BibliographyIndex } from './ipc';
import { openBehind, saveOpenFiles, scheduleTreeRefresh, tell, triggerCompile } from './controller.svelte';
import { documentSettings, readSettings } from './settings.svelte';
import { detectOwnStyle, planStyleEdits, type DocumentStyle } from './editor/format/references-style';
import { pageText } from './editor/format/cite-insert';
import type { Family } from './editor/format/heading';
import type { StyleId } from './references/written';
import { referencesFile, writtenFrom } from './references/references-file';
import { formatter } from './references/references';
import { words } from './words';

class ReferencesState {
  /** `undefined` until it is read for the open document; `null` when the author has not been asked. */
  style = $state<DocumentStyle | null | undefined>(undefined);
}
export const references = new ReferencesState();

/** The style question: open or not, and whether *Keep the document's own* is offered. */
class StyleAsk {
  open = $state(false);
  offerOwn = $state(false);
}
export const styleAsk = new StyleAsk();

/** What the question was asked on the way to, done once it is answered. */
let afterChoice: (() => void) | null = null;

const isAppStyle = (style: DocumentStyle | null | undefined): style is StyleId =>
  style === 'abnt' || style === 'apa' || style === 'ieee';

// --- The style of the open document ------------------------------------------------------------------

/** A document opened: its style, read from `abstract-tex.toml`, and its file made if the index is already there. */
export async function readReferencesStyle(): Promise<void> {
  const folder = app.project?.rootDir;
  references.style = undefined;
  if (folder === undefined) return;
  let style: DocumentStyle | null;
  try {
    style = await ipc.referencesStyle();
  } catch {
    style = null; // an unreadable `abstract-tex.toml` is one that chose nothing
  }
  if (app.project?.rootDir !== folder) return;
  references.style = style;
  referencesIndexChanged();
}

// --- The generated file --------------------------------------------------------------------------------

/**
 * Make the generated file from `index` in `style` and write it when its text changed; a build follows a write
 * when `build`. True when the file on disk is the one this index makes, false when it could not be made (or a
 * newer index or style came first, and will make its own).
 */
export async function makeReferencesFile(index: BibliographyIndex | null, style: StyleId, build = true): Promise<boolean> {
  if (index === null) return false;
  const written = writtenFrom(index.uses);
  const formatted = await formatter
    .document({ input: { style, items: index.csl, cited: written, all: index.hasNociteStar }, output: 'latex' })
    .catch(() => null);
  if (formatted === null || bibliography.index !== index) return false;
  const bibNames = index.files.filter((file) => file.exists).map((file) => file.path);
  const wrote = await ipc.writeReferencesFile(referencesFile({ style, bibNames, formatted, written })).catch(() => null);
  if (wrote === null) return false;
  if (wrote) scheduleTreeRefresh(); // the first time, a file the tree does not show yet
  if (wrote && build) void triggerCompile();
  return true;
}

/** The index changed (a save, or a `.bib` changed on disk): in one of the app's styles, the file is made again. */
export function referencesIndexChanged(): void {
  const style = references.style;
  if (isAppStyle(style)) void makeReferencesFile(bibliography.index, style);
}

// --- The question ----------------------------------------------------------------------------------------

/**
 * Do `next` (open *Cite*), first asking for a style when the document has none. A document set up with
 * `biblatex` is never asked: its references are its settings' to look after.
 */
export function withStyle(next: () => void, rootTexts: readonly string[]): void {
  if (references.style !== null) return next();
  const own = detectOwnStyle(documentSettings.current, rootTexts);
  if (own === 'biblatex') return next();
  styleAsk.offerOwn = own === 'own';
  afterChoice = next;
  styleAsk.open = true;
}

export function cancelStyle(): void {
  styleAsk.open = false;
  afterChoice = null;
}

/** The answer: kept in `abstract-tex.toml`; for one of the app's styles, the file made and the settings changed. */
export async function chooseStyle(style: DocumentStyle, family: Family): Promise<void> {
  styleAsk.open = false;
  const next = afterChoice;
  afterChoice = null;
  try {
    await ipc.setReferencesStyle(style);
  } catch (error) {
    return tell(String(error));
  }
  if (isAppStyle(style)) {
    // The file first: the line that reads it must never reach a build before it is there.
    const made = await makeReferencesFile(bibliography.index, style, false);
    references.style = style;
    if (!made || !(await giveStyle(family))) tell(words.references.notChanged);
    else tell(words.references.styleSet(words.references.styles[style].name));
  } else {
    references.style = style;
  }
  next?.();
}

/** The settings edits, in the open texts, as S18's added lines are: outside the undo history. False when a
 * file changed under them or no line had a safe place. */
async function giveStyle(family: Family): Promise<boolean> {
  const folder = app.project?.rootDir;
  await saveOpenFiles();
  const settings = await readSettings();
  const root = app.project?.rootFile;
  if (!settings || !root || app.project?.rootDir !== folder) return false;
  const docs = new Map<string, NonNullable<Awaited<ReturnType<typeof openBehind>>>>();
  for (const file of new Set([root, ...settings.files])) {
    const doc = await openBehind(file);
    if (doc) docs.set(file, doc);
  }
  const texts = Object.fromEntries([...docs].map(([file, doc]) => [file, doc.text()]));
  const edits = planStyleEdits(settings, texts, root, family);
  if (edits === null) return false;
  for (const edit of edits) {
    if (!docs.get(edit.file)?.applyLine(edit, false)) return false;
  }
  // A document with no `.bib` gets an empty `references.bib` beside its main file, which `\bibliography{references}`
  // names.
  if (!(bibliography.index?.files ?? []).some((file) => file.exists)) {
    const beside = root.includes('/') ? `${root.slice(0, root.lastIndexOf('/') + 1)}references.bib` : 'references.bib';
    await ipc.createFile(beside).catch(() => undefined); // already there: nothing to make
  }
  return true;
}

// --- Cite's examples (S21.8) --------------------------------------------------------------------------

/** The marked reference in each of *Cite*'s forms, as the document's style prints it, with the page if one is
 * typed: `null` for each where the document has no app style or the reference cannot be formatted. */
export async function citeExamples(key: string, page: string): Promise<{ parens: string | null; name: string | null }> {
  const style = references.style;
  const items = bibliography.index?.csl ?? [];
  if (!isAppStyle(style)) return { parens: null, name: null };
  const suffix = pageText(page) || null;
  const one = (form: 'parens' | 'name') =>
    formatter.one({ style, items, written: { form, keys: [key], prefix: null, suffix }, output: 'text' }).catch(() => null);
  const [parens, name] = await Promise.all([one('parens'), one('name')]);
  return { parens, name };
}
