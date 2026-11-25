// The toolbar's presses (S18.4): what a button, a key and the palette all call.
//
// The edits themselves are pure functions in `editor/format/`; this is where they meet the live view,
// the undo history and the notice. It imports `controller`, never the reverse.

import { registerCommand } from './commands';
import { showPane } from './controller.svelte';
import { activeEditor } from './editor/active-view.svelte';
import { headingChoices, headingFamily, newSlide, setHeading, toggleNumber, type Family, type Heading } from './editor/format/heading';
import { clearFormatting, toggleInline } from './editor/format/inline';
import { toggleList, toggleQuotation } from './editor/format/list';
import { NO_FACTS, type Inline } from './editor/format/reader';
import { pressIn, type Press } from './editor/format/run';
import { whyGrey, type Where } from './format-bar';
import { look, setToolbar } from './look.svelte';
import { isCitingSource } from './paths';
import { documentSettings } from './settings.svelte';
import { app } from './state.svelte';
import { words } from './words';

/** Everything the bar, the keys and the palette can do. Each loop of Sprint 18 adds its own. */
export type FormatId =
  | 'undo'
  | 'redo'
  | Exclude<Inline, 'strike'>
  | 'clear'
  | 'headingNumber'
  | `heading:${Heading | 'none'}`
  | 'bullets'
  | 'numbers'
  | 'quotation';

/** Those with one name; a heading's is the document's. */
export type NamedFormat = Exclude<FormatId, `heading:${string}`>;

const inline =
  (kind: Inline): Press =>
  (text, from, to, want) =>
    toggleInline(text, from, to, kind, want);

const heading =
  (to: Exclude<Heading, 'slide'> | null): Press =>
  (text, from, end) =>
    setHeading(text, from, end, to);

const PRESSES: Record<Exclude<FormatId, 'undo' | 'redo'>, Press> = {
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

/** The keys, as the palette and a tooltip show them. */
export const FORMAT_KEYS: Partial<Record<FormatId, string>> = {
  undo: 'Ctrl Z',
  redo: 'Ctrl Y',
  bold: 'Ctrl B',
  italic: 'Ctrl I',
  underline: 'Ctrl U',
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
  if (!isCitingSource(path)) return;
  // Not by the facts, which may be 100 ms old: the press looks at the text itself.
  const reason = whyGrey(id, { ...where(), facts: NO_FACTS }) ?? pressIn(view, app.activeDoc.undo, PRESSES[id]);
  if (reason) app.notice = words.format.reasons[reason];
  else if (app.notice && REASONS.has(app.notice)) app.notice = null;
  view.focus();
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
registerCommand({ id: 'toolbar:toggle', title: words.format.showOrHide, category: 'action', run: toggleToolbar });

for (const id of ['undo', 'redo', ...Object.keys(PRESSES)] as FormatId[]) {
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
