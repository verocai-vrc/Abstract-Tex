// Keyboard shortcuts as one table (S2.4). App.svelte turns a keydown into an action name with
// `shortcutFor` and dispatches it; nothing else in the app binds a global key. When S4.3 grows
// this into the command palette, the table is what the palette lists — which is why it holds a
// human-readable label next to each chord instead of only the chord.
//
// One dispatcher, not two: CodeMirror's keymap used to bind `Mod-s` and `F5` as well, and a
// CodeMirror binding that handles a key calls preventDefault but does *not* stop propagation,
// so `F5` pressed inside the editor reached both handlers and compiled twice. `Ctrl B`, `I` and `U`
// are the editor's own (S18.4) and are not here: they mean nothing outside the text.

import { words } from './words';

export type Action =
  | 'home'
  | 'save'
  | 'compile'
  | 'open-folder'
  | 'new-project'
  | 'next-problem'
  | 'previous-problem'
  | 'quick-open'
  | 'command-palette'
  | 'view-files'
  | 'view-source-control'
  | 'find-in-pdf'
  | 'toolbar';

export interface Shortcut {
  action: Action;
  /** `Mod` is Ctrl on Windows and Linux, ⌘ on macOS; `Shift` and `Alt` are themselves. Displayed as written,
   * so keep it short. */
  keys: string;
  label: string;
}

export const SHORTCUTS: readonly Shortcut[] = [
  // S17.5: the start screen, over the document or not.
  { action: 'home', keys: 'Mod-Shift-H', label: 'Home' },
  { action: 'save', keys: 'Mod-S', label: 'Save' },
  { action: 'compile', keys: 'F5', label: words.updatePdf },
  { action: 'open-folder', keys: 'Mod-O', label: 'Open a document…' },
  // S11.11: the front door for someone with no .tex yet (DESIGN.md §6).
  // S11.12: F8 is "next problem" in VS Code, and a placeholder is the same kind of thing: a place the
  // document is not finished. S21.9: the problems themselves too, and Shift F8 goes back.
  { action: 'next-problem', keys: 'F8', label: words.problemList.next },
  { action: 'previous-problem', keys: 'Shift-F8', label: words.problemList.previous },
  { action: 'new-project', keys: 'Mod-Shift-N', label: 'New document…' },
  { action: 'quick-open', keys: 'Mod-P', label: 'Go to file…' },
  { action: 'command-palette', keys: 'Mod-K', label: 'Command palette…' },
  // S10.3a: the activity bar, bound exactly as VS Code binds it (DESIGN.md §6). These are the
  // first chords here with Shift in them, which is why `shortcutFor` below had to grow.
  { action: 'view-files', keys: 'Mod-Shift-E', label: 'Files' },
  { action: 'view-source-control', keys: 'Mod-Shift-G', label: 'Source Control' },
  // Searching the text of the PDF. Plain Ctrl F is not here on purpose: it belongs to whatever has
  // focus (the editor's search, or the PDF pane's own bar). This one works from anywhere.
  { action: 'find-in-pdf', keys: 'Mod-Shift-F', label: 'Find in the PDF' },
  // S18.5: Word's key, and the one GNOME does not keep for itself.
  { action: 'toolbar', keys: 'F10', label: words.format.goTo },
  { action: 'toolbar', keys: 'Alt-F10', label: words.format.goTo },
];

/** The fields of a `KeyboardEvent` the table cares about, so tests need not build a real one. */
export interface KeyFacts {
  key: string;
  /** Where the key is on the keyboard (`KeyS`), whatever the layout prints on it. Optional so tests
   * and callers that have only the letter still work. */
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** Which action, if any, this keypress asks for. */
export function shortcutFor(event: KeyFacts): Action | null {
  // Shift and Alt are matched exactly, not ignored: `Ctrl Shift S` and `Alt F5` must still reach the
  // platform, and Windows reports AltGr as Ctrl Alt, with which people type letters.
  const mod = event.ctrlKey || event.metaKey;
  for (const shortcut of SHORTCUTS) {
    const chord = splitChord(shortcut.keys);
    if (chord.mod !== mod) continue;
    if (chord.shift !== event.shiftKey) continue;
    if (chord.alt !== event.altKey) continue;
    if (keyForChord(event).toLowerCase() === chord.key.toLowerCase()) return shortcut.action;
  }
  return null;
}

/**
 * The key a chord is matched against (R7.5). Normally what the layout prints: Dvorak and AZERTY
 * users press the letter they see. But a layout that does not type Latin letters (Cyrillic, Greek,
 * Hebrew, Arabic) reports its own character for Ctrl S, which no chord names, so for those — and
 * only those — the key's place on the keyboard stands in: `KeyS` is the S of a QWERTY board.
 */
function keyForChord(event: KeyFacts): string {
  const printable = event.key.length === 1;
  const isAscii = printable && event.key.charCodeAt(0) < 128;
  if (!printable || isAscii) return event.key;
  const place = event.code;
  return place !== undefined && /^Key[A-Z]$/.test(place) ? place.slice(3) : event.key;
}

interface Chord {
  mod: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

/** `'Mod-S'` → Ctrl and `S`; `'Mod-Shift-E'` → Ctrl, Shift and `E`; `'F5'` → no modifier. */
function splitChord(keys: string): Chord {
  const parts = keys.split('-');
  const key = parts.pop() ?? keys;
  return { mod: parts.includes('Mod'), shift: parts.includes('Shift'), alt: parts.includes('Alt'), key };
}
