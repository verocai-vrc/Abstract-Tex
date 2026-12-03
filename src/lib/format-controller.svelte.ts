// The toolbar's presses (S18.4): what a button, a key and the palette all call.
//
// The edits themselves are pure functions in `editor/format/`; this is where they meet the live view,
// the undo history and the notice. It imports `controller`, never the reverse.

import { tick } from 'svelte';
import type { EditorView } from '@codemirror/view';
import { registerCommand } from './commands';
import { jumpToLine, openBehind, openDocument, openFile, saveOpenFiles, showPane, startComment, tell, triggerCompile } from './controller.svelte';
import type { LineEdit, OpenDocument } from './document';
import { activeEditor } from './editor/active-view.svelte';
import { headingChoices, headingFamily, newSlide, setHeading, toggleNumber, type Family, type Heading } from './editor/format/heading';
import { clearFormatting, toggleInline, type Declined } from './editor/format/inline';
import { toggleList, toggleQuotation } from './editor/format/list';
import { NO_FACTS, type Align, type Inline, type Reason, type Size } from './editor/format/reader';
import { insertContents, insertFootnote, insertFormula, insertLink, insertPageBreak, setAlign, setSize } from './editor/format/insert';
import { insertSign, type Sign } from './editor/format/signs';
import { bibliographyRefusal, insertCite, whereTheyGo, type CiteHow } from './editor/format/cite-insert';
import { insertReference, labelFor, labelled, labelsIn, referenceTo, scanTargets, type Target } from './editor/format/targets';
import { picturesAmong } from './editor/picture-paste';
import { addColumn, addRow, deleteColumn, deleteRow, insertTable, pasteCells, tableLabel } from './editor/format/table';
import { floats, insertFigure, PICTURE_SIZE_CHOICES, pictureLabel, replacePicture, setPictureSize, type PictureSize } from './editor/format/picture';
import { live } from './live.svelte';
import { bibliography } from './bibliography.svelte';
import { references, withStyle } from './references-controller.svelte';
import { ipc } from './ipc';
import { trackPaste } from './editor/paste';
import type { NameRange } from './editor/references-marks';
import { pressIn, pressOn, writtenBy, type Press } from './editor/format/run';
import type { EditorState } from '@codemirror/state';
import { openSearchPanel } from '@codemirror/search';
import { whyGrey, type Where } from './format-bar';
import type { Page, PictureFailure, PlacedPicture, Settings } from './ipc';
import { look, setToolbar } from './look.svelte';
import { isCitingSource } from './paths';
import { documentSettings, readSettings, settingsAreKnown } from './settings.svelte';
import { app } from './state.svelte';
import type { PageChange } from './page';
import { words } from './words';

/** Everything the bar, the keys and the palette can do. Each loop of Sprint 18 adds its own. */
export type FormatId =
  | 'undo'
  | 'redo'
  | Inline
  | 'clear'
  | 'headingNumber'
  | `heading:${Heading | 'none'}`
  | 'bullets'
  | 'numbers'
  | 'quotation'
  | 'link'
  | 'footnote'
  | 'pageBreak'
  | 'contents'
  | `size:${SizeChoice}`
  | `align:${AlignChoice}`
  | `formula:${FormulaKind}`
  | 'signs'
  | 'cite'
  | 'reference'
  | 'comment'
  | 'find'
  | 'page'
  | 'picture:file'
  | `picture:${PictureSize}`
  | 'picture:replace'
  | 'table:size'
  | TableChange;

/** What a button changes in the table the cursor is in. */
export type TableChange = 'table:rowAbove' | 'table:rowBelow' | 'table:columnLeft' | 'table:columnRight' | 'table:deleteRow' | 'table:deleteColumn';
export const TABLE_CHANGES: readonly TableChange[] = ['table:rowAbove', 'table:rowBelow', 'table:columnLeft', 'table:columnRight', 'table:deleteRow', 'table:deleteColumn'];

export type FormulaKind = 'line' | 'own' | 'numbered';
export const FORMULA_KINDS: readonly FormulaKind[] = ['line', 'own', 'numbered'];

export type SizeChoice = Size | 'normal';
export type AlignChoice = Align | 'rest';
export const SIZE_CHOICES: readonly SizeChoice[] = ['small', 'normal', 'large', 'Large', 'LARGE'];
export const ALIGN_CHOICES: readonly AlignChoice[] = ['left', 'centre', 'right', 'rest'];

/** What the bar has, in groups: `style` is the menu of headings, and `formula` the menu of formulas. What does
 * not fit goes into More, from the right. */
export type Slot = FormatId | 'style' | 'formula' | 'picture' | 'table';
export const BAR_GROUPS: readonly (readonly Slot[])[] = [
  ['undo', 'redo'],
  ['style'],
  ['bold', 'italic', 'underline'],
  ['bullets', 'numbers'],
  ['picture', 'table', 'formula', 'cite', 'footnote', 'link', 'reference'],
  ['comment', 'find', 'page'],
];

/** What More always has, in groups, around its menus of sizes and alignments. */
export const MORE_ITEMS: readonly (readonly FormatId[])[] = [
  ['superscript', 'subscript', 'strike', 'smallCaps', 'typewriter'],
  ['quotation'],
  ['signs'],
  ['pageBreak', 'contents'],
  ['clear'],
];

/** Those with one name; a heading's is the document's, and a size's or an alignment's is in its own list. */
export type NamedFormat = Exclude<FormatId, `heading:${string}` | `size:${string}` | `align:${string}`>;

const inline =
  (kind: Inline): Press =>
  (text, from, to, want) =>
    toggleInline(text, from, to, kind, want);

const heading =
  (to: Exclude<Heading, 'slide'> | null): Press =>
  (text, from, end) =>
    setHeading(text, from, end, to);

const sized =
  (size: SizeChoice): Press =>
  (text, from, to) =>
    setSize(text, from, to, size === 'normal' ? null : size);

const aligned =
  (align: AlignChoice): Press =>
  (text, from, to) =>
    setAlign(text, from, to, align === 'rest' ? null : align);

const PRESSES: Record<Exclude<FormatId, 'undo' | 'redo' | 'link' | 'signs' | 'cite' | 'reference' | 'comment' | 'find' | 'page' | 'picture:file' | 'picture:replace' | 'table:size'>, Press> = {
  ...(Object.fromEntries(PICTURE_SIZE_CHOICES.map((size) => [`picture:${size}`, (text: string, from: number, to: number) => setPictureSize(text, from, to, size)])) as Record<`picture:${PictureSize}`, Press>),
  'table:rowAbove': (text, from, to) => addRow(text, from, to, 'above'),
  'table:rowBelow': (text, from, to) => addRow(text, from, to, 'below'),
  'table:columnLeft': (text, from, to) => addColumn(text, from, to, 'left'),
  'table:columnRight': (text, from, to) => addColumn(text, from, to, 'right'),
  'table:deleteRow': deleteRow,
  'table:deleteColumn': deleteColumn,
  'formula:line': (text, from, to) => insertFormula(text, from, to, 'line'),
  'formula:own': (text, from, to) => insertFormula(text, from, to, 'own'),
  'formula:numbered': (text, from, to) => insertFormula(text, from, to, 'numbered'),
  strike: inline('strike'),
  footnote: insertFootnote,
  pageBreak: insertPageBreak,
  contents: (text, from, to) => insertContents(text, from, to, family()),
  ...(Object.fromEntries(SIZE_CHOICES.map((size) => [`size:${size}`, sized(size)])) as Record<`size:${SizeChoice}`, Press>),
  ...(Object.fromEntries(ALIGN_CHOICES.map((align) => [`align:${align}`, aligned(align)])) as Record<`align:${AlignChoice}`, Press>),
  bold: inline('bold'),
  italic: inline('italic'),
  underline: inline('underline'),
  superscript: inline('superscript'),
  subscript: inline('subscript'),
  smallCaps: inline('smallCaps'),
  typewriter: inline('typewriter'),
  clear: clearFormatting,
  'heading:none': heading(null),
  'heading:part': heading('part'),
  'heading:chapter': heading('chapter'),
  'heading:section': heading('section'),
  'heading:subsection': heading('subsection'),
  'heading:subsubsection': heading('subsubsection'),
  'heading:paragraph': heading('paragraph'),
  'heading:subparagraph': heading('subparagraph'),
  'heading:slide': newSlide,
  headingNumber: toggleNumber,
  bullets: (text, from, to, want) => toggleList(text, from, to, 'itemize', want),
  numbers: (text, from, to, want) => toggleList(text, from, to, 'enumerate', want),
  quotation: toggleQuotation,
};

/** A package that a press needs, for a command it may write. */
export interface Need {
  package: string;
  /** What loads it. */
  line: string;
  command: string;
}

const ULEM: Need = { package: 'ulem', line: '\\usepackage[normalem]{ulem}', command: '\\uline' };

const HYPERREF: Need = { package: 'hyperref', line: '\\usepackage{hyperref}', command: '\\href' };

const NEEDS: Partial<Record<FormatId, readonly Need[]>> = { underline: [ULEM], strike: [{ ...ULEM, command: '\\sout' }] };

/** The keys, as the palette and a tooltip show them. */
export const FORMAT_KEYS: Partial<Record<FormatId, string>> = {
  undo: 'Ctrl Z',
  redo: 'Ctrl Y',
  bold: 'Ctrl B',
  italic: 'Ctrl I',
  underline: 'Ctrl U',
  find: 'Ctrl F',
};

const REASONS: ReadonlySet<string> = new Set(Object.values(words.format.reasons));

/**
 * Presses on the live view, and says why when it does nothing. In a file where LaTeX is not written it
 * does nothing without a word: the key is taken all the same, so that the webview's own bold never runs.
 */
export function format(id: FormatId): void {
  const { view, path } = activeEditor;
  if (!view || !app.activeDoc || !path) return;
  if (id === 'undo' || id === 'redo') {
    app.activeDoc.undo[id]();
    view.focus();
    return;
  }
  if (id === 'find') return void openSearchPanel(view); // in any file, as Ctrl F
  if (!isCitingSource(path)) return;
  // Not by the facts, which may be 100 ms old: the press looks at the text itself.
  const reason = whyGrey(id, { ...where(), facts: NO_FACTS }) ?? whyNotHere(id, view.state);
  if (reason) app.notice = words.format.reasons[reason];
  else if (id === 'link') return askForLink(view.state);
  else if (id === 'signs') return void (signsAsk.open = true);
  else if (id === 'cite') return askForCite();
  else if (id === 'reference') return void askForReference();
  else if (id === 'comment') return startComment();
  else if (id === 'page') return void askForPage();
  else if (id === 'picture:file') return void pictureFromFile();
  else if (id === 'picture:replace') return void pictureReplaced();
  else if (id === 'table:size') return void (tableAsk.open = true);
  else pressNeeding(NEEDS[id] ?? [], PRESSES[id]);
  view.focus();
}

/** The Link window: open, and the words it starts with. */
class LinkAsk {
  open = $state(false);
  words = $state('');
}

export const linkAsk = new LinkAsk();

/** What a window would write declined where the cursor is: said before the window opens, not after. */
const TRIED: Partial<Record<FormatId, Press>> = {
  link: (text, from, to) => insertLink(text, from, to, 'x', 'x'),
  cite: (text, from, to) => insertCite(text, from, to, 'x'),
  reference: (text, from, to) => insertReference(text, from, to, 'x'),
  'picture:replace': (text, from, to) => replacePicture(text, from, to, 'x'),
  'table:size': (text, from, to) => insertTable(text, from, to, 2, 2, family(), 'x'),
};

function whyNotHere(id: FormatId, state: EditorState): Reason | null {
  const tried = TRIED[id];
  const edit = tried ? pressOn(state, tried) : null;
  return edit && 'declined' in edit ? (edit as Declined).declined : null;
}

function askForLink(state: EditorState): void {
  const { from, to } = state.selection.main;
  linkAsk.words = state.sliceDoc(from, to);
  linkAsk.open = true;
}

/** What the Link window was given. With no address it is as if it were cancelled. */
export function makeLink(address: string, shown: string): void {
  linkAsk.open = false;
  if (address.trim() !== '') pressNeeding([HYPERREF], (text, from, to) => insertLink(text, from, to, address, shown));
  activeEditor.view?.focus();
}

/** The Symbols window: open or not. It stays open after a sign, so that several can be taken. */
class SignsAsk {
  open = $state(false);
}

export const signsAsk = new SignsAsk();

const AMSSYMB = { package: 'amssymb', line: '\\usepackage{amssymb}' } as const;

/** A sign from the Symbols window, where the cursor is; the text keeps the cursor, not the focus. */
export function putSign(sign: Sign): void {
  const needs: Need[] = sign.needs ? [{ ...AMSSYMB, command: sign.command.replace(/\{.*$/, '') }] : [];
  pressNeeding(needs, (text, from, to) => insertSign(text, from, to, sign));
}

export function closeSigns(): void {
  signsAsk.open = false;
  activeEditor.view?.focus();
}

/** The Cite window: open or not. */
class CiteAsk {
  open = $state(false);
  /** In parentheses or with the name in the sentence (S21.8): kept from one citation to the next. */
  form = $state<'parens' | 'name'>('parens');
  /** The page, as typed; emptied each time the window opens. */
  page = $state('');
  /** The key the choice takes the place of, when the window was opened on one with no reference (S21.10). */
  replacing = $state<Replacing | null>(null);
}

/** A name underlined in the writing area, and the file it is in: what *Cite* or *Cross-reference* was opened on. */
export interface Replacing extends NameRange {
  path: string;
}

/** `name` in the place of the one `replacing` was opened on, as one step of the history. Not done, and said, when that
 * file is no longer in front or its name has changed since. `also` runs in the same step. */
function putInPlaceOf(replacing: Replacing, name: string, also?: () => void): void {
  const { view } = activeEditor;
  const doc = app.activeDoc;
  if (!view || !doc) return;
  if (app.activePath !== replacing.path || view.state.sliceDoc(replacing.from, replacing.to) !== replacing.name) {
    app.notice = words.references.marks.moved;
    return;
  }
  doc.undo.stopCapturing();
  view.dispatch({
    changes: { from: replacing.from, to: replacing.to, insert: name },
    selection: { anchor: replacing.from + name.length },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  also?.();
}

/** *Choose another reference…* under a key with no reference (S21.10): *Cite*, whose choice takes the key's place. */
export function chooseReferenceFor(range: NameRange): void {
  const path = app.activePath;
  if (!path) return;
  citeAsk.page = '';
  citeAsk.replacing = { ...range, path };
  citeAsk.open = true;
}

export const citeAsk = new CiteAsk();

/** Whether the document names a `.bib` that is there, to which a new reference can go. */
const hasBibliography = (): boolean => (bibliography.index?.files ?? []).some((file) => file.exists);

function askForCite(): void {
  // The first time in a document with no style, the style is asked for first (S21.7).
  withStyle(() => {
    const refused = hasBibliography() ? null : bibliographyRefusal(documentSettings.current, rootTexts());
    if (refused) app.notice = words.format.reasons[refused];
    else {
      citeAsk.page = '';
      citeAsk.replacing = null;
      citeAsk.open = true;
    }
  }, rootTexts());
}

/** The root's text as the editor has it, or the text in front when the root is not open. */
function rootTexts(): string[] {
  const root = app.project?.rootFile;
  const doc = (root ? openDocument(root) : undefined) ?? app.activeDoc;
  return doc ? [doc.text()] : [];
}

export function closeCite(): void {
  citeAsk.open = false;
  citeAsk.replacing = null;
  activeEditor.view?.focus();
}

/** Whether *Cite* offers its two forms (S21.8): in one of the app's styles, or where the document loads natbib.
 * Elsewhere `\cite` is all a document has. */
export function citeFormsOffered(): boolean {
  const style = references.style;
  return style === 'abnt' || style === 'apa' || style === 'ieee' || (documentSettings.current?.loaded.includes('natbib') ?? false);
}

/** The command and page *Cite* writes, from what its window says. */
function citeHow(): CiteHow {
  if (!citeFormsOffered()) return { command: 'cite', page: citeAsk.page };
  return { command: citeAsk.form === 'name' ? 'citet' : 'citep', page: citeAsk.page };
}

/** A reference from the list, cited where the cursor is. */
export function citeKey(key: string): void {
  const how = citeHow();
  const replacing = citeAsk.replacing;
  closeCite();
  if (replacing) return putInPlaceOf(replacing, key);
  const { view } = activeEditor;
  const doc = app.activeDoc;
  if (!view || !doc) return;
  const reason = pressIn(view, doc.undo, (text, from, to) => insertCite(text, from, to, key, how));
  if (reason) app.notice = words.format.reasons[reason];
}

/**
 * What was typed in the Cite window and Enter pressed: a DOI, arXiv number or ISBN is looked up as a paste
 * is, and the first reference is the one cited when it is none of those. A document with no bibliography
 * gets `references.bib`, and the lines that print it before `\end{document}`.
 */
export async function citeTyped(typed: string, first: string | null): Promise<void> {
  const kind = typed.trim() === '' ? null : await ipc.identifyPaste(typed.trim());
  if (kind === null) {
    if (first !== null) citeKey(first);
    return;
  }
  const how = citeHow();
  const replacing = citeAsk.replacing;
  closeCite();
  if (replacing) return lookUpInPlaceOf(replacing, typed.trim());
  const { view } = activeEditor;
  if (!view) return;
  const { from, to } = view.state.selection.main;
  const place = trackPaste(view, from, to);
  tell(words.cite.lookingUp);
  try {
    const { key, bibMade } = await ipc.pasteCite(typed.trim(), !hasBibliography());
    const where = place.range();
    const edit = insertCite(view.state.doc.toString(), where.to, where.to, key, how);
    if ('declined' in edit) app.notice = words.format.reasons[edit.declined];
    else view.dispatch({ changes: edit.changes, selection: { anchor: edit.anchor } });
    if (app.notice === words.cite.lookingUp) app.notice = null;
    if (bibMade) await addTheList(bibMade);
  } catch (error) {
    app.notice = String(error);
  } finally {
    place.release();
  }
}

/** A DOI, ISBN or arXiv number typed in *Cite* opened on a key with no reference: looked up as a paste is, and the
 * reference found cited in the key's place. */
async function lookUpInPlaceOf(replacing: Replacing, typed: string): Promise<void> {
  tell(words.cite.lookingUp);
  try {
    const { key, bibMade } = await ipc.pasteCite(typed, !hasBibliography());
    if (app.notice === words.cite.lookingUp) app.notice = null;
    putInPlaceOf(replacing, key);
    if (bibMade) await addTheList(bibMade);
  } catch (error) {
    app.notice = String(error);
  }
}

/** *Find by DOI…* (S21.10): the window asking for the identifier of the reference a key names. */
class FindAsk {
  open = $state(false);
  /** What was looked up, and where its key is written. */
  replacing = $state<Replacing | null>(null);
  /** A sentence under the field: what was typed is not something that can be looked up. */
  problem = $state<string | null>(null);
}

export const findAsk = new FindAsk();

export function findByDoiFor(range: NameRange): void {
  const path = app.activePath;
  if (!path) return;
  findAsk.replacing = { ...range, path };
  findAsk.problem = null;
  findAsk.open = true;
}

export function closeFind(): void {
  findAsk.open = false;
  activeEditor.view?.focus();
}

/**
 * What *Find* was given: looked up only now that the person asked, and added to the references under the key already
 * written, so the citation is right without its text being touched. When the references have that one already under
 * another key, the citation is given that key instead, rather than one paper being in the list twice.
 */
export async function findTyped(typed: string): Promise<void> {
  const replacing = findAsk.replacing;
  if (!replacing) return;
  if (typed.trim() === '' || (await ipc.identifyPaste(typed.trim())) === null) {
    findAsk.problem = words.references.notAnIdentifier;
    return;
  }
  closeFind();
  const { view } = activeEditor;
  if (!view) return;
  // The lookup takes as long as the network does: the key's place is kept through what is typed meanwhile.
  const place = trackPaste(view, replacing.from, replacing.to);
  tell(words.cite.lookingUp);
  try {
    const { existing, bibMade } = await ipc.addReferenceWithKey(typed.trim(), replacing.name);
    if (existing !== null) {
      putInPlaceOf({ ...replacing, ...place.range() }, existing);
      if (app.notice !== words.references.marks.moved) tell(words.references.hadIt(replacing.name, existing));
    } else tell(words.references.added(replacing.name));
    if (bibMade) await addTheList(bibMade);
    // The text did not change, so nothing else asks for the PDF again. In one of the app's styles the references
    // file, made again from the new index, asks for it itself.
    else if (existing === null && !appStyle()) void triggerCompile();
  } catch (error) {
    app.notice = String(error);
  } finally {
    place.release();
  }
}

/** Whether the document is in one of the app's styles (S21.7). */
const appStyle = (): boolean => references.style === 'abnt' || references.style === 'apa' || references.style === 'ieee';

/** The lines that print the new bibliography, before the root's `\end{document}`, and one sentence. */
async function addTheList(bibMade: string): Promise<void> {
  const root = app.project?.rootFile;
  const doc = root ? await openBehind(root) : null;
  const withStyleLine = references.style === null || references.style === undefined || references.style === 'own';
  const edit = root && doc ? whereTheyGo(root, doc.text(), family(), withStyleLine) : null;
  if (!edit || !doc?.applyLine(edit, doc === app.activeDoc)) return tell(words.cite.madeOnly(bibMade));
  const first = edit.text.split('\n')[0]!;
  tell(words.cite.made(bibMade), {
    label: words.format.showLine,
    run: () =>
      void (async () => {
        await openFile(edit.file);
        const line = openDocument(edit.file)?.text().split('\n').indexOf(first) ?? -1;
        if (line >= 0) jumpToLine(line + 1);
      })(),
  });
}

/** The Cross-reference window: what it lists, read from every file of the document when it opens. */
class ReferenceAsk {
  open = $state(false);
  reading = $state(false);
  found = $state<{ file: string; target: Target }[]>([]);
  /** The files that could not be read. */
  unread = $state<string[]>([]);
  /** Every label of the files read, so that a new one is like none of them. */
  taken: ReadonlySet<string> = new Set();
  /** The label the choice takes the place of, when opened on one nothing has (S21.10). */
  replacing = $state<Replacing | null>(null);
}

export const referenceAsk = new ReferenceAsk();

/** Opens the window, then reads the files: each from its tab if it has one, else from the disk. */
async function askForReference(replacing: Replacing | null = null): Promise<void> {
  referenceAsk.replacing = replacing;
  referenceAsk.open = true;
  referenceAsk.reading = true;
  referenceAsk.found = [];
  referenceAsk.unread = [];
  const files = app.project?.documentFiles ?? (app.activePath ? [app.activePath] : []);
  const found: { file: string; target: Target }[] = [];
  const unread: string[] = [];
  const taken = new Set<string>();
  for (const file of files) {
    let text: string;
    try {
      text = openDocument(file)?.text() ?? (await ipc.readFile(file));
    } catch {
      unread.push(file);
      continue;
    }
    for (const target of scanTargets(text)) found.push({ file, target });
    for (const label of labelsIn(text)) taken.add(label);
  }
  referenceAsk.found = found;
  referenceAsk.unread = unread;
  referenceAsk.taken = taken;
  referenceAsk.reading = false;
}

/** *Choose a label…* under a cross-reference to a label nothing has (S21.10). */
export function chooseLabelFor(range: NameRange): void {
  const path = app.activePath;
  if (path) void askForReference({ ...range, path });
}

export function closeReference(): void {
  referenceAsk.open = false;
  referenceAsk.replacing = null;
  activeEditor.view?.focus();
}

const NO_SETTINGS = { language: null, loaded: [] } as unknown as Settings;

/**
 * `Section~\ref{…}` where the cursor is. A target with no label is given one where it stands, in its own
 * file: in the file in front, one step with the reference; elsewhere in no history, as a settings line is.
 * One whose line has changed since the list was read is not touched, and that is said.
 */
export async function referTo({ file, target }: { file: string; target: Target }): Promise<void> {
  const replacing = referenceAsk.replacing;
  closeReference();
  const { view } = activeEditor;
  const doc = app.activeDoc;
  if (!view || !doc) return;
  const label = target.label ?? labelFor(target, referenceAsk.taken);
  if (replacing) return labelInPlaceOf(replacing, file, target, label);
  const written = referenceTo(target, label, documentSettings.current ?? NO_SETTINGS);
  const press: Press = (text, from, to) => insertReference(text, from, to, written);
  const edit = target.labelAt && target.label === null ? labelled({ ...target.labelAt, file }, label) : null;
  const there = edit ? await openBehind(file) : null;
  if (edit && there?.text().split('\n')[edit.line - 1] !== edit.expected) {
    app.notice = words.format.referenceWindow.moved;
    return;
  }
  const reason = pressIn(view, doc.undo, press, () => {
    if (edit && there) there.applyLine(edit, there === doc);
  });
  if (reason) app.notice = words.format.reasons[reason];
}

/** A label chosen in place of one nothing has (S21.10): the target is labelled first, where it has no label yet, as
 * `referTo` does. */
async function labelInPlaceOf(replacing: Replacing, file: string, target: Target, label: string): Promise<void> {
  const doc = app.activeDoc;
  const edit = target.labelAt && target.label === null ? labelled({ ...target.labelAt, file }, label) : null;
  const there = edit ? await openBehind(file) : null;
  if (edit && there?.text().split('\n')[edit.line - 1] !== edit.expected) {
    app.notice = words.format.referenceWindow.moved;
    return;
  }
  putInPlaceOf(replacing, label, () => {
    if (edit && there) there.applyLine(edit, there === doc);
  });
}

/** The Page window (S18.17): what the whole document's page is, read from the disk once every tab is saved. */
class PageAsk {
  open = $state(false);
  page = $state.raw<Page | null>(null);
}

export const pageAsk = new PageAsk();

/** Opens the window at once, and fills it when the page is read: what is typed but not saved counts too. */
async function askForPage(): Promise<void> {
  pageAsk.page = null;
  pageAsk.open = true;
  await saveOpenFiles();
  // A question that fails is told apart from a folder with no main file, which Rust answers with `null`.
  const page = await ipc.documentPage().catch(() => 'failed' as const);
  if (!pageAsk.open) return;
  if (page === 'failed') {
    closePage();
    app.notice = words.format.pageWindow.unread;
    return;
  }
  if (page === null) {
    closePage();
    app.notice = words.format.pageWindow.noRoot;
    return;
  }
  pageAsk.page = page;
}

/** Whether an edit's lines still stand where it expects them. */
function stillThere(text: string, { line, expected }: LineEdit): boolean {
  const lines = text.split('\n');
  return expected.split('\n').every((each, i) => lines[line - 1 + i] === each);
}

/** `a`, `a and b`, `a, b and c`. */
function listed(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * What *Use these* was given (S18.18). Rust plans it from the disk, with every tab saved first, and tries it
 * on a copy. Each file it changes is opened behind and changed in one undo step of its own; if one of them
 * is no longer as the plan read it, none is changed.
 */
export async function usePage(change: PageChange): Promise<void> {
  const said = words.format.pageWindow;
  closePage();
  await saveOpenFiles();
  const plan = await ipc.planPage(change).catch(() => 'failed' as const);
  if (plan === 'failed') return tell(said.failed);
  if (plan === null) return tell(said.noRoot);
  const refused = plan.refused;
  if (refused?.why === 'setIn') {
    const { file, line } = refused.what;
    return tell(said.setInRefused(file, line), {
      label: words.format.showLine,
      run: () => void openFile(file).then(() => jumpToLine(line)),
    });
  }
  if (refused?.why === 'unreadable') return tell(said.unreadable(refused.what));
  if (refused?.why === 'noPlace') return tell(said.noPlace);

  const files: string[] = [];
  for (const edit of plan.edits) if (!files.includes(edit.file)) files.push(edit.file);
  const docs = new Map<string, OpenDocument>();
  for (const file of files) {
    const doc = await openBehind(file);
    if (!doc) return tell(said.unreadable(file));
    docs.set(file, doc);
  }
  // Every line is looked at before the first is changed: all of them, or none.
  const moved = plan.edits.find((edit) => !stillThere(docs.get(edit.file)!.text(), edit));
  if (moved) return tell(said.changed(moved.file));
  for (const file of files) {
    const doc = docs.get(file)!;
    doc.undo.stopCapturing();
    for (const edit of plan.edits.filter((each) => each.file === file)) doc.applyLine(edit);
    doc.undo.stopCapturing();
  }
  if (files.length > 0) tell(said.done(listed(files)));
}

export function closePage(): void {
  pageAsk.open = false;
  activeEditor.view?.focus();
}

export function cancelLink(): void {
  linkAsk.open = false;
  activeEditor.view?.focus();
}

/**
 * A press on the live view that may need lines among the document's settings. The text changes at once.
 * The lines go in with it where the settings are known and their files are open; or else they are added in
 * a moment, behind what is typed meanwhile.
 */
export function pressNeeding(needs: readonly Need[], press: Press): Reason | 'noPlace' | null {
  const { view } = activeEditor;
  const doc = app.activeDoc;
  if (!view || !doc) return 'noDocument';
  const written = needs.length > 0 ? writtenBy(view.state, press) : '';
  const needed = needs.filter((need) => written.includes(need.command));
  const settings = documentSettings.current;
  const isKnown = settingsAreKnown() && (settings === null || areAsSaved(settings));
  const edits = isKnown ? linesFor(settings, needed) : [];
  if (edits === null) {
    tell(words.format.noPlace(linesOf(needed)));
    return 'noPlace';
  }
  const docs = edits.map((edit) => openDocument(edit.file));
  const isNow = isKnown && docs.every((each) => each !== undefined);
  let isAdded = false;
  const reason = pressIn(view, doc.undo, press, () => {
    // In the file in front it is one step with the press. Elsewhere it is in no history: Ctrl Z there
    // would take it back with nothing to say why the press in front no longer prints.
    isAdded = isNow && edits.every((edit, i) => docs[i]!.applyLine(edit, docs[i] === doc));
  });
  if (reason) app.notice = words.format.reasons[reason];
  else if (app.notice && REASONS.has(app.notice)) app.notice = null;
  if (reason || needed.length === 0) return reason;
  if (!isAdded) void addSoon(needed);
  else if (edits.length > 0) tellAdded(edits);
  return null;
}

const linesOf = (needs: readonly Need[]): string => needs.map((need) => need.line).join(' ');

/** Whether the settings' files that are open say what they said on the disk, up to `\begin{document}`. */
function areAsSaved(settings: Settings): boolean {
  return settings.files.every((file) => {
    const doc = openDocument(file);
    return !doc || (doc.savedText !== null && settingsPart(doc.text()) === settingsPart(doc.savedText));
  });
}

function settingsPart(text: string): string {
  const begin = /^[^%\n]*\\begin\{document\}.*$/m.exec(text);
  return begin ? text.slice(0, begin.index + begin[0].length) : text;
}

/** The lines that are not there yet, each place once and from the last up; `null` if one has no place. */
function linesFor(settings: Settings | null, needs: readonly Need[]): LineEdit[] | null {
  const edits: LineEdit[] = [];
  for (const need of needs) {
    if (settings?.loaded.includes(need.package)) continue;
    const at = need.package === 'hyperref' ? settings?.addHyperrefAt : settings?.addAt;
    if (!at) return null;
    const { file, line, text } = at.place;
    const same = edits.find((edit) => edit.file === file && edit.line === line && edit.how === at.side);
    if (same) same.text += `\n${need.line}`;
    else edits.push({ file, line, expected: text, text: need.line, how: at.side });
  }
  return edits.sort((a, b) => b.line - a.line);
}

/** Saves, asks, and adds; once more if something changed in between, such as another press that added it. */
async function addSoon(needs: readonly Need[]): Promise<void> {
  const folder = app.project?.rootDir;
  const hasLeft = (): boolean => app.project?.rootDir !== folder;
  for (let attempt = 0; attempt < 2; attempt++) {
    await saveOpenFiles();
    const settings = await readSettings();
    if (hasLeft()) return;
    const edits = linesFor(settings ?? null, needs);
    if (edits === null) break;
    if (edits.length === 0) return;
    const docs: OpenDocument[] = [];
    for (const edit of edits) {
      const doc = await openBehind(edit.file);
      if (doc) docs.push(doc);
    }
    if (hasLeft()) return;
    if (docs.length < edits.length) break;
    if (settings && !areAsSaved(settings)) continue;
    // In no history: Ctrl Z after it takes back what was typed, and the line stays, as it would in a file
    // behind. Taken back alone, it would leave the press with what it needs missing.
    const isAdded = edits.every((edit, i) => docs[i]!.applyLine(edit, false));
    if (isAdded) return tellAdded(edits);
  }
  tell(words.format.notAdded(linesOf(needs)));
}

function tellAdded(edits: readonly LineEdit[]): void {
  const { file, text } = edits[0]!;
  const first = text.split('\n')[0]!;
  const show = async (): Promise<void> => {
    await openFile(file);
    const line = openDocument(file)?.text().split('\n').indexOf(first) ?? -1;
    if (line >= 0) jumpToLine(line + 1);
  };
  const lines = edits.map((edit) => edit.text.replaceAll('\n', ' ')).join(' ');
  const sentence = words.format.added(lines);
  tell(sentence, { label: words.format.showLine, run: () => void show() });
  // Ctrl Z may take the line back, and then it is not there.
  const doc = openDocument(file);
  const undone = (): void => {
    if (doc?.text().split('\n').includes(first)) return;
    doc?.undo.off('stack-item-popped', undone);
    if (app.notice === sentence) app.notice = null;
  };
  doc?.undo.on('stack-item-popped', undone);
}

// ---------------------------------------------------------------------------
// Pictures (S19.3)
// ---------------------------------------------------------------------------

export const GRAPHICX: Need = { package: 'graphicx', line: '\\usepackage{graphicx}', command: '\\includegraphics' };

/** Picture ▸ From a file…: the picker, then each picture chosen, in order. */
async function pictureFromFile(): Promise<void> {
  const { pictures } = words;
  const paths = await ipc.pickPictures(pictures.chooseTitle, pictures.pictures, pictures.everyFile);
  let after: number | undefined;
  for (const path of paths ?? []) {
    const end = await placeAndInsert(() => ipc.placePictureFile(path), after);
    if (end === null) return;
    after = end; // the next one goes after this one, not into its caption
  }
}

/**
 * Waits for Rust to place a picture, then puts its figure where the cursor is at that moment, in the tab that
 * asked. With another tab or document in front by then, nothing is written: the file is in the folder, and
 * the notice says so. Where the figure ends, or `null` when none went in. `after`: put it there instead,
 * as a picture after another, or where a paste is followed to.
 */
export async function placeAndInsert(place: () => Promise<PlacedPicture | null>, after?: number | (() => number)): Promise<number | null> {
  const view = activeEditor.view;
  const path = app.activePath;
  let placed: PlacedPicture | null;
  try {
    placed = await place();
  } catch (failure) {
    tell(pictureFailure(failure));
    return null;
  }
  if (placed === null) return null; // there was no picture, and nothing to say
  await readDocumentLabels();
  if (!view || activeEditor.view !== view || app.activePath !== path) {
    tell(words.pictures.elsewhere(placed.written));
    return null;
  }
  const at = typeof after === 'function' ? after() : after;
  if (at !== undefined && at <= view.state.doc.length) view.dispatch({ selection: { anchor: at } });
  const label = pictureLabel(placed.written, documentLabels(view));
  const before = app.notice;
  const reason = pressNeeding([GRAPHICX], (text, from, to) => insertFigure(text, from, to, placed.written, label, family()));
  if (reason) return null;
  const said = [words.pictures.added(placed.written)];
  if (path && live.status.has(path)) said.push(words.pictures.live);
  // A settings line added with it has said so already, with *Show it*: both are kept.
  if (app.notice && app.notice !== before) said.push(app.notice);
  app.notice = said.join(' ');
  const text = view.state.doc.toString();
  const caret = view.state.selection.main.head;
  // In a figure the cursor is in its caption, and the figure closes after it. In a letter's `center` it is
  // already past the block, at the next paragraph: the block closed before it.
  const centred = text.lastIndexOf('\\end{center}', caret);
  if (!floats(family()) && centred >= 0) return centred + '\\end{center}'.length;
  const closes = text.slice(caret).match(/\\end\{(?:figure|center)\}/);
  return closes ? caret + closes.index! + closes[0].length : caret;
}

// ---------------------------------------------------------------------------
// Tables (S19.9)
// ---------------------------------------------------------------------------

/** The labels of the document's files that are not open, as last read from the disk. */
const labelsOnDisk = new Map<string, ReadonlySet<string>>();

/** Reads again the labels of the document's files that are not open: a new label is free among them too.
 * Done when a document comes to the front and before a picture goes in; a paste cannot wait for it. */
export async function readDocumentLabels(): Promise<void> {
  const files = app.project?.documentFiles ?? [];
  await Promise.all(
    files
      .filter((file) => !openDocument(file))
      .map(async (file) => {
        try {
          labelsOnDisk.set(file, labelsIn(await ipc.readFile(file)));
        } catch {
          labelsOnDisk.delete(file); // unread: its labels are not known
        }
      }),
  );
}

/** Every label of the document: the text in front, its other open files, and the rest as last read. */
function documentLabels(view: EditorView): Set<string> {
  const taken = labelsIn(view.state.doc.toString());
  for (const file of app.project?.documentFiles ?? []) {
    if (file === app.activePath) continue;
    const open = openDocument(file);
    for (const label of open ? labelsIn(open.text()) : (labelsOnDisk.get(file) ?? [])) taken.add(label);
  }
  return taken;
}

/** Whether the document is set in two columns: its class's option, or a class that is by default. */
function inTwoColumns(): boolean {
  const named = documentSettings.current?.class;
  if (!named) return false;
  const options = new Set(named.options.map((option) => option.trim()));
  if (options.has('twocolumn')) return true;
  if (options.has('onecolumn')) return false;
  if (named.name === 'IEEEtran') return !options.has('draftcls') && !options.has('draftclsnofoot');
  return named.name === 'acmart' && ['sigconf', 'sigplan'].some((format) => options.has(format));
}

const BOOKTABS: Need = { package: 'booktabs', line: '\\usepackage{booktabs}', command: '\\toprule' };
const TABULARX: Need = { package: 'tabularx', line: '\\usepackage{tabularx}', command: '\\begin{tabularx}' };
/** Loads `tabularx` and `longtable` itself: a table that breaks across pages. */
const XLTABULAR: Need = { package: 'xltabular', line: '\\usepackage{xltabular}', command: '\\begin{xltabular}' };
const LONGTABLE: Need = { package: 'longtable', line: '\\usepackage{longtable}', command: '\\begin{longtable}' };

/** *Table ▸ Other size…*: open or not. */
class TableAsk {
  open = $state(false);
}

export const tableAsk = new TableAsk();

/** A new table of `rows` × `columns` after the paragraph, with the lines it needs; from the grid or the window. */
export function insertTableOf(rows: number, columns: number): void {
  tableAsk.open = false;
  const view = activeEditor.view;
  if (!view) return;
  const label = tableLabel(documentLabels(view));
  pressNeeding([BOOKTABS, TABULARX, XLTABULAR], (text, from, to) => insertTable(text, from, to, rows, columns, family(), label, inTwoColumns()));
  view.focus();
  // The window, as it goes, gives the focus back to what opened it (More, say): the caption is where it goes.
  void tick().then(() => view.focus());
}

/**
 * A spreadsheet's range pasted (S19.11): a table after the paragraph, or rows of the table the cursor is in.
 * `false` where it cannot go (a formula, a caption), and the plain paste runs; rows that do not fit the table are
 * said, and nothing is pasted.
 */
export function pasteSheet(cells: string[][], view: EditorView): boolean {
  const label = tableLabel(documentLabels(view));
  const press: Press = (text, from, to) => pasteCells(text, from, to, cells, family(), label, inTwoColumns());
  const tried = pressOn(view.state, press);
  if ('declined' in tried) {
    if (tried.declined !== 'columnsDiffer') return false;
    tell(words.format.reasons.columnsDiffer);
    return true;
  }
  pressNeeding([BOOKTABS, TABULARX, XLTABULAR, LONGTABLE], press);
  return true;
}

/** A range too big for a table, pasted as text. */
export function sheetTooBig(): void {
  tell(words.format.sheetTooBig);
}

export function cancelTable(): void {
  tableAsk.open = false;
  activeEditor.view?.focus();
}

/**
 * A pasted picture (S19.4): its bytes are read and placed, and its figure goes after the paragraph the paste
 * was in, followed while they travel. `others`: more pictures the clipboard held, which are not taken.
 */
export function pastePicture(file: Blob, name: string | null, view: EditorView, others: number): void {
  const { from, to } = view.state.selection.main;
  const place = trackPaste(view, from, to);
  const bytes = async (): Promise<PlacedPicture> => ipc.placePictureBytes(new Uint8Array(await file.arrayBuffer()), name);
  void placeAndInsert(bytes, () => place.range().to)
    .then((end) => {
      if (end !== null && others > 0) app.notice = [app.notice, words.pictures.oneAtATime].filter(Boolean).join(' ');
    })
    .finally(() => place.release());
}

/** A paste that reached the window empty: the picture, if the clipboard holds one, is read by Rust. */
export function pictureFromClipboard(view: EditorView): void {
  const { from, to } = view.state.selection.main;
  const place = trackPaste(view, from, to);
  void placeAndInsert(() => ipc.placeClipboardPicture(), () => place.range().to).finally(() => place.release());
}

/**
 * Files dropped on the text (S19.5): the pictures among them go in, in order, the first after the paragraph
 * they were dropped on and each after the one before. What were not pictures is said.
 */
export function dropPictures(paths: string[], at: number, view: EditorView): void {
  const { pictures, others } = picturesAmong(paths);
  const refused = others.length === 0 ? null : others.every((path) => /\.heic$/i.test(path)) ? words.pictures.failed.kind : words.pictures.onlyPictures;
  if (pictures.length === 0) {
    if (refused) tell(refused);
    return;
  }
  const place = trackPaste(view, at, at);
  void (async () => {
    let after: number | (() => number) = () => place.range().to;
    for (const path of pictures) {
      const end = await placeAndInsert(() => ipc.placePictureFile(path), after);
      if (end === null) return;
      after = end;
    }
    if (refused) app.notice = [app.notice, refused].filter(Boolean).join(' ');
  })().finally(() => place.release());
}

/**
 * Picture ▸ Replace the picture…: one file chosen and placed, and the picture at the cursor shows it. Its
 * size, caption and label stay as they are.
 */
async function pictureReplaced(): Promise<void> {
  const { pictures } = words;
  const view = activeEditor.view;
  const path = app.activePath;
  const [chosen] = (await ipc.pickPictures(pictures.chooseTitle, pictures.pictures, pictures.everyFile)) ?? [];
  if (!chosen || !view) return;
  let placed: PlacedPicture;
  try {
    placed = await ipc.placePictureFile(chosen);
  } catch (failure) {
    return tell(pictureFailure(failure));
  }
  if (activeEditor.view !== view || app.activePath !== path) return tell(words.pictures.elsewhere(placed.written));
  pressNeeding([], (text, from, to) => replacePicture(text, from, to, placed.written));
}

function pictureFailure(failure: unknown): string {
  const kind = (failure as Partial<PictureFailure> | null)?.kind;
  const sentences = words.pictures.failed;
  return kind && kind in sentences ? sentences[kind as keyof typeof sentences] : sentences.other;
}

export function family(): Family {
  const settings = documentSettings.current;
  return headingFamily(settings?.class?.name ?? null, settings?.usesChapters ?? false);
}

/** Where someone is, as the buttons need it. */
export function where(): Where {
  return {
    path: app.activeDoc ? app.activePath : null,
    facts: activeEditor.facts,
    hasView: activeEditor.view !== null && app.conflict === null,
    family: family(),
    inSettings: inASettingsFile(),
  };
}

/** A file read before `\begin{document}` that has none of its own, such as a preamble. */
function inASettingsFile(): boolean {
  const { view, path, facts } = activeEditor; // `facts`: the text of a view is not reactive, and these follow it
  if (!view || !facts || !path || !documentSettings.current?.files.includes(path)) return false;
  for (const line of view.state.doc.iterLines()) {
    if (/^[^%]*\\begin\{document\}/.test(line)) return false;
  }
  return true;
}

/** What a button, a menu line and the palette call it. */
export function nameOf(id: FormatId): string {
  if (id.startsWith('size:')) return words.format.sizes[id.slice('size:'.length) as SizeChoice];
  if (id.startsWith('align:')) return words.format.aligns[id.slice('align:'.length) as AlignChoice];
  if (!id.startsWith('heading:')) return words.format.names[id as NamedFormat];
  const name = id.slice('heading:'.length) as Heading | 'none';
  return name === 'none' ? words.format.normalText : headingName(name, family());
}

export function headingName(heading: Heading, of: Family): string {
  const name = words.format.headings[heading];
  const levels: readonly Heading[] = headingChoices(of).filter((each) => each !== 'paragraph');
  const isNumbered = (of === 'article' || of === 'report') && levels.includes(heading);
  return isNumbered ? words.format.numberedHeading(levels.indexOf(heading) + 1, name) : name;
}

function isOffered(id: FormatId): boolean {
  if (id !== 'headingNumber' && !id.startsWith('heading:')) return true;
  const choices = headingChoices(family());
  const name = id.slice('heading:'.length) as Heading;
  return choices.includes(name) || (choices.length > 0 && (id === 'headingNumber' || id === 'heading:none'));
}

/** To the toolbar by its key: shown if it was hidden, and in sight in a window of one pane. */
export function goToToolbar(): void {
  if (!look.toolbar) void setToolbar(true);
  showPane('write');
  app.toolbarFocusRequest += 1;
}

export function toggleToolbar(): void {
  void setToolbar(!look.toolbar);
}

registerCommand({ id: 'toolbar:go', title: words.format.goTo, category: 'action', shortcut: 'F10', run: goToToolbar });
registerCommand({
  id: 'toolbar:toggle',
  // As More has it while the bar is there, and what it does when it is not.
  get title() {
    return look.toolbar ? words.format.hide : words.format.show;
  },
  category: 'action',
  run: toggleToolbar,
});

for (const id of ['undo', 'redo', 'link', 'signs', 'cite', 'reference', 'comment', 'find', 'page', 'picture:file', 'picture:replace', 'table:size', ...Object.keys(PRESSES)] as FormatId[]) {
  const shortcut = FORMAT_KEYS[id];
  registerCommand({
    id: `format:${id}`,
    // Read each time: a heading is called what this document calls it.
    get title() {
      return nameOf(id);
    },
    category: 'action',
    ...(shortcut ? { shortcut } : {}),
    available: () => isOffered(id),
    run: () => format(id),
  });
}
