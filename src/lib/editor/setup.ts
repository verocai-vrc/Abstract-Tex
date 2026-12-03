// CodeMirror 6 configuration for a LaTeX buffer bound to a Yjs document.
//
// Deliberately not `basicSetup`: that bundle includes CodeMirror's own history, which would
// fight the Yjs undo manager. Everything else from it is listed explicitly below so a reader
// can see what the editor is made of.

import { autocompletion, closeBrackets, closeBracketsKeymap, type CompletionSource } from '@codemirror/autocomplete';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, HighlightStyle, indentOnInput, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  type KeyBinding,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
// KaTeX's stylesheet (fonts, spacing classes) for the maths popover. A bare `import` of a CSS
// file is Vite's way of adding a stylesheet to the bundle; nothing is bound to a name.
import 'katex/dist/katex.min.css';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import type { Awareness } from 'y-protocols/awareness';
import type { OpenDocument } from '../document';
import { definitionClickHandler, definitionKeymap, type DefinitionRequester } from './definition';
import { diagnosticGutter } from './diagnostics';
import { referenceMarkings, type ReferenceActions } from './references-marks';
import { focusModeExtension } from './focus';
import { formatKeymap, type FormatRequests } from './format/run';
import { readingLetters, styled } from './styled';
import type { Writing } from '../ipc';
import { lspHoverSource, type HoverRequester } from './hover';
import { mathPreview } from './math-preview';
import { selectionReporter } from './selection';
import { picturePasteHandler, type PictureRequests } from './picture-paste';
import { sheetPasteHandler, type SheetRequests } from './sheet-paste';
import { dropMarker, dropTheme, picturesExtension } from './pictures';
import { thumbnailFor } from './thumbnails';
import { placeholderMarks } from './placeholders';
import { pasteCiteHandler, pasteTracking, type PasteCiteRequester } from './paste';
import { forwardSearchKeymap, type ForwardSearchRequester } from './synctex';
import { typewriterModeExtension } from './typewriter';
import { wordPasteHandler } from './word-paste';
import { words } from '../words';

// `Compartment` is CodeMirror's slot for an extension that needs to change after the editor is
// built, without tearing the whole `EditorView` down: `compartment.reconfigure(newExtension)` is
// a `StateEffect` you dispatch like any other transaction effect. Focus and typewriter mode
// (S4.5) are each held in one of these, module-level so every tab's view shares the same slot
// identity, which is what lets `setFocusMode`/`setTypewriterMode` below address any of them.
const focusModeCompartment = new Compartment();
const typewriterModeCompartment = new Compartment();
const writingCompartment = new Compartment();
/** S19.8: the small pictures under each `\includegraphics` line, off until the window says. */
const picturesCompartment = new Compartment();

// Colours come from the CSS custom properties in app.css so light and dark both work.
const latexHighlight = HighlightStyle.define([
  { tag: tags.tagName, color: 'var(--syn-command)' },
  { tag: tags.keyword, color: 'var(--syn-keyword)', fontWeight: '600' },
  { tag: tags.atom, color: 'var(--syn-math)' },
  { tag: tags.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: tags.bracket, color: 'var(--syn-bracket)' },
  { tag: tags.number, color: 'var(--syn-number)' },
  { tag: tags.string, color: 'var(--syn-string)' },
  { tag: tags.variableName, color: 'var(--syn-command)' },
]);

/** CodeMirror's search keys, minus `Mod-g` (find next) and its `Shift` form (find previous).
 * `Ctrl Shift G` is the app's *Source Control* chord (S10.3a), and a binding here does not stop the
 * key reaching the window, so pressing it in the editor opened the find panel *and* switched the
 * view. `F3` and `Shift F3` still find next and previous. */
export const editorSearchKeymap = searchKeymap.filter((binding) => binding.key !== 'Mod-g');

/**
 * The keys every editor has, in precedence order, apart from the ones that need a language server.
 *
 * `yUndoManagerKeymap` is first and not optional: `y-codemirror.next` undoes through the browser's
 * own `beforeinput` "historyUndo" event, which WebView2 and WKWebView fire on Ctrl Z but WebKitGTK
 * does not, so on Linux Ctrl Z did nothing at all (found under Xvfb, 3 Oct 2026). Binding the key
 * ourselves makes it the same everywhere; the binding calls `preventDefault`, so a webview that does
 * fire the native event is not asked to undo twice.
 */
export function baseKeymap(): KeyBinding[] {
  return editorKeymap();
}

/** With the formatting keys (S18.4), which come before the default ones: `Ctrl I` is otherwise "select
 * what is round the cursor". */
export function editorKeymap(format?: Pick<FormatRequests, 'press'>): KeyBinding[] {
  return [
    ...yUndoManagerKeymap,
    ...(format ? formatKeymap(format) : []),
    ...closeBracketsKeymap,
    ...defaultKeymap,
    ...editorSearchKeymap,
  ];
}

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '14px', backgroundColor: 'var(--bg-editor)', color: 'var(--fg)' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.65' },
  '.cm-content': { padding: '12px 0', caretColor: 'var(--accent)' },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-editor)',
    color: 'var(--fg-muted)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--bg-active-line)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--bg-active-line)' },
  '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--accent)' },
  // The long one is CodeMirror's own selector for the editor that has the focus: a shorter one loses to it.
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--selection)',
  },
  '.cm-matchingBracket': { outline: '1px solid var(--syn-bracket)', backgroundColor: 'transparent' },
  // CodeMirror's own tooltip box is light grey whatever the theme; without this the hover text
  // (which inherits `--fg`) is near-white on near-white in the dark theme.
  '.cm-tooltip': { backgroundColor: 'var(--bg-panel)', color: 'var(--fg)', border: '1px solid var(--border)' },
});

/**
 * CodeMirror's find and replace (S18.16), in the app's own colours and sizes: in the dark looks it was a
 * light grey box. Only tokens here, so each of the looks has it right; the panel stays where it is.
 */
export const searchTheme = EditorView.theme({
  // Above the text only. CodeMirror's own 300 put an open panel over the start screen, which covers the text.
  '.cm-panels': { backgroundColor: 'var(--bg-panel)', color: 'var(--fg)', zIndex: '1' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-panel.cm-search': {
    padding: '8px 36px 8px 10px',
    fontFamily: 'var(--font-ui)',
    fontSize: '14px',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
  },
  '.cm-panel.cm-search br': { flexBasis: '100%', height: '0' },
  '.cm-panel.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--fg)', fontSize: '14px' },
  '.cm-panel.cm-search input[type=checkbox]': { accentColor: 'var(--accent)', width: '16px', height: '16px', margin: '0' },
  '.cm-panel.cm-search [name=close]': {
    color: 'var(--fg-muted)',
    fontSize: '20px',
    minWidth: '32px',
    minHeight: '32px',
    top: '6px',
    right: '6px',
  },
  '.cm-textfield': {
    minHeight: '32px',
    padding: '4px 8px',
    font: 'inherit',
    color: 'var(--fg)',
    backgroundColor: 'var(--bg-editor)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius)',
  },
  '.cm-textfield:focus': { outline: '2px solid var(--accent)', outlineOffset: '-1px' },
  '.cm-button': {
    minHeight: '32px',
    padding: '4px 12px',
    margin: '0',
    font: 'inherit',
    color: 'var(--fg)',
    backgroundImage: 'none',
    backgroundColor: 'var(--bg-panel)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius)',
  },
  '.cm-button:hover': { backgroundColor: 'var(--bg-hover)' },
  '.cm-button:active': { backgroundImage: 'none', backgroundColor: 'var(--bg-selected)' },
  '.cm-searchMatch': { backgroundColor: 'var(--match)', outline: 'none' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--match-current)' },
  '.cm-searchMatch-selected': { backgroundColor: 'var(--match-current)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--bg-selected)' },
});

const hoverTheme = EditorView.baseTheme({
  '.cm-lsp-hover': {
    maxWidth: '480px',
    padding: '4px 8px',
    fontFamily: 'var(--font-mono)',
    fontSize: '12px',
    whiteSpace: 'pre-wrap',
  },
});

// The maths popover (S4.6). KaTeX's own CSS sizes the glyphs; this only frames them with the
// editor's tokens so light and dark both work, and colours the one-line parse message like the
// diagnostics drawer does.
const mathPreviewTheme = EditorView.baseTheme({
  '.cm-math-preview': {
    maxWidth: '640px',
    padding: '6px 12px',
    backgroundColor: 'var(--bg-panel)',
    color: 'var(--fg)',
    fontSize: '15px',
    overflowX: 'auto',
  },
  '.cm-math-preview-error': {
    maxWidth: '480px',
    padding: '4px 8px',
    backgroundColor: 'var(--bg-panel)',
    color: 'var(--error)',
    fontFamily: 'var(--font-ui)',
    fontSize: '12px',
  },
});

export function createEditor(
  parent: HTMLElement,
  doc: OpenDocument,
  completionSource?: CompletionSource,
  hoverRequest?: HoverRequester,
  definitionRequest?: DefinitionRequester,
  forwardSearchRequest?: ForwardSearchRequester,
  focusModeEnabled = false,
  typewriterModeEnabled = false,
  pasteCiteRequest?: PasteCiteRequester,
  onCursorLine?: (line: number) => void,
  onSelection?: (from: number, to: number) => void,
  // S14.2c: set only while a live session is open on this document. `null` is `yCollab`'s own
  // "nobody else is here" state — the same one every call made before this loop, implicitly.
  awareness: Awareness | null = null,
  // S17.18: where prose is written, text from a word processor is pasted as LaTeX; called when it was.
  onWordPaste?: () => void,
  // S18.4: Ctrl B, I and U, and what the toolbar shows of the cursor. Set for every file, since the webview's own bold must run in none.
  format?: FormatRequests,
  // S18.8: bold drawn bold, where prose is written.
  styledSource = false,
  writing: Writing = 'typewriter',
  // S19.4: a pasted picture becomes a file and a figure, where prose is written.
  pictures?: PictureRequests,
  // S19.11: a range pasted from a spreadsheet becomes a table, where prose is written.
  sheets?: SheetRequests,
  // S21.10: purple under a citation or a cross-reference that leads nowhere, where prose is written.
  references?: ReferenceActions,
): EditorView {
  const state = EditorState.create({
    // y-codemirror requires the initial CodeMirror document to equal the Y.Text content.
    doc: doc.text(),
    extensions: [
      lineNumbers(),
      diagnosticGutter(),
      ...(references ? [referenceMarkings(references)] : []),
      // S11.12: a mark and a quiet highlight on `% FILL IN:` lines, from a template.
      placeholderMarks(onCursorLine),
      ...(onSelection ? [selectionReporter(onSelection)] : []),
      ...(format
        ? [
            EditorView.updateListener.of((update) => {
              if (update.docChanged || update.selectionSet) format.moved(update.view, update.docChanged);
            }),
          ]
        : []),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      EditorView.lineWrapping,
      StreamLanguage.define(stex),
      syntaxHighlighting(latexHighlight),
      ...(styledSource ? [styled()] : []),
      writingCompartment.of(writing === 'reading' ? readingLetters : []),
      // `override` replaces CodeMirror's built-in word-scanning source entirely rather than
      // running alongside it — once a language server can answer, its answers are what a LaTeX
      // author wants (real environment and command names), not words already in the buffer. With
      // no source (no project open yet) this is simply omitted, and `closeBrackets` above is
      // still enough to make typing feel finished with no server at all (DESIGN.md §2 commitment
      // 6).
      ...(completionSource ? [autocompletion({ override: [completionSource] })] : []),
      // Same "omit when there is no server" rule as completion above.
      ...(hoverRequest ? [lspHoverSource(hoverRequest), hoverTheme] : []),
      // Unconditional, unlike the two above: the maths preview needs no server, only KaTeX in
      // the bundle, so it is the non-LSP path that still works with nothing running.
      mathPreview(),
      mathPreviewTheme,
      // No app shortcuts here: `Ctrl S`, `F5` and the rest are handled once, on the window, by
      // App.svelte (S2.4). A binding in this keymap does not stop propagation, so a
      // copy here would fire the action twice for a keypress inside the editor.
      keymap.of([
        ...editorKeymap(format),
        ...(definitionRequest ? definitionKeymap(definitionRequest) : []),
        ...(forwardSearchRequest ? forwardSearchKeymap(forwardSearchRequest) : []),
        indentWithTab,
      ]),
      ...(definitionRequest
        ? [EditorView.domEventHandlers({ mousedown: definitionClickHandler(definitionRequest) })]
        : []),
      // Before the two below: a screenshot is no DOI, and has no text for Word's handler.
      ...(pictures ? [pasteTracking, dropMarker, dropTheme, EditorView.domEventHandlers({ paste: picturePasteHandler(pictures) })] : []),
      // After pictures: a spreadsheet's range comes with a picture of itself, and is wanted as text.
      ...(sheets ? [EditorView.domEventHandlers({ paste: sheetPasteHandler(sheets) })] : []),
      ...(pasteCiteRequest ? [pasteTracking, EditorView.domEventHandlers({ paste: pasteCiteHandler(pasteCiteRequest) })] : []),
      // After the one above: a DOI copied from Word is still a DOI.
      ...(onWordPaste
        ? [EditorView.domEventHandlers({ paste: wordPasteHandler(() => doc.undo.stopCapturing(), onWordPaste) })]
        : []),
      // `yCollab` renders a remote cursor itself (its own `yRemoteSelectionsTheme`) once given a
      // real `Awareness`; the undo manager stays the document's own either way.
      yCollab(doc.ytext, awareness, { undoManager: doc.undo }),
      theme,
      searchTheme,
      EditorState.phrases.of(words.find),
      // S4.5's two writing modes: pure view behaviour behind a `Compartment` each, so
      // `setFocusMode`/`setTypewriterMode` can flip them per keystroke of the command palette
      // rather than needing a fresh `createEditor` call.
      focusModeCompartment.of(focusModeExtension(focusModeEnabled)),
      picturesCompartment.of([]),
      typewriterModeCompartment.of(typewriterModeExtension(typewriterModeEnabled)),
    ],
  });
  return new EditorView({ state, parent });
}

/** Turn focus mode on or off in a live view (S4.5). A no-op reconfigure (toggling to the state
 * it is already in) is harmless — CodeMirror simply redraws the same decoration set — so callers
 * need not check first. */
/** Show the small pictures under each `\includegraphics` line, or not (S19.8). */
export function setPicturesShown(view: EditorView, shown: boolean): void {
  view.dispatch({ effects: picturesCompartment.reconfigure(picturesExtension(shown, thumbnailFor)) });
}

export function setFocusMode(view: EditorView, enabled: boolean): void {
  view.dispatch({ effects: focusModeCompartment.reconfigure(focusModeExtension(enabled)) });
}

/** Turn typewriter mode on or off in a live view (S4.5). Same reconfigure-is-idempotent contract
 * as `setFocusMode`. */
export function setTypewriterMode(view: EditorView, enabled: boolean): void {
  view.dispatch({ effects: typewriterModeCompartment.reconfigure(typewriterModeExtension(enabled)) });
}

/** Prose in reading letters or in typewriter ones (S18.9), not to be confused with typewriter mode. */
export function setWriting(view: EditorView, writing: Writing): void {
  view.dispatch({ effects: writingCompartment.reconfigure(writing === 'reading' ? readingLetters : []) });
}

/** Move the cursor to a 1-based line, centre it, and focus the editor. */
export function goToLine(view: EditorView, line: number): void {
  const clamped = Math.max(1, Math.min(line, view.state.doc.lines));
  const { from } = view.state.doc.line(clamped);
  view.dispatch({
    selection: { anchor: from },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  });
  view.focus();
}
