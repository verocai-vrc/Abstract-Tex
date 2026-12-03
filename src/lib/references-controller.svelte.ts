// The document's reference style and its generated file (S21.6, S21.7): the style read from `abstract-tex.toml`
// when a document opens, the question asked the first time *Cite* opens without one, the settings edits that give
// a document one of the app's styles, and `abstract-references.tex` made again whenever the index changes.

import { app } from './state.svelte';
import { bibliography } from './bibliography.svelte';
import { ipc, type BibliographyIndex } from './ipc';
import { jumpToLine, openBehind, openFile, saveOpenFiles, scheduleTreeRefresh, tell, triggerCompile } from './controller.svelte';
import { diagnosticPlace } from './drawer';
import { placeMark, printedFor, wantedPlaces, type PrintedText } from './pdf/marks';
import type { PdfMark } from './pdf/viewer';
import { documentSettings, readSettings } from './settings.svelte';
import { detectOwnStyle, planStyleEdits, type DocumentStyle } from './editor/format/references-style';
import { pageText } from './editor/format/cite-insert';
import type { Family } from './editor/format/heading';
import type { StyleId } from './references/written';
import { citedFrom, commandsTheFileLacks, referencesFile, writtenFrom } from './references/references-file';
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
    .document({ input: { style, items: index.csl, cited: citedFrom(index.uses), all: index.hasNociteStar }, output: 'latex' })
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

/**
 * The answer. For one of the app's styles the file is made and the settings changed first, and the style is kept in
 * `abstract-tex.toml` only when both worked: a document left in a style with no line reading its file would have
 * every citation Cite writes undefined. A document that uses a citation command the file lacks keeps its own.
 */
export async function chooseStyle(style: DocumentStyle, family: Family): Promise<void> {
  styleAsk.open = false;
  const next = afterChoice;
  afterChoice = null;
  if (!isAppStyle(style)) {
    await keepStyle(style);
    return next?.();
  }
  const lacking = commandsTheFileLacks(bibliography.index?.uses ?? []);
  if (lacking.length > 0) {
    if (references.style === null) await keepStyle('own');
    tell(words.references.styleCannot(lacking.join(', ')));
    return next?.();
  }
  // The file first: the line that reads it must never reach a build before it is there.
  const made = await makeReferencesFile(bibliography.index, style, false);
  if (!made || !(await giveStyle(family))) {
    tell(words.references.notChanged);
  } else {
    await keepStyle(style);
    tell(words.references.styleSet(words.references.styles[style].name));
  }
  next?.();
}

/** Keep `style` in `abstract-tex.toml` and in the open document; said, and the open document still takes it, when the
 * file cannot be written. */
async function keepStyle(style: DocumentStyle): Promise<void> {
  try {
    await ipc.setReferencesStyle(style);
  } catch (error) {
    tell(String(error));
  }
  references.style = style;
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

/** A mark in the PDF, and where in the text it was written. */
export interface PlacedMark extends PdfMark {
  file: string;
  line: number;
}

/** No more marks are looked for than this: past it the PDF has bigger problems than where each one is. */
const MOST_MARKS = 200;

/**
 * Purple in the PDF (S21.11): where the PDF on show printed a citation with no reference, or a cross-reference to a
 * label nothing gives. From the index and the last build's warnings, the places they were written; from SyncTeX, the
 * printed lines those land on; from the page's text, where on them. A place not found has no mark. `printedText` is
 * the viewer's. Never throws: without SyncTeX there are no marks, and the PDF is as it was.
 */
export async function pdfMarks(printedText: (page: number) => Promise<PrintedText[]>): Promise<PlacedMark[]> {
  const rootFile = app.project?.rootFile ?? null;
  const wanted = wantedPlaces(bibliography.index, app.compile.diagnostics, (diagnostic) =>
    diagnosticPlace(diagnostic, rootFile, app.projectFiles),
  ).slice(0, MOST_MARKS);
  if (wanted.length === 0) return [];
  let landed: { page: number; y: number }[][];
  try {
    landed = await ipc.synctexPlaces(
      wanted.map(({ file, line }) => ({ file, line })),
      app.pdfDraftOf !== null,
    );
  } catch {
    return [];
  }
  const pages = new Map<number, Promise<PrintedText[]>>();
  const textOf = (page: number): Promise<PrintedText[]> => {
    if (!pages.has(page)) pages.set(page, printedText(page));
    return pages.get(page)!;
  };
  const said = words.references.marks;
  const marks: PlacedMark[] = [];
  for (const [index, place] of wanted.entries()) {
    const lines = landed[index] ?? [];
    // A source line set across a page break has printed lines on two pages; each page is searched on its own.
    for (const page of [...new Set(lines.map((each) => each.page))]) {
      const baselines = lines.filter((each) => each.page === page).map((each) => each.y);
      const rect = placeMark(baselines, await textOf(page), printedFor(place.kind, place.name, references.style), place.nth);
      if (!rect) continue;
      const sentence = place.kind === 'citation' ? said.noReference(place.name) : said.noLabel(place.name);
      marks.push({ page, rect, sentence, action: said.goToText, file: place.file, line: place.line });
      break;
    }
  }
  return marks;
}

/** *Go to the text* on a mark in the PDF: where it was written. */
export async function goToMark(mark: PlacedMark): Promise<void> {
  if (app.activePath !== mark.file) await openFile(mark.file);
  jumpToLine(mark.line);
}
