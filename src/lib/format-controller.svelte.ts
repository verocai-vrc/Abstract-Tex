// The toolbar's presses (S18.4): what a button, a key and the palette all call.
//
// The edits themselves are pure functions in `editor/format/`; this is where they meet the live view,
// the undo history and the notice. It imports `controller`, never the reverse.

import { registerCommand } from './commands';
import { showPane } from './controller.svelte';
import { activeEditor } from './editor/active-view.svelte';
import { clearFormatting, toggleInline } from './editor/format/inline';
import type { Inline } from './editor/format/reader';
import { pressIn, type Press } from './editor/format/run';
import { look, setToolbar } from './look.svelte';
import { isCitingSource } from './paths';
import { app } from './state.svelte';
import { words } from './words';

/** Everything the bar, the keys and the palette can do. Each loop of Sprint 18 adds its own. */
export type FormatId = 'undo' | 'redo' | Exclude<Inline, 'strike'> | 'clear';

const inline =
  (kind: Inline): Press =>
  (text, from, to, want) =>
    toggleInline(text, from, to, kind, want);

const PRESSES: Record<Exclude<FormatId, 'undo' | 'redo'>, Press> = {
  bold: inline('bold'),
  italic: inline('italic'),
  underline: inline('underline'),
  superscript: inline('superscript'),
  subscript: inline('subscript'),
  smallCaps: inline('smallCaps'),
  typewriter: inline('typewriter'),
  clear: clearFormatting,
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
  const reason = pressIn(view, app.activeDoc.undo, PRESSES[id]);
  if (reason) app.notice = words.format.reasons[reason];
  else if (app.notice && REASONS.has(app.notice)) app.notice = null;
  view.focus();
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
    title: words.format.names[id],
    category: 'action',
    ...(shortcut ? { shortcut } : {}),
    run: () => format(id),
  });
}
