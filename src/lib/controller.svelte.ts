// The flows from DESIGN.md §6, as functions: open a folder, open a file, compile, react to a
// build finishing, react to a file changing on disk. Components call these; nothing else
// mutates `app`.

import { linkAction } from './pdf/geometry';
import type { EditorView } from '@codemirror/view';
import { bibliography, lineAtByteOffset } from './bibliography.svelte';
import { clone } from './clone.svelte';
import { assistant, resetForm, reviewFrom, type PreparedState } from './assistant.svelte';
import { counts, toggled } from './assistant-review';
import { providerFromForm } from './assistant';
import { placeholders } from './placeholders.svelte';
import { findPlaceholderLines, nextPlaceholder, orderedTexFiles, texPathsOf } from './editor/placeholders';
import { diffView, isDiffable } from './diffview.svelte';
import { defaultFile, snapshots, SNAPSHOT_PAGE } from './snapshots.svelte';
import {
  compare,
  describeEnd,
  foldDiffEvent,
  markRow,
  NO_COMPARISON,
  NO_MARKS,
  startedComparison,
  WORKING_COPY,
} from './compare.svelte';
import { git, GRAPH_PAGE, NO_CHANGES, relativeTime, suggestedMessage, syncOutcomeSentence } from './git.svelte';
import { applySignInEvent, github, suggestedRepositoryName } from './github.svelte';
import { live } from './live.svelte';
import type { LocalPresence } from './relay/awareness';
import { createInvite, inviteToText, parseInvite } from './relay/invite';
import { LiveSession, randomPresenceColor, type LiveStatus } from './relay/live-session';
import { registerCommand, type Command } from './commands';
import { comments } from './comments.svelte';
import { crash } from './crash.svelte';
import { sessionCommitMessage } from './session-commit';
import { lineAt, locateInBuffer } from './comments';
import { ipc, type AssistantAction, type CommentRow, type CompileEvent, type Diagnostic, type Finding, type FsEvent, type GitHubRepository, type LspEvent, type ProjectInfo, type SnapshotRow, type Visibility } from './ipc';
import { decideExternalChange, type DocumentBackend, type OpenDocument } from './document';
import { DocumentManager } from './documents';
import { diagnosticPlace, type DrawerFilter } from './drawer';
import { firstLocation } from './editor/definition';
import { trackPaste } from './editor/paste';
import { flattenSymbols, type FlatSymbol } from './editor/symbols';
import { folded } from './layout';
import { LspClient, uriToPath } from './lsp';
import { LspDiagnosticStore, type EditorDiagnostic } from './lsp-diagnostics';
import { isPublishDiagnosticsParams, type Hover } from './lsp-protocol';
import { PagePictures } from './page-picture';
import { mergeOutline, scanOutline, type OutlineItem } from './outline';
import { shouldCompileFor, toRelative } from './paths';
import { forgetSettings, readSettings, settingsMayHaveChanged } from './settings.svelte';
import { readReferencesStyle, referencesIndexChanged } from './references-controller.svelte';
import { currentProblems, problemList, readingOrder } from './problems.svelte';
import { COUNTED, nextSpot, withPlaceholders, type Kind, type Spot } from './problems';
import { startScreen } from './start.svelte';
import { newProject } from './templates.svelte';
import { words } from './words';
import { app, type ActivityView, type Conflict, type Pane } from './state.svelte';
import { forgetDocumentCount, scheduleDocumentCount, showWordCount } from './word-count.svelte';
import { lineAtOffset, lostLetterRanges } from './editor/lost-letters';
import { lostInReferences } from './editor/diagnostics';

const backend: DocumentBackend = {
  writeFile: async (path, contents) => {
    await ipc.writeFile(path, contents);
    changedSinceBuild = true;
  },
  diffOps: (oldText, newText) => ipc.diffOps(oldText, newText),
  afterSave: (path) => {
    // The server hears about the new text here rather than on every keystroke: a save is
    // already debounced to 700 ms idle, and `didChange` is the message TexLab reparses on.
    syncDocumentToServer(path);
    settingsMayHaveChanged(path);
    // The word count reads the files on disk, so it is asked for once they are written (S20.6).
    if (path.endsWith('.tex')) scheduleDocumentCount();
    void triggerCompile();
  },
};

/** The live tab set. `state.svelte.ts` holds a reactive snapshot of what this owns; `syncTabs`
 * below is the one place that copies from here into there. */
const manager = new DocumentManager(backend);

/** Keeps TexLab's idea of each open file in step with ours. Every call is best-effort: the
 * editor must work with no language server at all (DESIGN.md §2, commitment 6), so nothing here
 * is ever awaited by a path the author is waiting on. */
const lsp = new LspClient({
  request: (method, params) => ipc.lspRequest(method, params),
  notify: (method, params) => ipc.lspNotify(method, params),
});

/** Everything TexLab has said is wrong with each file, keyed by URI. Deliberately not a rune:
 * see `app.lspDiagnosticsVersion`, which is the reactive half of this pair. */
const lspDiagnostics = new LspDiagnosticStore();

/** The language server's absolute path for a project-relative one. LSP addresses files by URI,
 * and a URI needs the whole path; the rest of the app speaks in relative paths. */
function absolutePath(relativePath: string): string | null {
  const root = app.project?.rootDir;
  return root ? `${root}/${relativePath}` : null;
}

/** Run a language-server call, swallowing failures. A dead or missing server must never turn
 * into a notice about something the author did not ask for. */
function tellServer(work: (absolute: string) => Promise<unknown>, relativePath: string): void {
  if (!app.lspReady) return;
  const absolute = absolutePath(relativePath);
  if (!absolute) return;
  void work(absolute).catch((error) => console.warn('language server:', error));
}

/** Send one document's current text to the server, then tell it the file was saved. */
function syncDocumentToServer(relativePath: string): void {
  const text = manager.get(relativePath)?.text();
  if (text === undefined) return;
  tellServer(async (absolute) => {
    await lsp.didChange(absolute, text);
    await lsp.didSave(absolute);
  }, relativePath);
}

/**
 * Text has just arrived from disk (a file changed under us and the buffer followed): tell the
 * server and redraw the Outline from its answer. `syncDocumentToServer` only runs after a *save*,
 * and an outside change is not one, so without this TexLab kept describing text that was gone and
 * the Outline, built from its symbols and our own scan, showed every heading twice until the next
 * keystroke. Awaited so the Outline asks only once the server has heard.
 */
async function tellServerTextArrivedFromDisk(relativePath: string): Promise<void> {
  const text = manager.get(relativePath)?.text();
  const absolute = absolutePath(relativePath);
  if (text !== undefined && absolute && app.lspReady) {
    try {
      await lsp.didChange(absolute, text);
      await lsp.didSave(absolute);
    } catch (error) {
      console.warn('language server:', error);
    }
  }
  if (app.activePath === relativePath) await refreshOutline();
}

/**
 * Ask the language server for completions at a position in the given file, for the editor layer
 * (`completion.ts`) to call. Returns `null` for every case that must degrade silently rather
 * than error — no project, no server, or a `didChange` that failed to send — matching what
 * `tellServer` already does for the fire-and-forget calls above.
 *
 * `didChange` normally rides the 700 ms save debounce (S3.2 note 5), which is fine for
 * `publishDiagnostics` but wrong for completion: an author who has typed `\begin{it` and paused
 * to read the list must not be offered completions computed from the text before those four
 * letters. So this flushes the document's *current* text with `lsp.didChange` before asking —
 * one extra notification per completion request, cheap next to the round trip it precedes, and
 * it keeps `LspClient`'s version bookkeeping as the one source of truth rather than teaching
 * `completion.ts` about versions too.
 */
export async function lspCompletion(
  relativePath: string,
  line: number,
  character: number,
): ReturnType<LspClient['completion']> {
  if (!app.lspReady) return null;
  const absolute = absolutePath(relativePath);
  if (!absolute) return null;
  const text = manager.get(relativePath)?.text();
  if (text !== undefined) {
    try {
      await lsp.didChange(absolute, text);
    } catch (error) {
      console.warn('language server:', error);
      return null;
    }
  }
  try {
    return await lsp.completion(absolute, line, character);
  } catch (error) {
    console.warn('language server:', error);
    return null;
  }
}

/**
 * Ask the language server for hover contents at a position in the given file, for
 * `hover.ts`'s `hoverTooltip` to call. `null` for every degraded case — no project, no server,
 * a dead request — matching `lspCompletion`'s contract, and for the same reason: a hover popup
 * that shows an error where a tooltip should be is a notice nobody asked for (commitment 6).
 *
 * Unlike completion this does not flush a `didChange` first. A hover is read-only and answers
 * from whatever text the server already has; forcing a resend on every pause between keystrokes
 * would be a round trip for a feature nobody would notice was one keystroke stale.
 */
export async function lspHover(relativePath: string, line: number, character: number): Promise<Hover | null> {
  if (!app.lspReady) return null;
  const absolute = absolutePath(relativePath);
  if (!absolute) return null;
  try {
    return await lsp.hover(absolute, line, character);
  } catch (error) {
    console.warn('language server:', error);
    return null;
  }
}

/**
 * Ask the language server where the symbol at a position is defined, and act on the answer:
 * move the cursor if it is in the same file that is already open, or open the target file's tab
 * (creating it if needed) and move the cursor there. Returns whether anything was found, which
 * is all `definitionCommand` needs — the jump itself already happened by the time this resolves.
 *
 * This is the one LSP-backed function in this file that does more than answer a question: a
 * `Location`'s `uri` is the server's business, but turning that into "which tab is this" is
 * `openFile`'s job (S2.3), so go-to-definition has to live where both are reachable rather than
 * in `definition.ts`, which knows about neither.
 */
export async function lspGoToDefinition(relativePath: string, line: number, character: number): Promise<boolean> {
  if (!app.lspReady) return false;
  const absolute = absolutePath(relativePath);
  if (!absolute) return false;
  let answer;
  try {
    answer = await lsp.definition(absolute, line, character);
  } catch (error) {
    console.warn('language server:', error);
    return false;
  }
  const location = firstLocation(answer);
  if (!location) return false;

  const root = app.project?.rootDir;
  const targetPath = root ? toRelative(uriToPath(location.uri), root) : null;
  if (targetPath === null) return false;

  if (app.activePath !== targetPath) await openFile(targetPath);
  jumpToLine(location.range.start.line + 1);
  return true;
}

/**
 * Paste-to-cite (S7.6): `pasteCiteHandler` in `editor/paste.ts` has already recognised `pasted`
 * as a DOI/arXiv id/ISBN and prevented CodeMirror's own paste; this is what actually happens —
 * ask the backend to fetch, deduplicate, and maybe write a new `.bib` entry (`ipc.pasteCite`,
 * S7.6's whole point: "the entry appears, deduplicated," DESIGN.md §5.4), then insert `\cite{key}`
 * at the position the paste landed on. `from`/`to` are positions in the document *at paste time*, and
 * the fetch takes as long as the network does: anything typed before them meanwhile moves the spot, and
 * CodeMirror does not map a position a caller holds (review finding R6.19, which found this comment
 * wrong). `trackPaste` keeps the place in the editor's own state, where every transaction maps it.
 *
 * A failure — no network, nothing found for the identifier, no `.bib` file to append to — is a
 * status message, not a dialog: the author's paste is simply left as it was (no raw text falls
 * back into the buffer, since nothing was ever inserted), same as everywhere else `app.notice`
 * reports a backend rejection without interrupting typing.
 */
export async function pasteCite(pasted: string, view: EditorView, from: number, to: number): Promise<void> {
  const place = trackPaste(view, from, to);
  try {
    const { key } = await ipc.pasteCite(pasted);
    const where = place.range();
    view.dispatch({ changes: { from: where.from, to: where.to, insert: `\\cite{${key}}` } });
  } catch (error) {
    app.notice = String(error);
  } finally {
    place.release();
  }
}

let wordPasteSpokenOf = false;

/** Text from a word processor was written as LaTeX (`editor/word-paste.ts`). Said once a session. */
export function toldOfWordPaste(): void {
  if (wordPasteSpokenOf) return;
  wordPasteSpokenOf = true;
  app.notice = words.pastedFromWord;
}

/**
 * Probe once for a running Zotero + Better BibTeX (S8.1) and record the answer in
 * `bibliography.zoteroStatus`. Not called automatically — DESIGN.md §5.4's Zotero integration
 * only matters to authors who use Zotero, and polling a local port for everyone else on every
 * session would be work with no visible benefit. A failure (the command itself erroring, not a
 * "not running" answer, which is a normal `ZoteroStatus` value) is a status message like every
 * other backend rejection.
 */
export async function detectZotero(): Promise<void> {
  try {
    bibliography.zoteroStatus = await ipc.detectZotero();
  } catch (error) {
    app.notice = String(error);
  }
}

/**
 * List Zotero's libraries and collections into `bibliography.zoteroLibraries`, for the "link a
 * collection" picker (S8.2). Called when the author opens that picker, not before — the same
 * ask-first shape as `detectZotero`.
 */
export async function listZoteroLibraries(): Promise<void> {
  try {
    bibliography.zoteroLibraries = await ipc.listZoteroLibraries();
  } catch (error) {
    app.notice = String(error);
  }
}

/**
 * Link a Zotero collection (S8.2): ask Better BibTeX to auto-export it to
 * `zotero/<collection name>.bib` under the project, add that path to the bibliography index, and
 * clear the picker's library list (`bibliography.zoteroLibraries`) so a re-open never shows a
 * stale snapshot. The chosen output path is deliberately a fixed, predictable location rather
 * than something the author names — DESIGN.md §2 rule 4 ("zero setup"), and one Zotero-managed
 * `.bib` per collection under `zotero/` is enough naming scheme for now; nothing stops a second
 * loop from letting the author choose if this turns out to matter.
 */
export async function linkZoteroCollection(collection: { path: string; name: string }): Promise<void> {
  const outputPath = `zotero/${collection.name.replace(/[\\/:*?"<>|]/g, '_')}.bib`;
  try {
    await ipc.linkZoteroCollection(collection.path, outputPath);
    bibliography.zoteroLibraries = null;
  } catch (error) {
    app.notice = String(error);
  }
}

/**
 * Apply a bibliography finding's fix (S8.8) — the same find-on-this-line edit, through the CRDT
 * and so undoable, that `applyDiagnosticFix` makes for a compile diagnostic. Only a `texLine`
 * jump can carry one. When the line no longer holds the text the fix expects (the file changed
 * since the index was built), nothing is edited and the notice says so.
 */
export async function applyFindingFix(finding: Finding): Promise<boolean> {
  const { fix, jump } = finding;
  if (!fix || jump.kind !== 'texLine') return false;
  if (app.activePath !== jump.file) await openFile(jump.file);
  const doc = manager.get(jump.file);
  if (!doc) return false;
  const applied = doc.applyFix(jump.line, fix);
  if (applied) {
    jumpToLine(jump.line);
  } else {
    app.notice = `Could not find "${fix.find}" on line ${jump.line} of ${jump.file} — nothing was changed.`;
  }
  return applied;
}

/**
 * Unlink a linked `.bib` (S8.7). The backend re-indexes and emits `bibliography:changed`, which is
 * what updates every list showing it; a failure (say, `abstract-tex.toml` not writable) becomes the
 * notice, the same way `linkZoteroCollection` reports one.
 */
export async function unlinkBibFile(path: string): Promise<void> {
  try {
    await ipc.unlinkBibFile(path);
  } catch (error) {
    app.notice = String(error);
  }
}

/**
 * The document's symbol tree, flattened, for whatever first wants one (S4.2's Document map
 * panel, most likely). No UI reads this today; it exists so that loop starts from a request that
 * already works rather than from nothing, the same "plumbing before the visual layer" shape
 * `lsp.ts`'s other three request methods were built in.
 */
export async function lspDocumentSymbols(relativePath: string): Promise<FlatSymbol[]> {
  if (!app.lspReady) return [];
  const absolute = absolutePath(relativePath);
  if (!absolute) return [];
  try {
    const symbols = await lsp.documentSymbols(absolute);
    return flattenSymbols(symbols);
  } catch (error) {
    console.warn('language server:', error);
    return [];
  }
}

/**
 * The language server's diagnostics for one project-relative file, for `Editor.svelte`'s gutter.
 * Empty for a file the server has said nothing about, for a null path, and with no project open.
 *
 * Unlike the compile diagnostics this is *not* restricted to the root file: a
 * `publishDiagnostics` names its own URI, so a dot can be placed on the right tab. `Diagnostic`
 * from the log parser has no file until S5.2, which is why the other effect in `Editor.svelte`
 * still guards on the active tab being the root.
 *
 * `publishVersion` is not read. It exists so the caller can pass `app.lspDiagnosticsVersion` and
 * have a `$derived` genuinely depend on it: the rows live in a plain non-reactive store, and the
 * counter is the only reactive trace of a publish. Taking it as an argument beats a bare
 * `app.lspDiagnosticsVersion;` statement at the call site, which reads like dead code and
 * invites a later reader to delete the subscription along with it.
 */
export function lspDiagnosticsFor(relativePath: string | null, publishVersion?: number): EditorDiagnostic[] {
  void publishVersion;
  if (relativePath === null) return [];
  const absolute = absolutePath(relativePath);
  if (!absolute) return [];
  return lspDiagnostics.forPath(absolute);
}

/** Ask Rust to start TexLab for the open project. Never throws: a missing language server is a
 * degraded mode, not a failure to open the folder. */
async function startLanguageServer(): Promise<void> {
  app.lspReady = false;
  app.lspMessage = null;
  lsp.reset();
  clearLspDiagnostics();
  try {
    await ipc.lspStart();
    app.lspReady = true;
  } catch (error) {
    app.lspMessage = String(error);
  }
}

/** Empty the diagnostic store and tell the gutter effect to redraw. Both halves are needed: the
 * store holds the rows, the counter is what any `$effect` reading them is subscribed to. */
function clearLspDiagnostics(): void {
  lspDiagnostics.clear();
  app.lspDiagnosticsVersion += 1;
}

/** Everything TexLab says without being asked.
 *
 * The lifecycle cases and `publishDiagnostics` (S3.3b). Completion is a request, not a
 * notification, and hover is S3.3c; every other notification method keeps today's silence. */
function handleLspEvent(event: LspEvent): void {
  switch (event.kind) {
    case 'restarted':
      // A fresh process has never heard of our open files, so every one goes back at version 1.
      // Without this the editor and the server disagree about every document from here on, and
      // completion silently answers from stale text.
      app.lspReady = true;
      app.lspMessage = null;
      // Before the resync, not after: the old process's diagnostics describe text the new one
      // has never seen, and the new one will republish for every file as it re-parses them.
      clearLspDiagnostics();
      void lsp.resync().catch((error) => console.warn('language server resync:', error));
      break;
    case 'stopped':
      app.lspReady = false;
      app.lspMessage = event.message;
      lsp.reset();
      // A dead server's opinions must not outlive it: without this, dots for problems the author
      // has since fixed would sit in the gutter with nothing left alive to withdraw them.
      clearLspDiagnostics();
      break;
    case 'notification':
      if (event.method === 'textDocument/publishDiagnostics') {
        // `params` is `unknown` here — it crossed the Tauri event boundary as JSON. Narrowing
        // rather than casting means a malformed payload is dropped silently instead of keying
        // the store under `undefined` (`lsp-protocol.ts`).
        if (isPublishDiagnosticsParams(event.params)) {
          lspDiagnostics.publish(event.params);
          app.lspDiagnosticsVersion += 1;
        }
      }
      // Every other method stays ignored rather than logged: TexLab's progress notifications
      // arrive on every keystroke burst and would drown the console.
      break;
    case 'request':
      // S3.3c routes these.
      break;
  }
}

let jumpNonce = 0;
let treeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let outlineRefreshTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Rescan the active file for its Document map (S4.2) and, if the language server is answering,
 * merge in its `documentSymbol` structure (`mergeOutline`'s doc comment says why symbols win over
 * the scan on a shared line). No project or no active tab clears the panel rather than leaving
 * a stale outline pointing at a file that is no longer open.
 *
 * `path` is captured before the `await` and checked again after it, the same guard
 * `Editor.svelte`'s per-tab closures use for exactly this reason: a tab switch that lands while
 * `lspDocumentSymbols` is in flight must not paint the new tab with the old tab's structure.
 */
export async function refreshOutline(): Promise<void> {
  const path = app.activePath;
  const doc = app.activeDoc;
  if (!path || !doc) {
    app.outline = [];
    return;
  }
  const scanned = scanOutline(doc.text());
  if (!app.lspReady) {
    app.outline = scanned;
    return;
  }
  const epoch = projectEpoch;
  // The server hears of text when it is saved, which is later than this: its lines and the scan's would
  // not be the same, and every heading below an added line would be listed twice. Text it has is not sent.
  const absolute = absolutePath(path);
  if (absolute) {
    await lsp.didChange(absolute, doc.text()).catch((error) => console.warn('language server:', error));
  }
  const symbols = await lspDocumentSymbols(path);
  if (app.activePath !== path) return; // a different tab is active now; that call's own refresh owns this
  // The same path in another project is not the same tab: two projects both have a `main.tex` (R6.6).
  if (epoch !== projectEpoch) return;
  app.outline = mergeOutline(scanned, symbols);
}

/** Coalesce the flood of `onTextChange` calls a busy keystroke burst produces into one rescan
 * ~250 ms after typing stops. Rescanning and asking the language server on every keystroke would
 * put this on the same path as the <16 ms keystroke budget in DESIGN.md §2 — the whole reason
 * `onTextChange` exists as a separate hook from the save debounce is that this one has to be
 * shorter than a save, not that it can skip debouncing altogether. */
function scheduleOutlineRefresh(): void {
  if (outlineRefreshTimer) clearTimeout(outlineRefreshTimer);
  outlineRefreshTimer = setTimeout(() => {
    outlineRefreshTimer = null;
    void refreshOutline();
  }, 250);
}

/** A Document map row was activated: move the cursor to it. The panel does not know what a line
 * request looks like — `jumpToLine` already does, from `jumpToDiagnostic` and go-to-definition. */
export function goToOutlineItem(item: OutlineItem): void {
  jumpToLine(item.line);
}

// ---------------------------------------------------------------------------------------------
// S10.3a: the Source Control view's actions.
// ---------------------------------------------------------------------------------------------

/** Bring a pane to the front (S17.13). Nothing is seen of it where there is room for all three. */
export function showPane(pane: Pane): void {
  const comesIntoSight = folded() && app.pane !== pane;
  app.pane = pane;
  // What had the focus may be out of sight now, and what is typed next would go nowhere.
  if (comesIntoSight && pane === 'write') app.editorFocusRequest += 1;
}

/** Which view the left pane shows. The activity bar and the command palette both call this. */
export function showActivityView(view: ActivityView): void {
  app.activityView = view;
  showPane('files');
  if (view === 'assistant') void openAssistantSettings();
  // S11.6: the Snapshots section is read fresh whenever the view comes up; nothing polls.
  if (view === 'source-control') void refreshSnapshots();
  if (view === 'comments') void refreshComments();
}

// ---------------------------------------------------------------------------------------------
// S12.1b: the assistant's settings. Nothing here sends anything except `testAssistant`, and that
// only when called from the button; opening the view, saving and switching on make no request.
// ---------------------------------------------------------------------------------------------

function say(message: string | null, isError = false): void {
  assistant.message = message;
  assistant.messageIsError = isError;
}

/** Read the settings for the open project. With no project there is nothing to switch on, so the
 * status is dropped and no entry point anywhere can appear. */
export async function refreshAssistant(includeKey = false): Promise<void> {
  if (!app.project) {
    assistant.status = null;
    return;
  }
  try {
    // `includeKey` only from the settings view: the OS keychain can ask for a password, so opening a
    // project the assistant is off for must not touch it (review finding R5.9).
    assistant.status = await ipc.assistantStatus(includeKey);
  } catch (error) {
    assistant.status = null;
    say(String(error), true);
  }
}

/** The view just opened, or the project changed: form back to what is saved, last message gone. */
export async function openAssistantSettings(): Promise<void> {
  say(null);
  await refreshAssistant(true);
  resetForm();
}

export async function saveAssistantSettings(): Promise<void> {
  const provider = providerFromForm(assistant.form);
  if (typeof provider === 'string') {
    say(provider, true);
    return;
  }
  assistant.busy = true;
  try {
    await ipc.assistantSaveProvider(provider, assistant.keyInput.trim() || null);
    assistant.keyInput = ''; // sent; nothing here keeps it
    say('Saved.');
    await refreshAssistant(true);
  } catch (error) {
    say(String(error), true);
  } finally {
    assistant.busy = false;
  }
}

export async function forgetAssistantKey(): Promise<void> {
  try {
    await ipc.assistantClearKey();
    say('The key was removed from this computer’s keychain.');
    await refreshAssistant(true);
  } catch (error) {
    say(String(error), true);
  }
}

export async function setAssistantEnabled(enabled: boolean): Promise<void> {
  try {
    await ipc.assistantSetEnabled(enabled);
    say(null);
    await refreshAssistant(true);
  } catch (error) {
    say(String(error), true);
  }
}

/** *Test the connection*: the one place the settings send a request, and only on this click. */
export async function testAssistant(): Promise<void> {
  assistant.busy = true;
  say('Asking…');
  try {
    say(await ipc.assistantTest());
  } catch (error) {
    say(String(error), true);
  } finally {
    assistant.busy = false;
  }
}

// ---------------------------------------------------------------------------------------------
// S12.3b: asking the assistant to rewrite the selection, reviewing the changes, applying some.
// ---------------------------------------------------------------------------------------------

/** The menu entry for an action, which is also what the review's title says. */
export function assistantActionLabel(action: AssistantAction): string {
  switch (action.kind) {
    case 'tighten':
      return 'Tighten';
    case 'clarify':
      return 'Clarify';
    case 'matchVoice':
      return 'Match the voice of the document';
    case 'translate':
      return `Translate to ${action.language}`;
  }
}

/** The editor's report of where the author's selection is, filed under the file it was made in
 * (R7.1). An empty selection is no selection. */
export function reportSelection(path: string, from: number, to: number): void {
  assistant.selection = from === to ? null : { path, from, to };
}

/** The selection, if it was made in the file now being edited. A report from the editor outlives
 * the tab it came from until the next view reports, so offsets filed under another file are
 * offsets into someone else's text (R7.1): treated as no selection. */
function selectionInActiveFile(): { from: number; to: number } | null {
  const selection = assistant.selection;
  return selection !== null && selection.path === app.activePath ? selection : null;
}

/**
 * Ask the model to rewrite what is selected. Does nothing unless the assistant is ready (the entry
 * points are absent otherwise, and Rust refuses again), and sends only the selection: not the file,
 * not the project. By default the exact request is shown first and sent on a click (S13.3). The
 * answer opens the review; nothing touches the buffer until *Apply*.
 */
export async function askAssistant(action: AssistantAction): Promise<void> {
  if (!assistant.ready || assistant.asking) return;
  const doc = app.activeDoc;
  const selection = selectionInActiveFile();
  const path = app.activePath;
  if (!doc || !path || !selection) {
    app.notice = 'Select some text first, then choose an assistant action.';
    return;
  }
  const original = doc.text().slice(selection.from, selection.to);
  if (!original.trim()) {
    app.notice = 'Select some text first, then choose an assistant action.';
    return;
  }
  app.notice = null;
  assistant.asking = true;
  try {
    // Building the request sends nothing; Rust answers with exactly what it would carry.
    const prepared = await ipc.assistantPrepare(action, original);
    const request: PreparedState = {
      id: prepared.id,
      kind: 'rewrite',
      rawMessage: null,
      path,
      from: selection.from,
      actionLabel: assistantActionLabel(action),
      payload: prepared.payload,
      forced: prepared.forced,
      sending: false,
    };
    if (prepared.inspectFirst) {
      assistant.prepared = request; // stop here: the dialog shows it, and Send is a click
    } else {
      await sendPrepared(request);
    }
  } catch (error) {
    app.notice = String(error);
  } finally {
    assistant.asking = false;
  }
}

/** Send the request the person has looked at (or chose not to look at), and open the review of the
 * answer. The only caller of `assistantSend` and `assistantSendExplain`. */
export async function sendPrepared(request: PreparedState | null = assistant.prepared): Promise<void> {
  if (!request || request.sending) return;
  // The dialog says "Sending…" only if it is up; with the inspector off there is no dialog to show.
  if (assistant.prepared?.id === request.id) assistant.prepared = { ...request, sending: true };
  assistant.asking = true;
  try {
    if (request.kind === 'explain' && request.rawMessage !== null) {
      const text = await ipc.assistantSendExplain(request.id);
      assistant.answers = { ...assistant.answers, [request.rawMessage]: { text, remembered: false } };
    } else {
      const proposal = await ipc.assistantSend(request.id);
      assistant.review = reviewFrom(proposal, request.path, request.from, request.actionLabel);
    }
  } catch (error) {
    app.notice = String(error);
  } finally {
    assistant.prepared = null;
    assistant.asking = false;
    if (request.kind === 'explain') assistant.explaining = null;
  }
}

/**
 * S13.2: ask the assistant what a build error means, for an error no rule in the catalog explains.
 * Never automatic: this builds the request from that error's own log lines and stops at the
 * payload dialog, which is shown every time. A problem met before is answered from memory, with
 * nothing sent.
 */
export async function explainWithAssistant(diagnostic: Diagnostic): Promise<void> {
  if (!assistant.ready || diagnostic.rule !== null || diagnostic.severity !== 'error') return;
  if (assistant.explaining !== null || assistant.asking) return;
  assistant.explaining = diagnostic.rawMessage;
  try {
    const result = await ipc.assistantPrepareExplain(diagnostic.rawMessage);
    if (result.cachedAnswer !== null) {
      assistant.answers = { ...assistant.answers, [diagnostic.rawMessage]: { text: result.cachedAnswer, remembered: true } };
      assistant.explaining = null;
    } else if (result.prepared) {
      assistant.prepared = {
        id: result.prepared.id,
        kind: 'explain',
        rawMessage: diagnostic.rawMessage,
        path: '',
        from: 0,
        actionLabel: 'Explain this error',
        payload: result.prepared.payload,
        forced: true,
        sending: false,
      };
    } else {
      assistant.explaining = null;
    }
  } catch (error) {
    app.notice = String(error);
    assistant.explaining = null;
  }
}

/** Close the payload dialog without sending. Nothing has left the machine. */
export function cancelPrepared(): void {
  const request = assistant.prepared;
  if (!request || request.sending) return;
  assistant.prepared = null;
  assistant.explaining = null;
  void ipc.assistantCancelPrepared(request.id).catch(() => {});
}

/** Show each request before it is sent, or stop. Per machine. */
export async function setAssistantInspectFirst(inspectFirst: boolean): Promise<void> {
  try {
    await ipc.assistantSetInspectFirst(inspectFirst);
    say(null);
    await refreshAssistant(true);
  } catch (error) {
    say(String(error), true);
  }
}

/** The palette's assistant entries — absent unless the assistant is ready (a provider, a key where
 * one is needed, and this project switched on), never greyed. Each acts on the current selection. */
export function assistantPaletteCommands(): Command[] {
  if (!assistant.ready) return [];
  const languages = ['English', 'German', 'French', 'Spanish', 'Portuguese'];
  const actions: AssistantAction[] = [
    { kind: 'tighten' },
    { kind: 'clarify' },
    { kind: 'matchVoice' },
    ...languages.map((language): AssistantAction => ({ kind: 'translate', language })),
  ];
  return actions.map((action) => ({
    id: `assistant:${action.kind}${action.kind === 'translate' ? `:${action.language}` : ''}`,
    // The one action that sends more than the selection says so before it is chosen.
    title: `Assistant: ${assistantActionLabel(action)} (${action.kind === 'matchVoice' ? 'sends the whole document' : 'selection'})`,
    category: 'action',
    run: () => void askAssistant(action),
  }));
}

/** Accept or leave one change. A change the guard refused cannot be turned on. */
export function toggleReviewHunk(index: number): void {
  const review = assistant.review;
  if (!review) return;
  assistant.review = { ...review, choices: toggled(review.hunks, review.choices, index), error: null };
}

/** Close the review and forget the suggestion on both sides. Nothing was written. */
export function closeReview(): void {
  const review = assistant.review;
  assistant.review = null;
  if (review) void ipc.assistantDiscard(review.id).catch(() => {});
}

/** Put the accepted changes in the buffer, as one undoable edit. The text comes from Rust, which has
 * checked it against the citation guard; a refusal is shown as the guard's sentences and nothing is
 * written. If the selection's text has changed since it was sent, nothing is written either. */
export async function applyReview(): Promise<void> {
  const review = assistant.review;
  if (!review || review.applying) return;
  // The Apply button is disabled with nothing accepted, but Ctrl Enter in the dialog reaches here
  // too, and writing the selection back as itself is an edit that changes nothing (R7.3).
  if (counts(review.hunks, review.choices).accepted === 0) return;
  assistant.review = { ...review, applying: true, error: null };
  try {
    const text = await ipc.assistantApply(review.id, review.choices);
    const doc = app.activePath === review.path ? app.activeDoc : null;
    const to = review.from + review.original.length;
    if (!doc || !doc.replaceRange(review.from, to, text, review.original)) {
      assistant.review = {
        ...review,
        applying: false,
        error: 'The text changed while the assistant was thinking, so nothing was applied. Ask again.',
      };
      return;
    }
    assistant.review = null;
    void ipc.assistantDiscard(review.id).catch(() => {});
  } catch (error) {
    assistant.review = { ...review, applying: false, error: String(error) };
  }
}

/** Pending coalesced status refresh, if any. See `scheduleGitRefresh`. */
let gitRefreshTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Ask again, once, ~120 ms after the last thing that changed the answer.
 *
 * Rust already emits at most one `git:status-changed` per debounce window of the *watcher*, but
 * our own writes are invisible to the watcher and are announced per file (`commands.rs`), and a
 * build saves every open tab: a six-tab project would otherwise read the whole status six times
 * for one answer. Short enough that the panel still moves while the author is looking at it.
 */
function scheduleGitRefresh(): void {
  if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
  gitRefreshTimer = setTimeout(() => {
    gitRefreshTimer = null;
    void refreshGitStatus();
  }, 120);
}

/**
 * Read the three lists as they stand.
 *
 * A `null` answer is not a failure: it is a project nobody has run `git init` in, which the view
 * says in a sentence (and S10.5 offers to fix). A thrown error is one worth showing — a
 * repository Git itself cannot read — but it never becomes a notice: a Source Control view that
 * cannot answer stops nobody from writing (DESIGN.md §2, commitment 6).
 */
export async function refreshGitStatus(): Promise<void> {
  if (!app.project) {
    git.isRepository = false;
    git.status = NO_CHANGES;
    git.largeFiles = [];
    return;
  }
  try {
    const status = await ipc.gitStatus();
    git.isRepository = status !== null;
    git.status = status ?? NO_CHANGES;
    // Only the read's own slot: a verb's refusal is not stale news just because the status was
    // read successfully a moment later (`git.svelte.ts` on why there are two).
    git.readError = null;
  } catch (error) {
    git.isRepository = false;
    git.status = NO_CHANGES;
    git.readError = String(error);
  }
  if (!git.isRepository) {
    git.branch = null;
    git.commits = [];
    git.mayHaveMore = false;
    git.prose = null;
    git.ourFolderIsIgnored = null;
    git.originUrl = null;
    git.largeFiles = [];
    graphBuiltFrom = null;
    return;
  }
  // S10.5a: whether this repository has a line for our folder. Cheap (libgit2 answers from the
  // ignore rules it has already parsed) and it only changes when someone edits `.gitignore`,
  // which is a file change — so it rides along with the refresh rather than having its own.
  git.ourFolderIsIgnored = await ipc.gitOurFolderIsIgnored().catch(() => null);
  // S10.5b: and whether it has a remote, which is what decides whether publishing is on offer.
  git.originUrl = await ipc.gitOriginUrl().catch(() => null);
  // S11.3c: large-file candidates for the LFS banner — a few `stat`s and attribute lookups over
  // paths `status` already named, cheap enough to ride along with every other per-refresh read.
  git.largeFiles = (await ipc.gitLargeFiles().catch(() => null)) ?? [];
  // Three questions, one refresh (S10.3b). The lists, the branch line and the graph would
  // otherwise be able to describe two different moments.
  git.branch = await ipc.gitBranch().catch(() => null);
  // S10.3c: the numbers behind the suggested message. A diff of the working tree, so its cost is
  // proportional to what changed — unlike the graph below.
  git.prose = await ipc.gitProseSummary().catch(() => null);
  if (git.messageIsSuggested) git.message = suggestedMessage(git.prose);
  // And the graph only if the *history* moved. A page of it carries a word count per row and
  // costs around 100 ms to build (measured in the crate's `tests/against_real_git.rs`); a save
  // changes what `git status` says and not one row of the history, so re-reading it on every
  // save would be a tenth of a second of work per keystroke burst for an identical answer.
  if (git.branch?.head !== graphBuiltFrom) await refreshGitGraph();
}

/** The commit `HEAD` pointed at when the graph on screen was built, or `null` for "no graph
 * yet". Not in `git` because nothing renders it: it is this module's bookkeeping. */
let graphBuiltFrom: string | null = null;

/**
 * Re-read the history the author already has on screen.
 *
 * As many rows as are showing, not one page: someone who pressed *Show more* twice and then
 * saved a file should not find the graph collapsed back to its first page. `mayHaveMore` is set
 * from whether the page came back full, which is the only honest reason to offer the button —
 * a short page means the history ended.
 */
async function refreshGitGraph(): Promise<void> {
  const wanted = Math.max(GRAPH_PAGE, git.commits.length);
  try {
    const rows = await ipc.gitLog(0, wanted);
    git.commits = rows;
    git.mayHaveMore = rows.length === wanted;
    graphBuiltFrom = git.branch?.head ?? null;
  } catch (error) {
    git.commits = [];
    git.mayHaveMore = false;
    graphBuiltFrom = null;
    git.readError = String(error);
  }
}

// ---- The side-by-side view of a Changes row (S11.7, design interview B8) -----------------------

/** Open a row. A `.tex` or `.bib` row shows what *Stage* (or the next commit) would change, side by
 * side; anything else opens as it always has — the file itself, and nothing for a deleted one.
 *
 * A *conflicted* row opens the file whatever its kind (R6.24): there is no "before staging" side to
 * show, its text is the merge's markers, and opening it is what brings up the conflict view, which
 * shows two paragraphs and a choice and never a `<<<<<<<` line (S11.2b, DESIGN.md §5.7). */
export async function openChangeRow(path: string, staged: boolean, deleted: boolean, conflicted = false): Promise<void> {
  if (conflicted || !isDiffable(path)) {
    if (!deleted) await openFile(path);
    return;
  }
  diffView.open = { path, staged, deleted };
  diffView.sides = null;
  diffView.error = null;
  try {
    const sides = await ipc.gitDiffSides(path, staged);
    // Another row was opened while this one loaded: its answer is the one to show.
    if (diffView.open?.path === path && diffView.open.staged === staged) diffView.sides = sides;
  } catch (error) {
    if (diffView.open?.path === path && diffView.open.staged === staged) diffView.error = String(error);
  }
}

export function closeDiff(): void {
  diffView.open = null;
  diffView.sides = null;
  diffView.error = null;
}

/** *Open file* in the view: the way to edit, since the view itself is read-only. */
export async function openDiffedFile(): Promise<void> {
  const open = diffView.open;
  if (!open || open.deleted) return;
  closeDiff();
  await openFile(open.path);
}

// ---- Snapshots (S11.6, design interview B3) -----------------------------------------------------

/** Ask for the newest snapshots. A failure is a sentence in the section, never a notice: the safety
 * net is never the loudest thing on screen. */
export async function refreshSnapshots(): Promise<void> {
  if (!app.project) {
    snapshots.rows = null;
    return;
  }
  try {
    snapshots.rows = await ipc.snapshotList(SNAPSHOT_PAGE);
    snapshots.listError = null;
  } catch (error) {
    snapshots.listError = String(error);
  }
}

/** Open one snapshot in the viewer: its text files, and the project's root file first. */
export async function openSnapshot(row: SnapshotRow): Promise<void> {
  snapshots.selected = row;
  snapshots.files = [];
  snapshots.filePath = null;
  snapshots.text = null;
  snapshots.viewError = null;
  snapshots.restored = null;
  try {
    const files = await ipc.snapshotFiles(row.id);
    if (snapshots.selected !== row) return; // another snapshot was opened while this one loaded
    snapshots.files = files;
    const first = defaultFile(files, app.project?.rootFile ?? null);
    if (first) await showSnapshotFile(first);
  } catch (error) {
    if (snapshots.selected === row) snapshots.viewError = String(error);
  }
}

/** Show one file of the open snapshot, read-only. */
export async function showSnapshotFile(path: string): Promise<void> {
  const row = snapshots.selected;
  if (!row) return;
  snapshots.filePath = path;
  snapshots.text = null;
  snapshots.viewError = null;
  snapshots.restored = null;
  try {
    const text = await ipc.snapshotRead(row.id, path);
    if (snapshots.selected === row && snapshots.filePath === path) snapshots.text = text;
  } catch (error) {
    if (snapshots.selected === row && snapshots.filePath === path) snapshots.viewError = String(error);
  }
}

export function closeSnapshot(): void {
  snapshots.selected = null;
}

/** *Restore this file*: put it back as it was. Rust keeps the version it replaces as a snapshot
 * first, so the sentence can say so truthfully and the author can undo it from the same list. An
 * open tab hears about the change from the watcher, as after `git checkout`. */
export async function restoreSnapshotFile(): Promise<void> {
  const row = snapshots.selected;
  const path = snapshots.filePath;
  // Not before the text is on screen: nobody restores a version they have not been shown.
  if (!row || !path || snapshots.text === null || snapshots.restoring) return;
  snapshots.restoring = true;
  snapshots.viewError = null;
  try {
    await manager.whenWritten();
    await ipc.snapshotRestore(row.id, path);
    snapshots.restored = `Restored ${path}. The version it replaced is kept in this list.`;
    await refreshSnapshots();
  } catch (error) {
    snapshots.viewError = String(error);
  } finally {
    snapshots.restoring = false;
  }
}

/** The palette's *Recover an earlier version…*: the Snapshots section, freshly read. */
export function showSnapshots(): void {
  showActivityView('source-control');
}

// ---- Cloning a repository (S11.5b, design interview B2) ----------------------------------------

/** Open the Clone window. Lists the account's repositories when somebody is signed in; the URL
 * field works with no account at all (rule 6: the account list is a convenience, never a gate). */
export function showCloneWindow(): void {
  clone.visible = true;
  clone.error = null;
  if (github.account) void loadCloneList();
}

/** *Cancel* of a download under way too, though it cannot be stopped: what arrives is not opened. */
export function closeCloneWindow(): void {
  clone.visible = false;
  cloneIsGivenUp = true;
}

let cloneIsGivenUp = false;

/** Ask GitHub what the account can clone. A rejected sign-in is forgotten by Rust; asking for the
 * account again is how the window learns that, so it offers sign-in rather than an empty list. */
export async function loadCloneList(): Promise<void> {
  if (clone.listing) return;
  clone.listing = true;
  clone.listError = null;
  try {
    clone.repositories = await ipc.githubListRepositories();
  } catch (error) {
    clone.repositories = null;
    clone.listError = String(error);
    void refreshGitHubAccount();
  } finally {
    clone.listing = false;
  }
}

/** Choosing a row only fills in the address: the author can still change the folder's name, and
 * cloning is its own deliberate press. */
export function chooseRepositoryToClone(repository: GitHubRepository): void {
  clone.url = repository.cloneUrl;
  clone.folderName = '';
  clone.error = null;
}

/** *Clone*: pick the folder to put it in, download, and open the result like any project. Nothing
 * is touched if the author cancels the picker; a failure is a sentence in the window and leaves no
 * half-made folder (`abstract_tex_git::clone`). */
export async function cloneRepository(): Promise<void> {
  if (clone.cloning || clone.url.trim() === '') return;
  clone.error = null;
  cloneIsGivenUp = false;
  try {
    // Asked before the download, for the same reason as in `createProject` (R6.9).
    const staying = await whyNotToLeaveProject();
    if (staying !== null) {
      clone.error = staying;
      return;
    }
    if (cloneIsGivenUp) return buildWhatChanged();
    const parent = await ipc.pickParentFolder();
    if (!parent || cloneIsGivenUp) return buildWhatChanged();
    clone.cloning = true;
    const folderName = clone.folderName.trim();
    const folder = await ipc.gitClone(clone.url.trim(), parent, folderName === '' ? null : folderName);
    clone.url = '';
    clone.folderName = '';
    if (cloneIsGivenUp) {
      await tellOfClone(words.cloneCancelled(folder));
    } else if (app.opening !== null) {
      clone.visible = false;
      await tellOfClone(words.cloneNotOpened(folder));
    } else {
      clone.visible = false;
      await openFolder(folder);
    }
  } catch (error) {
    if (cloneIsGivenUp) await tellOfClone(words.cloneFailed(String(error)));
    else {
      clone.error = String(error);
      buildWhatChanged();
    }
  } finally {
    clone.cloning = false;
  }
}

/** What became of a download nobody is waiting for any more. Said once no document is being opened: one
 * that opens takes down what was said of the one before. */
async function tellOfClone(sentence: string): Promise<void> {
  await lastOpening;
  if (clone.visible) clone.error = sentence;
  else tell(sentence);
  buildWhatChanged();
}

// ---- Live co-editing (S14.2c, DESIGN.md §5.6/§10, design-interview.md F6) ----------------------
//
// At most one `LiveSession` per open path, held outside `app`/`live` because a session is a
// plain, non-reactive object with its own socket and listeners — the same reason `app.docs` holds
// `OpenDocument`s rather than copying their fields in. `attachLiveSession` mirrors a session's own
// callbacks into `live`'s reactive maps, keyed by path like `app.dirtyPaths`.

const liveSessions = new Map<string, LiveSession>();
/** Share's own invite text, kept only so reopening the window after closing it shows the same
 * invite rather than generating — and so breaking — a second one for a session already running. */
const liveInviteText = new Map<string, string>();

/** The awareness `Editor.svelte` passes into `createEditor` for whichever document is open —
 * `null` when it has no live session, which is `yCollab`'s own "nobody else is here" state. */
export function liveAwarenessFor(path: string) {
  return liveSessions.get(path)?.awareness.awareness ?? null;
}

function currentPresence(): LocalPresence {
  const typed = live.displayName.trim();
  const name = typed === '' ? `Anonymous ${Math.floor(Math.random() * 100)}` : typed;
  const { color, light } = randomPresenceColor();
  return { name, color, colorLight: light };
}

function attachLiveSession(path: string, session: LiveSession): void {
  liveSessions.set(path, session);
  setLiveStatus(path, session.status, null);
  session.onStatusChange = (status, error) => setLiveStatus(path, status, error);
  session.onPeersChange = (peers) => setLivePeers(path, peers);
}

function setLiveStatus(path: string, status: LiveStatus, error: string | null): void {
  const nextStatus = new Map(live.status);
  nextStatus.set(path, status);
  live.status = nextStatus;
  const nextError = new Map(live.error);
  nextError.set(path, error);
  live.error = nextError;
}

function setLivePeers(path: string, peers: LocalPresence[]): void {
  const next = new Map(live.peers);
  next.set(path, peers);
  live.peers = next;
}

/** Ends whatever session `path` has, if any. Safe to call for a path with none — `closeTab` and
 * `closeAllDocuments` both call this unconditionally rather than checking first. */
export function leaveLiveSession(path: string): void {
  const session = liveSessions.get(path);
  if (!session) return;
  // Detach first: `destroy` reports `closed` a moment later, and that report would put a status
  // back for a path whose session this function is about to remove.
  session.onStatusChange = undefined;
  session.onPeersChange = undefined;
  void session.destroy(); // finishes the goodbye broadcast in the background; nothing here waits on it
  liveSessions.delete(path);
  liveInviteText.delete(path);
  const nextStatus = new Map(live.status);
  nextStatus.delete(path);
  live.status = nextStatus;
  const nextError = new Map(live.error);
  nextError.delete(path);
  live.error = nextError;
  const nextPeers = new Map(live.peers);
  nextPeers.delete(path);
  live.peers = nextPeers;
}

/**
 * *Leave* from the status bar, and closing a tab: end the session, then — if the shared file has
 * changes Git has not recorded — offer to commit it (S15.2, design question answered "offer, one
 * click"). Nothing is committed until the card's button is pressed; ignoring the card leaves an
 * ordinary uncommitted change, exactly as if the session had never happened.
 *
 * The file is saved first: a session's last words are often still in the editor's debounce.
 */
export async function leaveAndOfferCommit(path: string): Promise<void> {
  const peerNames = (live.peers.get(path) ?? []).map((peer) => peer.name);
  const hadSession = liveSessions.has(path);
  await manager.get(path)?.save();
  leaveLiveSession(path);
  if (!hadSession || !app.project) return;
  await refreshGitStatus();
  if (!git.isRepository) return;
  const changed = [...git.status.staged, ...git.status.unstaged].some((change) => change.path === path);
  if (!changed) return;
  live.commitOffer = { path, message: sessionCommitMessage(peerNames, new Date()), error: null, committing: false };
}

export async function acceptCommitOffer(): Promise<void> {
  const offer = live.commitOffer;
  if (!offer || offer.committing || offer.message.trim() === '') return;
  live.commitOffer = { ...offer, committing: true, error: null };
  try {
    await ipc.gitCommitFile(offer.path, offer.message);
    live.commitOffer = null;
    await refreshGitStatus();
  } catch (error) {
    live.commitOffer = { ...offer, committing: false, error: String(error) };
  }
}

export function dismissCommitOffer(): void {
  live.commitOffer = null;
}

/** Open the Share window for the active document. */
export function showShareWindow(): void {
  if (!app.activePath) {
    app.notice = 'Open a file first — a live session shares the file in the active tab.';
    return;
  }
  live.shareVisible = true;
  live.shareError = null;
  live.shareInvite = liveInviteText.get(app.activePath) ?? null;
}

export function closeShareWindow(): void {
  live.shareVisible = false;
}

/** *Create invite*: a fresh room and key for the active document, connected to immediately —
 * sharing one is pointless until there is a live session the invited peer can actually join. */
export async function startShare(): Promise<void> {
  const path = app.activePath;
  const doc = app.activeDoc;
  if (!path || !doc || live.sharing) return;
  if (live.relayAddress.trim() === '') {
    live.shareError = 'A relay address is needed — host your own (DESIGN.md §10).';
    return;
  }
  live.sharing = true;
  live.shareError = null;
  try {
    const invite = createInvite(live.relayAddress);
    const session = await LiveSession.connect(doc.ydoc, invite, currentPresence());
    attachLiveSession(path, session);
    const text = inviteToText(invite);
    liveInviteText.set(path, text);
    live.shareInvite = text;
  } catch (error) {
    live.shareError = String(error);
  } finally {
    live.sharing = false;
  }
}

/** Open the Join window for the active document. */
export function showJoinWindow(): void {
  if (!app.activePath) {
    app.notice = 'Open a file first — a live session shares the file in the active tab.';
    return;
  }
  live.joinVisible = true;
  live.joinError = null;
  live.joinInviteText = '';
}

export function closeJoinWindow(): void {
  live.joinVisible = false;
}

/** *Join*: parse the pasted invite and connect, replacing any session already open on this
 * document — pasting a new invite is a deliberate choice to join a different room. */
export async function joinSession(): Promise<void> {
  const path = app.activePath;
  const doc = app.activeDoc;
  if (!path || !doc || live.joining) return;
  const invite = parseInvite(live.joinInviteText);
  if (!invite) {
    live.joinError = 'That does not look like an invite — check it was copied in full.';
    return;
  }
  live.joining = true;
  live.joinError = null;
  try {
    // What this tab holds is about to be replaced by the host's copy, and autosave will write that
    // over the file. Keep what is here first; if it cannot be kept, do not join (review finding R5.20).
    const copyPath = await keepCopyBeforeJoin(path, doc.ytext.toString());
    leaveLiveSession(path);
    // Both sides loaded this file from disk independently, so their two `Y.Doc`s share no common
    // history even when the text happens to match byte for byte — Yjs has no way to know "this
    // insert" and "that insert" are the same edit, so a sync with both buffers non-empty
    // concatenates them instead of converging. Clearing first means this buffer's entire content
    // arrives as ordinary remote updates once the session answers back, the same path any later
    // edit takes, so there is exactly one way content gets into a joined document, not two.
    //
    // "First" means after the socket is open and before the first message, not before connecting
    // (review finding R5.20): clearing before knew a session would exist left the author's file
    // empty — and autosaved empty — whenever the relay could not be reached.
    const session = await LiveSession.connect(doc.ydoc, invite, currentPresence(), undefined, () =>
      doc.ytext.delete(0, doc.ytext.length),
    );
    attachLiveSession(path, session);
    live.joinVisible = false;
    live.joinInviteText = '';
    if (copyPath) app.notice = `Joined. What ${path} held before is kept in ${copyPath}.`;
  } catch (error) {
    live.joinError = String(error);
  } finally {
    live.joining = false;
  }
}

/** Write what `path` holds to a file of its own in the project's state folder (invisible in the
 * tree, ignored by Git) and answer where, or `null` for an empty document, which has nothing to
 * lose. A failure is a sentence that says nothing was changed, because the caller stops on it. */
async function keepCopyBeforeJoin(path: string, text: string): Promise<string | null> {
  if (text === '') return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const copyPath = `.abstract-tex/join-backups/${path.replace(/\//g, '-')}.${stamp}`;
  try {
    await ipc.createFile(copyPath);
    await ipc.writeFile(copyPath, text);
  } catch (error) {
    throw new Error(`Could not keep a copy of ${path} before joining (${String(error)}), so nothing was changed.`);
  }
  return copyPath;
}

// ---- Comparing two commits (S11.4d, DESIGN.md §5.7) --------------------------------------------

/** Which request for a comparison is the latest. `compare_revisions` answers at once, but two
 * answers can still cross: only the one whose number is still current is allowed to speak (the
 * card's "take the answer only for the latest request"). */
let comparisonRequest = 0;

/** `compile-diff` events that arrived before the answer said which generation is ours. The engine
 * can start before the command's reply reaches the webview, so `started` and `progress` may come
 * first; they are replayed once the generation is known and dropped if it is not theirs. */
let earlyDiffEvents: CompileEvent[] = [];

function handleDiffEvent(event: CompileEvent): void {
  const view = compare.view;
  if (view.phase === 'building' && view.generation === null) {
    earlyDiffEvents.push(event);
    return;
  }
  const next = foldDiffEvent(view, event, ipc.assetUrl);
  if (next === view) return;
  compare.view = next;
  // A comparison that failed opens the drawer, the way a failed live build does: the sentence and
  // the diff build's own diagnostics are there, labelled as the comparison's (rule 3).
  if (next.phase === 'failed') app.drawerOpen = true;
}

/** The marks have said "these two": ask Rust, show what it answers, and stay silent if a newer
 * request overtook this one. Rust's refusals — no `latexdiff`, no root file in a commit — are
 * sentences, and appear under the Graph toolbar in `compare.refusal` (the card said `git.error`; that
 * slot is drawn at the top of the view, which is scrolled away from the Graph more often than not). */
async function startComparison(from: string, to: string, simpler = false): Promise<void> {
  const mine = ++comparisonRequest;
  earlyDiffEvents = [];
  compare.refusal = null;
  compare.saveError = null;
  compare.rawLog = null;
  compare.view = startedComparison(simpler);
  showPane('pdf');
  try {
    const answer = await ipc.compareRevisions(from, to, simpler);
    if (mine !== comparisonRequest) return;
    switch (answer.status) {
      case 'superseded':
        // Rust says a newer request replaced this one while it exported. That request speaks.
        return;
      case 'ready':
        compare.view = {
          ...NO_COMPARISON,
          phase: 'ready',
          simpler,
          older: answer.older,
          newer: answer.newer,
          pdfUrl: `${ipc.assetUrl(answer.pdfPath)}?v=${answer.older.slice(0, 7)}-${answer.newer.slice(0, 7)}`,
        };
        return;
      case 'building': {
        compare.view = { ...startedComparison(simpler), older: answer.older, newer: answer.newer, generation: answer.generation };
        const replay = earlyDiffEvents;
        earlyDiffEvents = [];
        for (const event of replay) handleDiffEvent(event);
        return;
      }
    }
  } catch (error) {
    if (mine !== comparisonRequest) return;
    // Nothing was written and nothing is building: back to the live PDF, marks cleared so the
    // author can simply try again after installing what the sentence names.
    compare.view = NO_COMPARISON;
    compare.marks = NO_MARKS;
    compare.refusal = String(error);
    showPane('files'); // it is said under the Graph
  }
}

/**
 * *Try again with simpler markup* (A7): the same pair, asked for again with `latexdiff`'s simpler
 * switches. `latexdiff` marks up maths, tables and citations in ways that break some documents,
 * and this is the one-click answer to a comparison that failed to compile. Only once: a simpler
 * comparison that fails too has nothing simpler left, and the button is not drawn for it.
 */
export async function retryComparisonWithSimplerMarkup(): Promise<void> {
  const view = compare.view;
  if (view.phase !== 'failed' || !view.retryable || !view.older || !view.newer) return;
  await startComparison(view.older, view.newer, true);
}

/** A click or `Enter` on a Graph row (design interview A10). */
export function markGraphRow(id: string): void {
  const step = markRow(compare.marks, id);
  compare.marks = step.marks;
  // Marking anything new while a comparison shows leaves it: the banner described the old pair.
  if (step.compare) {
    void startComparison(step.compare[0], step.compare[1]);
  } else if (compare.mode) {
    leaveComparisonKeepingMarks();
  }
}

function leaveComparisonKeepingMarks(): void {
  // Bumping the request number makes any answer still on its way to be ignored. A comparison still
  // being built is also told to stop, so a thirty-second compile nobody will look at does not
  // run to the end; one that has already finished has nothing left to stop.
  const stillBuilding = compare.view.phase === 'building';
  comparisonRequest++;
  earlyDiffEvents = [];
  compare.view = NO_COMPARISON;
  compare.saveError = null;
  compare.rawLog = null;
  if (stillBuilding) ipc.cancelComparison().catch(() => {});
}

/** The drawer's "Raw output" on a failed comparison: the comparison's own `main.log`, which is
 * what the engine's last few stderr lines are only a tail of. Falls back to nothing, and the
 * drawer then shows the stderr it already has. */
export async function loadComparisonLog(): Promise<void> {
  const mine = comparisonRequest;
  try {
    const log = await ipc.readComparisonLog();
    if (mine === comparisonRequest) compare.rawLog = log;
  } catch {
    // The stderr the failed event carried is still on screen; a missing log adds nothing to say.
  }
}

/** *Back to live PDF*, the toolbar's ×, and `Esc`: leave diff mode and clear the marks (A6). */
export function clearComparison(): void {
  leaveComparisonKeepingMarks();
  compare.marks = NO_MARKS;
  compare.refusal = null;
}

/** The palette's *Compare with previous commit*: `HEAD~1` → `HEAD`, in one keystroke (A10). */
export function compareWithPreviousCommit(): void {
  const [newest, previous] = git.commits;
  if (!newest || !previous) {
    compare.refusal = 'There is no earlier commit to compare with yet.';
    showActivityView('source-control');
    return;
  }
  compare.refusal = null;
  compare.marks = { from: previous.id, to: newest.id };
  showActivityView('source-control');
  void startComparison(previous.id, newest.id);
}

/** *Save as…* in the banner (A9): the author picks the place, Rust copies the PDF there. */
export async function saveComparisonAs(): Promise<void> {
  const { older, newer } = compare.view;
  if (compare.view.phase !== 'ready') return;
  compare.saveError = null;
  try {
    const destination = await ipc.pickSavePath('Save the comparison as a PDF', `comparison-${older.slice(0, 7)}-${newer.slice(0, 7)}.pdf`);
    if (!destination) return;
    await ipc.saveComparisonPdf(older, newer, destination, compare.view.simpler);
  } catch (error) {
    compare.saveError = String(error);
  }
}

/** The banner's sentence: `Comparing a1b2c3d (3 days ago) → e4f5a6b (today)`. Falls back to the
 * bare short ids for a commit the loaded page of the Graph does not hold. */
export function comparisonTitle(now: number): string {
  const label = (id: string) => {
    if (id === WORKING_COPY) return 'your working copy';
    const row = git.commits.find((candidate) => candidate.id === id);
    return describeEnd(row?.shortId ?? id.slice(0, 7), row ? relativeTime(row.time, now) : null);
  };
  const pair = `Comparing ${label(compare.view.older)} → ${label(compare.view.newer)}`;
  // A diff made with less markup is coarser; the banner says so, so no underline is read as no change.
  return compare.view.simpler ? `${pair}, with simpler markup` : pair;
}

/** Append the next page of history (DESIGN.md §6's "lazy loading"). */
export async function loadMoreCommits(): Promise<void> {
  try {
    const rows = await ipc.gitLog(git.commits.length, GRAPH_PAGE);
    git.commits = [...git.commits, ...rows];
    git.mayHaveMore = rows.length === GRAPH_PAGE;
  } catch (error) {
    git.error = String(error);
  }
}

/**
 * Commit what is staged.
 *
 * The message is cleared only once the commit exists: all three refusals the crate can return —
 * no message, nothing staged, no Git identity — leave the author's words in the box, because
 * every one of them is fixed and then tried again with the same sentence. The refusal itself
 * shows under the box and never as a dialog.
 */
export async function commitStaged(): Promise<void> {
  if (git.committing || git.syncing) return; // a sync moves the branch a commit would move (R6.16)
  git.committing = true;
  const committed = await runGitVerb(() => ipc.gitCommit(git.message));
  git.committing = false;
  if (committed !== null) {
    // The next change gets a fresh suggestion: the author's own sentence described the commit
    // that has just happened, and keeping it would describe the wrong work (S10.3c).
    git.message = '';
    git.messageIsSuggested = true;
  }
}

/**
 * Replace `HEAD` with a new commit carrying the box's message and whatever is staged — the
 * Commit dropdown's *Amend* (S11.1c). The panel only ever offers this when `git.showAmend` is
 * true, so a call here is already believed safe; the refusal path is otherwise identical to a
 * plain commit's.
 */
export async function amendCommit(): Promise<void> {
  if (git.committing || git.syncing) return; // a sync moves the branch a commit would move (R6.16)
  git.committing = true;
  const amended = await runGitVerb(() => ipc.gitAmend(git.message));
  git.committing = false;
  if (amended !== null) {
    git.message = '';
    git.messageIsSuggested = true;
  }
}

/** The shared shape of the Commit dropdown's *Commit & Push* and *Commit & Sync*: commit, and
 * only on success run `after` — a refused commit (no message, nothing staged, no identity) has
 * nothing to push or sync, and trying anyway would turn one refusal into two under the same box. */
async function commitThen(after: () => Promise<unknown>): Promise<void> {
  if (git.committing || git.syncing) return; // a sync moves the branch a commit would move (R6.16)
  git.committing = true;
  const committed = await runGitVerb(() => ipc.gitCommit(git.message));
  if (committed !== null) {
    git.message = '';
    git.messageIsSuggested = true;
    await after();
    // Only on success: a refused commit changed nothing, and refreshing anyway would overwrite
    // the author's own words in the box with a fresh suggestion built from the change they have
    // not managed to commit yet — `commitStaged` avoids the same mistake by not refreshing at all.
    await refreshGitStatus();
  }
  git.committing = false;
}

/**
 * Commit what is staged, then push — the Commit dropdown's *Commit & Push* (S11.1b).
 *
 * No fetch first: choosing this over *Commit & Sync* is the author saying "I know where this
 * goes." The push can still be refused — a stale branch, a protected branch on the remote — and
 * the refusal shows under the box exactly like a refused commit; nothing here pretends a push
 * happened when it did not.
 */
export async function commitAndPush(): Promise<void> {
  await commitThen(() => runGitVerb(() => ipc.gitPush()));
}

/**
 * Commit what is staged, then run the one-verb sync — the Commit dropdown's *Commit & Sync*
 * (S11.1b), DESIGN.md §5.7's "commit, pull, rebase, push" as a single button.
 */
export async function commitAndSync(): Promise<void> {
  await commitThen(async () => {
    const outcome = await runGitVerb(() => ipc.gitSync());
    if (outcome) git.lastSync = syncOutcomeSentence(outcome) + (await syncCommentsAlongside());
  });
}

/**
 * Exchange comments with the remote once the text has synced (S14.3d), so one click moves both.
 * Returns the words to add after the Sync sentence: nothing when nothing arrived, so a project
 * that has no comments reads exactly as it did before.
 *
 * Never throws and never fails the Sync that already succeeded: a remote that took the branch but
 * refused the comments ref is reported in a sentence and the author carries on.
 */
async function syncCommentsAlongside(): Promise<string> {
  try {
    const result = await ipc.commentsSync();
    if (result.received) await refreshComments();
    return result.received ? ' New comments arrived.' : '';
  } catch (error) {
    return ` Comments could not be synced: ${String(error)}`;
  }
}

/**
 * The standalone *Sync Changes ↑n ↓m* button (S11.1b) — DESIGN.md §5.7's one-verb path with
 * nothing to commit first, for a branch that is already ahead, behind, or both.
 */
export async function syncChanges(): Promise<void> {
  if (git.syncing) return;
  git.syncing = true;
  const outcome = await runGitVerb(() => ipc.gitSync());
  if (outcome) git.lastSync = syncOutcomeSentence(outcome) + (await syncCommentsAlongside());
  git.syncing = false;
  await refreshGitStatus();
}

/**
 * Make this folder a Git repository (S10.5a).
 *
 * One action, as §5.7 asks: `init`, a `.gitignore` that names our folder and the junk a hand-run
 * `pdflatex` leaves, everything staged, and a first commit — except on a machine where Git has no
 * identity yet, where the commit deliberately does not happen and the panel says why. Either way
 * the refresh that follows turns the panel from a sentence into a repository.
 */
export async function initialiseRepository(): Promise<void> {
  if (git.initialising) return;
  git.initialising = true;
  const done = await runGitVerb(() => ipc.gitInitialise());
  git.initialising = false;
  if (done) git.needsIdentity = done.needsIdentity;
  await refreshGitStatus();
}

/** Add our folder to this repository's `.gitignore`, having been asked to (S10.5a). Never called
 * on its own initiative: it is the author's file, in the author's history. */
export async function ignoreOurFolder(): Promise<void> {
  await runGitVerb(() => ipc.gitIgnoreOurFolder());
  await refreshGitStatus();
}

// ---- Branches (B4) -----------------------------------------------------------------------------

/** Open the branch picker, reading the branches as it opens, or close it. */
export async function toggleBranchMenu(): Promise<void> {
  if (git.branchMenuOpen) {
    git.branchMenuOpen = false;
    return;
  }
  git.branchMenuOpen = true;
  git.branches = await ipc.gitBranches().catch(() => []);
}

/**
 * Switch to another local branch. Everything open is saved first, so Git sees the files the author
 * sees: an edit still waiting for its 700 ms save would otherwise slip past the refusal and then
 * collide with the switch as an outside change. The refusal is Rust's sentence under the box, and
 * the picker stays open so the author can commit and try again. Returns whether the branch changed.
 */
export async function switchToBranch(name: string): Promise<boolean> {
  if (git.branch?.name === name) {
    git.branchMenuOpen = false;
    return true;
  }
  // A switch rewrites files, and the watcher then reports them as outside changes to the shared
  // document, which folds them in and sends them to every coauthor: their text silently becomes the
  // other version's. The session has to end first (review finding R1.1).
  if (liveSessions.size > 0) {
    git.error = 'A live session is open, and switching versions would change the shared text for everyone in it. Leave the session first, then switch.';
    return false;
  }
  await manager.saveAll().catch(() => {
    /* a tab that failed to save is still dirty; Git will say so if it matters */
  });
  // `?? true` is not enough and `=== null` is wrong: Tauri answers a command that returns `()`
  // with `null`, which is also what `runGitVerb` returns for a refusal. The verb says outright
  // that it got as far as succeeding.
  const done = await runGitVerb(async () => {
    await ipc.gitSwitchBranch(name);
    return true;
  });
  if (!done) return false;
  git.branchMenuOpen = false;
  await refreshGitStatus();
  return true;
}

/**
 * Start a branch at the current commit and switch to it. The name is trimmed and nothing else:
 * what Git accepts is Rust's rule, and a refusal says it in a sentence rather than rewriting what
 * was typed. Returns whether it was made, so the box can keep the text on a refusal.
 */
export async function startBranch(name: string): Promise<boolean> {
  const trimmed = name.trim();
  if (trimmed === '') {
    git.error = 'Give the branch a name first.';
    return false;
  }
  const done = await runGitVerb(async () => {
    await ipc.gitCreateBranch(trimmed);
    return true; // see `switchToBranch`: `()` arrives as `null`, which is what a refusal returns too
  });
  if (!done) return false;
  git.branchMenuOpen = false;
  await refreshGitStatus();
  return true;
}

// ---- Naming a version (A11) --------------------------------------------------------------------

/** Open the "name this version" box under one Graph row. */
export function beginNamingVersion(commitId: string): void {
  git.error = null;
  git.namingCommit = commitId;
}

export function cancelNamingVersion(): void {
  git.namingCommit = null;
}

/**
 * Give a commit a name the Graph shows beside it ("sent-to-supervisor"). The name is trimmed and
 * nothing else; what Git accepts is Rust's rule, said in a sentence on a refusal. The history is
 * re-read here, because the Graph only reloads when `HEAD` moves and a tag does not move it, so
 * the chip would otherwise not appear until something else did. Returns whether it was made.
 */
export async function nameVersion(commitId: string, name: string): Promise<boolean> {
  const trimmed = name.trim();
  if (trimmed === '') {
    git.error = 'Give this version a name first.';
    return false;
  }
  const done = await runGitVerb(async () => {
    await ipc.gitCreateTag(commitId, trimmed);
    return true; // `()` arrives as `null`, which is also what a refusal returns; see `switchToBranch`
  });
  if (!done) return false;
  git.namingCommit = null;
  await refreshGitGraph();
  return true;
}

/** The author has typed in the commit box, so it is theirs from now on (S10.3c). */
export function claimCommitMessage(): void {
  git.messageIsSuggested = false;
}

/** Stage one path. The refresh comes back as a `git:status-changed` event, not from here: one
 * refresh path, whether the change came from this button or from `git add` in a terminal. */
export async function stageChange(path: string): Promise<void> {
  await runGitVerb(() => ipc.gitStage(path));
}

export async function unstageChange(path: string): Promise<void> {
  await runGitVerb(() => ipc.gitUnstage(path));
}

/**
 * Throw away the changes to one path, after asking.
 *
 * "Discard always confirms" (the Source Control design notes), and the question has to say the
 * true thing: `untracked` decides whether the author is agreeing to *restore* a file or to
 * *delete* one Git has never seen. What comes back says which of the two actually happened, and
 * the panel reports it — an unrecoverable action should not be silent about having happened.
 */
export async function discardChange(path: string, untracked: boolean): Promise<void> {
  // A restore comes from the index, so a file that is also staged goes back to the staged version
  // (review finding R6.12): the question and the report say which.
  const alsoStaged = git.status.staged.some((change) => change.path === path);
  if (!(await ipc.confirmDiscard(path, untracked, alsoStaged))) return;
  const done = await runGitVerb(() => ipc.gitDiscard(path));
  if (done === 'deleted') git.lastDiscard = `Deleted ${path}.`;
  else if (done === 'restored') {
    git.lastDiscard = alsoStaged
      ? `${path} is back to the version you staged.`
      : `${path} is back to its last committed version.`;
  }
}

/**
 * Track every currently-visible large-file candidate with Git LFS (S11.3c) — the banner's one
 * action, covering whatever it is showing right now rather than asking the author to click once
 * per file. Refused the same way every other verb is, under the box rather than a dialog; most
 * often that is Git LFS not being installed on this machine.
 */
export async function trackLargeFilesWithLfs(paths: string[]): Promise<void> {
  if (git.trackingLfs || paths.length === 0) return;
  git.trackingLfs = true;
  await runGitVerb(() => ipc.gitTrackWithLfs(paths));
  git.trackingLfs = false;
}

/** Dismiss the banner for these paths, for this session only (S11.3c) — the same "whatever it is
 * showing right now" scope `trackLargeFilesWithLfs` uses, so the two buttons agree on what
 * "this banner" means. */
export function dismissLargeFiles(paths: string[]): void {
  const next = new Set(git.dismissedLargeFiles);
  for (const path of paths) next.add(path);
  git.dismissedLargeFiles = next;
}

/**
 * Run one verb, turning a rejection into the panel's own sentence rather than a notice.
 *
 * The slot is cleared here, when a verb *starts*, and nowhere else. Every verb is followed by a
 * status refresh — awaited, or arriving as a `git:status-changed` event — and a refresh that
 * cleared this slot would make a refusal appear and then vanish before it could be read. That
 * was a real bug from S10.3a until S10.5a's tests caught it; it is in the ledger.
 */
async function runGitVerb<T>(verb: () => Promise<T>): Promise<T | null> {
  git.error = null;
  git.lastDiscard = null;
  git.lastSync = null;
  try {
    await manager.whenWritten();
    return await verb();
  } catch (error) {
    git.error = String(error);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// S10.4b: signing in to GitHub.
// ---------------------------------------------------------------------------------------------

/** Ask who is signed in. Once at startup, and again after a sign-out, and never on a timer: an
 * account does not change by itself, and this call costs a network round trip. */
export async function refreshGitHubAccount(): Promise<void> {
  try {
    github.account = await ipc.githubAccount();
  } catch (error) {
    // Being unable to *ask* is not being signed out, but the panel has to say something, and
    // "we could not reach GitHub" is the truthful version of it.
    github.account = null;
    github.error = String(error);
  }
}

/**
 * Start the device flow.
 *
 * The call resolves once GitHub has issued a code; everything after that arrives as events,
 * because the middle of a sign-in is a person walking to their browser. A rejection here is
 * either "this build has no OAuth app" or "GitHub is unreachable", and both are sentences in
 * the panel — signing in is not something the rest of the app waits for (rule 6: every feature
 * has a non-AI path, and every path here works with no account at all).
 */
export async function signInToGitHub(): Promise<void> {
  if (github.stage !== 'idle') return;
  github.stage = 'starting';
  github.error = null;
  try {
    await ipc.githubSignIn();
  } catch (error) {
    github.stage = 'idle';
    github.error = String(error);
  }
}

/** Stop waiting for a code to be typed. */
export async function cancelGitHubSignIn(): Promise<void> {
  github.stage = 'idle';
  github.code = null;
  github.error = null;
  await ipc.githubCancelSignIn().catch(() => {});
}

/** A link clicked inside the PDF. A web address opens in the person's own browser; anything else is
 * dropped (`linkAction` says what counts), so a PDF cannot make this window go anywhere (R5.4). */
export async function openPdfLink(href: string): Promise<void> {
  const action = linkAction(href);
  if (action.kind !== 'browser') return;
  try {
    await ipc.openInBrowser(action.url);
  } catch (error) {
    app.notice = `Could not open your browser: ${String(error)}`;
  }
}

/** Open the verification page in the person's own browser. The URL is on screen as text too, so
 * a machine where this fails is not a machine where signing in is impossible. */
export async function openVerificationPage(): Promise<void> {
  const url = github.code?.verificationUri;
  if (!url) return;
  try {
    await ipc.openInBrowser(url);
  } catch {
    // Nothing to say: the URL is already written out next to the button.
  }
}

/**
 * Create a repository on GitHub for this project and set it as `origin` (S10.5b).
 *
 * `wantPublic` is a request, not a decision: a public repository asks the §5.7 confirmation
 * first, and a "keep it private" answer means *nothing happens* rather than a private repository
 * the author did not ask for — they chose public and were talked out of it, and quietly doing
 * something else would be the app deciding for them.
 *
 * Nothing is pushed. `Sync` is a later loop, and the panel says so rather than leaving the author
 * to wonder why GitHub shows an empty repository.
 */
export async function createGitHubRepository(name: string, wantPublic: boolean): Promise<void> {
  if (github.creating) return;
  const trimmed = name.trim();
  if (!trimmed) {
    github.createError = 'A repository needs a name.';
    return;
  }
  let visibility: Visibility = { kind: 'private' };
  if (wantPublic) {
    if (!(await ipc.confirmPublicRemote(trimmed))) return;
    visibility = { kind: 'public', confirmed: true };
  }

  github.creating = true;
  github.createError = null;
  try {
    github.created = await ipc.githubCreateRepository(trimmed, visibility, null);
  } catch (error) {
    github.createError = String(error);
  } finally {
    github.creating = false;
  }
  await refreshGitStatus();
}

/** The name to offer for a new repository: this project's folder, made into something GitHub
 * will accept. */
export function suggestedRemoteName(): string {
  return suggestedRepositoryName(app.projectName);
}

/** Forget the token on this machine. */
export async function signOutOfGitHub(): Promise<void> {
  try {
    await ipc.githubSignOut();
    github.account = null;
    github.code = null;
    github.stage = 'idle';
    github.error = null;
  } catch (error) {
    github.error = String(error);
  }
}

// ---------------------------------------------------------------------------------------------
// S16.3: crash reports. A panic leaves a local file; the next start asks whether to report it.
// Nothing is sent by any of this — *Report on GitHub* opens a page in the browser that the author
// reads and submits (or closes) themselves.
// ---------------------------------------------------------------------------------------------

async function checkForCrashReport(): Promise<void> {
  try {
    crash.report = await ipc.crashPending();
  } catch {
    crash.report = null;
  }
}

/** Open the prefilled issue, then stop asking: the author has seen it and chosen. */
export async function reportCrash(): Promise<void> {
  const report = crash.report;
  if (!report) return;
  try {
    await ipc.openInBrowser(report.issueUrl);
  } catch (error) {
    crash.error = `Could not open your browser: ${String(error)}`;
    return;
  }
  await dismissCrash();
}

export async function copyCrashReport(): Promise<void> {
  if (!crash.report) return;
  try {
    await navigator.clipboard.writeText(crash.report.text);
    crash.copied = true;
  } catch {
    crash.error = 'Could not copy. Select the text and copy it by hand.';
  }
}

export async function dismissCrash(): Promise<void> {
  const report = crash.report;
  crash.report = null;
  crash.copied = false;
  crash.error = null;
  if (report) await ipc.crashDismiss(report.id).catch(() => {});
}

/** Called once from App.svelte. Subscribes to backend events and probes the engine. */
export async function start(): Promise<void> {
  await ipc.onCompile(handleCompileEvent);
  // S11.4d: a comparison compiles in a lane of its own, so its events are folded by their own
  // handler and can never touch `app.compile`.
  await ipc.onCompileDiff(handleDiffEvent);
  await ipc.onFsChanged((event) => void handleFsEvent(event));
  await ipc.onLsp(handleLspEvent);
  // Rust rebuilds the index whenever a .bib or .tex changes and sends it whole (S7.2); the
  // frontend only ever replaces its snapshot. Health (S8.3) is not part of that event's payload —
  // it is its own backend read, over the same files, kept in step by asking again right after.
  await ipc.onBibliographyChanged((index) => {
    bibliography.index = index;
    referencesIndexChanged();
    void refreshBibliographyHealth();
  });
  // S10.3a: Rust says when the answer may have moved — a file written by anyone, or Git's own
  // index, `HEAD` or a branch. The frontend never polls for status (the Source Control design
  // notes), so this subscription is the only thing that keeps the panel current.
  await ipc.onGitStatusChanged(() => scheduleGitRefresh());
  // S10.4b: a sign-in reports itself in stages, because it takes as long as a person takes.
  await ipc.onGitHubSignIn((event) => {
    applySignInEvent(event, Date.now());
    // A sign-in finished with the Clone window open (S11.5b): its list was waiting for exactly this.
    if (event.stage === 'signedIn' && clone.visible) void loadCloneList();
  });
  // Who is signed in, asked once. Failure is a sentence in the panel, never a notice: nothing
  // else in the app needs an account.
  void refreshGitHubAccount();
  // `abstract-tex <folder>` on the command line, or ABSTRACT_TEX_OPEN in the environment. Asked before
  // anything slower, because until it is answered the window shows nothing (S17.4).
  const initial = await ipc.initialProject().catch(() => null);
  const isOpen = initial !== null && (await openFolder(initial));
  if (!isOpen) startScreen.visible = true;
  app.launching = false;
  // Neither of these may keep the start screen waiting.
  void probeEngine();
  // S16.3: did the last run crash? Asked once; a failure to ask is not worth a notice.
  void checkForCrashReport();
}

async function probeEngine(): Promise<void> {
  try {
    app.engine = await ipc.engineInfo();
  } catch (error) {
    app.engine = null;
    app.notice = `Could not probe the TeX engine: ${String(error)}`;
  }
}

/**
 * Before the project is swapped for another, every open tab's text must be on disk, or the author
 * must have been told it is not (review finding R6.2). `closeAllDocuments` disposes the buffers,
 * and a buffer that is disposed with an edit in it takes the edit with it: the 700 ms debounce had
 * not fired yet, a save was failing, or a conflict bar was holding the saves and its question was
 * still unanswered. Answers `null` when it is safe to go on, and otherwise the sentence that says
 * why not, for the caller to show where the author is looking (R6.9: a window that is about to make
 * or download a project asks first, so nothing is made that cannot then be opened).
 *
 * A disk may never answer a save, so `stopped` ends the waiting, a moment after it: the save is then
 * most likely a slow one that has just landed, and there is nothing to tell.
 */
async function whyNotToLeaveProject(stopped?: Promise<void>): Promise<string | null> {
  if (app.conflict) {
    return `Answer the question about ${app.conflict.path} first: keep your version, or load the one on disk.`;
  }
  let reason = '';
  let isAnswered = false;
  const saving = manager
    .saveAll()
    .catch((error) => {
      reason = ` (${String(error)})`;
    })
    .finally(() => {
      isAnswered = true;
    });
  const given = stopped?.then(() => new Promise((resolve) => setTimeout(resolve, STOPPED_SAVE_MS)));
  await Promise.race(given ? [saving, given] : [saving]);
  const unsaved = manager.dirtyPaths();
  if (unsaved.length === 0) return null;
  if (!isAnswered) {
    const sentence = words.stillBeingSaved(unsaved.join(', '));
    const epoch = projectEpoch;
    void saving.then(() => {
      if (epoch !== projectEpoch || reason) return;
      if (startScreen.message?.text === sentence) startScreen.message = null;
      if (app.notice === sentence) app.notice = null;
      if (newProject.error === sentence) newProject.error = null;
      buildWhatChanged();
    });
    return sentence;
  }
  return `${unsaved.join(', ')} could not be saved${reason}, so the folder was not changed. The text is still in the editor.`;
}

/** Bumped each time a project is opened. An answer that was asked for in one project and arrives in
 * the next checks it, so a file read that finishes late is not opened into the wrong project. */
let projectEpoch = 0;

/** The newest build generation the window had heard of when the last folder was opened. Rust numbers
 * builds with one counter for the whole run, and `open_project` does not stop a build that is still
 * running, so such a build goes on to say `finished` (and `progress`, `draft`, `failed`) about the
 * project the author has left. Everything numbered at or below this belongs to a project that is no
 * longer open, and `handleCompileEvent` drops it (R6.6). The new project's own builds are numbered
 * after it. */
let newestBuildOfAProjectLeft = 0;

/** Say why something did not happen, where the person is looking: on the start screen when that is up
 * or when there is nothing else, and above the editor otherwise. */
export function tell(sentence: string, action: typeof app.noticeAction = null): void {
  if (startScreen.visible || !app.project) {
    startScreen.message = { kind: 'refusal', text: sentence };
    return;
  }
  app.notice = sentence;
  app.noticeAction = action;
}

/** Say what has become of a file's text: above the editor, where it stays, and on the start screen too
 * while that is up, for the window may be closed from there. */
function tellOfText(sentence: string): void {
  app.notice = sentence;
  if (startScreen.visible) tell(sentence);
}

/** What is on screen for a folder that has no title yet: its own name. */
function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Whether *Stop* was pressed for the opening now being read, so that its refusal is not reported: the
 * person asked for it and knows. */
let stopAsked = false;
/** Says so to whoever is waiting for the save that comes before the reading. */
let endTheWait = () => {};
/** How long a save may still take once *Stop* was pressed. */
const STOPPED_SAVE_MS = 500;
/** Whether a build was asked for while a folder was being opened. It is made if the opening is refused. */
let buildAskedWhileOpening = false;

/** Ask Rust to stop the opening that is being read. `openFolder` hears the refusal and tidies up. */
export async function stopOpening(): Promise<void> {
  if (app.opening === null) return;
  stopAsked = true;
  endTheWait();
  // Nothing to say if this fails: the opening itself goes on and reports how it ended.
  await ipc.stopOpening().catch(() => false);
}

/**
 * Open a folder as the document. Answers whether it is now open.
 *
 * Rust reads the folder on a thread of its own (S17.2), so the window is alive meanwhile and the old
 * document is still in it. Three things keep that safe. The shell is `inert`, so nobody types. Every
 * tab's saves are held, so what a live session's other person types is not written to disk: after Rust
 * has swapped the project, such a write would land in the new folder. And a second opening is refused.
 *
 * `file` is one of the document's that is put in front once it is open (S17.8). A folder that is still to
 * be made, such as from a zip, is given as what makes it (S17.9): the document now open is asked first
 * whether it can be left, and *Stop* stops the making too. What that throws is told as it is.
 */
export function openFolder(
  folder: string | (() => Promise<string>),
  options: { atFirstPlaceholder?: boolean; name?: string; file?: string } = {},
): Promise<boolean> {
  if (app.opening !== null) return Promise.resolve(false);
  const opening = openFolderNow(folder, options);
  lastOpening = opening;
  return opening;
}

/** Ends when what was opened last has settled in, or was refused. */
let lastOpening: Promise<unknown> = Promise.resolve();

async function openFolderNow(
  folder: string | (() => Promise<string>),
  options: { atFirstPlaceholder?: boolean; name?: string; file?: string },
): Promise<boolean> {
  app.opening = options.name ?? (typeof folder === 'string' ? folderName(folder) : '');
  stopAsked = false;
  buildAskedWhileOpening = false;
  startScreen.message = null;
  let info: ProjectInfo;
  try {
    const stopped = new Promise<void>((resolve) => (endTheWait = resolve));
    const staying = await whyNotToLeaveProject(stopped);
    // No `await` between that answer and this line: an edit in the gap would be saved by the 700 ms
    // timer whenever it liked.
    manager.holdSaves('opening');
    if (staying !== null) {
      stopAsked = false; // not what keeps it here
      throw staying;
    }
    if (stopAsked) throw ''; // Rust had no opening to stop yet
    info = await ipc.openProject(typeof folder === 'string' ? folder : await folder());
  } catch (error) {
    app.opening = null;
    manager.releaseSaves('opening');
    if (!startScreen.visible) app.editorFocusRequest += 1; // there, the focus is still on what was pressed
    if (!stopAsked) tell(error instanceof Error ? error.message : String(error));
    // `whyNotToLeaveProject` may have saved text, and the document it is in is the one that stays open.
    if (buildAskedWhileOpening) void triggerCompile();
    else buildWhatChanged();
    return false;
  }
  projectEpoch += 1;
  const epoch = projectEpoch;
  /** Another document may be opened before this one has settled in: then the rest is not this one's. */
  const isStillOpen = () => epoch === projectEpoch;
  let isBeingOpened = true;
  try {
    newestBuildOfAProjectLeft = app.compile.generation;
    pictures.cancel();
    closeAllDocuments();
    manager.releaseSaves('opening');
    startScreen.visible = false;
    app.launching = false;
    app.project = info;
    nameWindow(info.title);
    // The last document's count is not this one's (S20.6).
    forgetDocumentCount();
    scheduleDocumentCount();
    app.hasPdf = info.hasPdf;
    changedSinceBuild = false; // the one before's; nothing of this one is built yet
    app.savedPdf = null;
    // The previous project's placeholders are not this one's (S11.12).
    placeholders.byFile = new Map();
    placeholders.cursorLine = 1;
    app.pdfUrl = null;
    app.pdfDraftOf = null;
    fullPdfUrl = null;
    app.compile = { ...app.compile, phase: 'idle', diagnostics: [], message: null, reason: null };
    // The previous project's log must not be what the raw view shows for this one.
    app.showRawLog = false;
    app.rawLog = '';
    app.rawLogFocus = null;
    app.notice = null;
    void refreshAssistant();
    // The previous project's bibliography is not this one's. The first index arrives from the
    // command below; later ones arrive as events.
    bibliography.index = null;
    void refreshBibliography();
    // The previous project's reference style is not this one's either (S21.7).
    void readReferencesStyle();
    forgetSettings();
    void readSettings();
    // The previous project's changes are not this one's, and the new project may not be in Git
    // at all. Both are settled by the first refresh; until it answers, show neither.
    git.status = NO_CHANGES;
    git.isRepository = false;
    git.branch = null;
    git.commits = [];
    git.mayHaveMore = false;
    // A half-written message belongs to the project it was being written about.
    git.message = '';
    git.messageIsSuggested = true;
    git.prose = null;
    git.needsIdentity = false;
    git.ourFolderIsIgnored = null;
    git.originUrl = null;
    // S10.5b: what was created belongs to the project it was created for.
    github.created = null;
    github.createError = null;
    graphBuiltFrom = null;
    git.error = null;
    git.readError = null;
    git.lastDiscard = null;
    // The previous project's comparison, and the rows it marked, are not this one's.
    clearComparison();
    // And the previous project's snapshots, which are not this one's either (S11.6).
    snapshots.rows = null;
    snapshots.selected = null;
    snapshots.listError = null;
    forgetWhatTheOldProjectLeftOpen();
    void refreshGitStatus();
    void refreshSnapshots();
    // From here on this is an ordinary open document: what follows may take its time, and must save
    // and build.
    app.opening = null;
    isBeingOpened = false;
    app.editorFocusRequest += 1;
    // Start the language server before opening the first file, so that file's `didOpen` is the
    // server's first news of it. Failure is a status line, not a notice: the editor, the
    // compile loop and the PDF all work without it.
    await startLanguageServer();
    if (!isStillOpen()) return true;
    // The project may have chosen a different engine (S9.4); the status bar names the one that
    // will actually build, and a setting it could not honour says so.
    const engine = await ipc.engineInfo().catch(() => null);
    if (!isStillOpen()) return true;
    app.engine = engine;
    // Both can apply at once, and each is its own sentence (R8.7).
    const openingNotices = [info.engineNotice, info.watchNotice].filter((sentence) => sentence);
    if (openingNotices.length > 0) tell(openingNotices.join(' '));
    // Consent belongs to the folder, so each project reads its own (S9.8). Unknown means no.
    const shellEscapeAllowed = await ipc.shellEscapeAllowed().catch(() => false);
    if (!isStillOpen()) return true;
    app.shellEscapeAllowed = shellEscapeAllowed;
    if (info.rootFile) {
      await openFile(info.rootFile);
      if (!isStillOpen()) return true;
      // A project made from a template opens with the cursor on the first thing to replace
      // (S11.12). Counting waits for the files to be read, so the count is right before the build.
      await refreshPlaceholders();
      if (!isStillOpen()) return true;
      if (options.atFirstPlaceholder) await goToNextPlaceholder(true);
      if (options.file && options.file !== info.rootFile) await showChosenFile(options.file, info);
      if (isStillOpen()) await triggerCompile();
    } else {
      void refreshPlaceholders();
      if (options.file) await openFile(options.file);
      tell('No root .tex file found. Create main.tex, or pick a file and mark it as root.');
    }
  } catch (error) {
    if (isBeingOpened) app.opening = null; // else it may say that another one is
    if (isStillOpen()) tell(String(error));
  }
  return true;
}

/** The file someone chose, in front of the document it was found in. When it is no part of that document
 * the PDF does not have it, which would otherwise look like a build that went wrong. */
export async function showChosenFile(file: string, info: ProjectInfo): Promise<void> {
  await openFile(file);
  if (info.documentFilesComplete && !info.documentFiles.includes(file)) {
    tell(words.pdfShowsAnother(info.rootFile ?? '', file));
  }
}

/**
 * What the previous project left half-done or on screen, which would otherwise act on this one
 * (R7.2). A comment being written holds the old buffer's text and is saved against whichever
 * project is open; a commit offer commits a path in whichever project is open; a suggestion under
 * review and a request waiting for *Send* hold the old project's text. The two that live in Rust
 * (a proposal, a prepared request) are told to forget as well.
 */
function forgetWhatTheOldProjectLeftOpen(): void {
  comments.rows = null;
  comments.error = null;
  comments.keptHere = false;
  comments.draft = null;
  comments.body = '';
  // The list is read when the view is shown; if it is showing now, it would say "Reading…" for good.
  if (app.activityView === 'comments') void refreshComments();
  closeDiff();
  live.commitOffer = null;
  closeReview();
  cancelPrepared();
  assistant.selection = null;
}

/** Ask Rust for the index as it stands on disk. Only needed once per project, at open; every
 * change after that arrives as a `bibliography:changed` event. A failure is not a notice: the
 * editor, the compile loop and the PDF all work without a bibliography index. */
async function refreshBibliography(): Promise<void> {
  try {
    bibliography.index = await ipc.bibliographyIndex();
    referencesIndexChanged();
  } catch {
    /* no project open any more, or it has no root file yet */
  }
  void refreshBibliographyHealth();
}

/** Ask Rust for the five health findings (S8.3), as they stand on disk. Same "silent on failure"
 * rule as `refreshBibliography`, and the same reason: a bibliography that cannot be checked right
 * now is not a reason to interrupt anything else the author is doing. */
async function refreshBibliographyHealth(): Promise<void> {
  try {
    bibliography.findings = await ipc.bibliographyHealth();
  } catch {
    bibliography.findings = [];
  }
}

/**
 * Open a file in a tab, or switch to it if it already has one (S2.3). Every open tab keeps its
 * own `Y.Doc` for as long as it stays open — switching away and back never re-reads the file or
 * loses an edit, which is what makes it safe to do with no confirmation.
 */
export async function openFile(relativePath: string): Promise<void> {
  showPane('write');
  if (app.activePath === relativePath) return;
  // A conflict bar means there are edits in some tab's buffer that exist nowhere else.
  // Switching away would leave it answerable by nobody, and the two buttons that resolve it
  // are already on screen for the tab it belongs to.
  if (app.conflict) {
    app.notice = `Answer the question about ${app.conflict.path} first: keep your version, or load the one on disk.`;
    return;
  }
  if (!manager.isOpen(relativePath) && !(await openBehind(relativePath))) return;
  app.activePath = relativePath;
  void refreshOutline();
  // With no main file, the count is of the open file (S20.6).
  if (!app.project?.rootFile) scheduleDocumentCount();
}

/** The file's tab, if it has one. */
export function openDocument(path: string): OpenDocument | undefined {
  return manager.get(path);
}

/** Opens a file in a tab that is not brought forward, or answers the one it has. `null` if it could not be
 * opened, which has been said. */
export async function openBehind(path: string): Promise<OpenDocument | null> {
  const open = manager.get(path);
  if (open) return open;
  // A second request for a file whose first read is still out waits for that read and ends there:
  // both would find the file not open, both would read it, and the second `manager.open` would
  // replace the first's `Y.Doc` and put the path in the tab row twice (review finding R6.3).
  const readingNow = opensInFlight.get(path);
  if (readingNow) return readingNow;
  const reading = openFileFromDisk(path);
  opensInFlight.set(path, reading);
  try {
    return await reading;
  } finally {
    // Another document may be reading one of the same name by now.
    if (opensInFlight.get(path) === reading) opensInFlight.delete(path);
  }
}

/** Files whose first read has been asked for and has not come back, by path. */
const opensInFlight = new Map<string, Promise<OpenDocument | null>>();

/** Writes what is not on disk yet, and says it if that fails. Not a file someone deleted: nobody asked. */
export async function saveOpenFiles(): Promise<void> {
  const docs = manager.tabs().map((path) => manager.get(path)!);
  await Promise.all(docs.filter((doc) => !doc.isOnlyGone).map((doc) => doc.saveOrSay()));
}

async function openFileFromDisk(relativePath: string): Promise<OpenDocument | null> {
  const epoch = projectEpoch;
  try {
    const text = await ipc.readFile(relativePath);
    // The folder was changed while the file was being read: this text belongs to the old project.
    if (epoch !== projectEpoch) return null;
    const doc = manager.open(relativePath, text);
    doc.onDirtyChange = (isDirty) => setDirty(relativePath, isDirty);
    doc.onTextChange = () => {
      pictures.typed();
      scheduleOutlineRefresh();
      schedulePlaceholderRefresh(relativePath);
    };
    // A save that fails is said once, in words, and taken back when one works (R4.5).
    const unsavedNotice = `Could not save ${relativePath}`;
    doc.onSaveError = (error) => {
      tellOfText(`${unsavedNotice}: ${String(error)}. The text is still in the editor and will be saved as soon as it can be.`);
    };
    doc.onSaveRecovered = () => {
      if (app.notice?.startsWith(unsavedNotice)) app.notice = null;
      if (startScreen.message?.text.startsWith(unsavedNotice)) startScreen.message = null;
    };
    syncTabs();
    tellServer((absolute) => lsp.didOpen(absolute, text), relativePath);
    return doc;
  } catch (error) {
    app.notice = `Could not open ${relativePath}: ${String(error)}`;
    return null;
  }
}

/** Close one tab. Flushes any unsaved edit first — closing must never silently drop it. */
export async function closeTab(path: string): Promise<void> {
  if (app.conflict?.path === path) {
    app.notice = `Answer the question about ${path} first: keep your version, or load the one on disk.`;
    return;
  }
  // A save that fails, or one that is held back while the file's change on disk is being weighed,
  // leaves the text only in this buffer; closing then would drop it, and a rejection nobody catches
  // would make the button look dead (review finding R6.4). Stay open and say why.
  try {
    await manager.get(path)?.save();
  } catch (error) {
    app.notice = `Could not save ${path}, so the tab was left open: ${String(error)}. The text is still in the editor.`;
    return;
  }
  if (manager.get(path)?.dirty) {
    app.notice = `${path} has changes that are not saved yet, so the tab was left open.`;
    return;
  }
  // S14.2c: a tab's session cannot outlive the Y.Doc it was syncing. S15.2: it ends with an offer.
  await leaveAndOfferCommit(path);
  const next = manager.close(path);
  syncTabs();
  if (app.activePath === path) app.activePath = next;
  tellServer((absolute) => lsp.didClose(absolute), path);
  // The buffer was the truth for this file's count; the disk is now (S11.12).
  const pending = placeholderTimers.get(path);
  if (pending) clearTimeout(pending);
  placeholderTimers.delete(path);
  if (path.endsWith('.tex')) void refreshPlaceholdersOnDisk(path, true);
}

/**
 * Mark a conflicted file resolved (S11.2b): write the text `ConflictResolver` built, stage it the
 * ordinary way — the same verb that already clears a conflicted index entry (S11.2a) — and
 * discard whatever buffer `openFile` made for it while it was conflicted.
 *
 * Never `closeTab`'s save-then-close. That buffer holds the raw marker text nobody was ever shown
 * (`openFile` ran normally when the row was clicked; only `Editor.svelte` declined to mount it),
 * and saving it would silently put the conflict right back the moment anything touched it. If the
 * resolved file was the active tab, a fresh `openFile` reopens it afterward — back in the ordinary
 * editor, reading the clean text that is now actually on disk.
 */
export async function resolveMergeConflict(path: string, finalText: string): Promise<void> {
  // A write that fails changes nothing: the conflict is still on disk and still listed, and the
  // resolver's button has to come back (review finding R6.14).
  try {
    await ipc.writeFile(path, finalText);
  } catch (error) {
    app.notice = `Could not write ${path}: ${String(error)}. The conflict is still there and nothing was changed.`;
    return;
  }
  // `()` arrives as `null`, which is also what a refusal returns; see `switchToBranch`.
  const staged = await runGitVerb(async () => {
    await ipc.gitStage(path);
    return true;
  });
  // The refusal would otherwise sit in the Source Control panel, out of sight of the view that was
  // just asked to resolve this file (e.g. markers typed back in by hand).
  if (!staged) app.notice = `${path} was saved but not marked as resolved: ${git.error ?? 'Git refused it.'}`;
  const wasActive = app.activePath === path;
  if (manager.isOpen(path)) {
    manager.close(path);
    tellServer((absolute) => lsp.didClose(absolute), path);
  }
  if (wasActive) {
    app.activePath = null;
    await openFile(path);
  } else {
    syncTabs();
  }
}

function closeAllDocuments() {
  for (const path of manager.tabs()) leaveLiveSession(path);
  manager.closeAll();
  opensInFlight.clear(); // their texts will not be used
  syncTabs();
  app.activePath = null;
  // A bar asking about a tab that no longer exists would be a question with no answer.
  app.conflict = null;
  app.quickOpenVisible = false;
  app.commandPaletteVisible = false;
  app.outline = [];
}

/** Copy the manager's tab list and dirty set into reactive state. Called after every open,
 * close, or closeAll — the three operations that change *which* tabs exist. Per-keystroke
 * dirtiness updates go through `setDirty` instead, which does not need to touch tab order. */
function syncTabs() {
  app.openTabs = [...manager.tabs()];
  app.docs = new Map(app.openTabs.map((path) => [path, manager.get(path)!]));
  app.dirtyPaths = new Set([...app.dirtyPaths].filter((path) => manager.isOpen(path)));
}

function setDirty(path: string, isDirty: boolean) {
  const next = new Set(app.dirtyPaths);
  if (isDirty) next.add(path);
  else next.delete(path);
  app.dirtyPaths = next;
}

export async function saveNow(): Promise<void> {
  if (app.opening !== null) return; // saves are held; the refusal, if it comes, lets them go
  if (app.conflict && startScreen.visible) return tell(words.changedElsewhere(app.conflict.path));
  await app.activeDoc?.saveOrSay(true);
}

/** The build asked for last: its number, once it is known. `null` when none could be. */
let buildAskedLast: Promise<number | null> = Promise.resolve(null);

/** Whether a file of the document changed since the last build was asked for: text of ours that was
 * saved, or anything in the folder that something else wrote or deleted, such as a figure. Most of it
 * asks for a build at once; this is for what does not, and *Save PDF* must not call that PDF the newest. */
let changedSinceBuild = false;

/** For where text was saved on the way to another document, and this one stays open after all. */
function buildWhatChanged(): void {
  if (changedSinceBuild) void triggerCompile();
}

/** Save everything and build. Answers the build's number, or `null` when there is none. */
export function triggerCompile(): Promise<number | null> {
  buildAskedLast = saveAndBuild();
  return buildAskedLast;
}

async function saveAndBuild(): Promise<number | null> {
  if (!app.project) return null;
  if (app.opening !== null) {
    buildAskedWhileOpening = true;
    return null;
  }
  // A compile reads whatever is on disk; every open tab's edits have to be there, not only the
  // active tab's (S2.3, save-all on compile).
  await manager.saveAll(false).catch(() => {
    /* the tab that failed to save is still dirty and will retry on its own debounce; a build
     * against a slightly stale version of one file beats not building at all. */
  });
  // Before asking and not after: what changes from here on may be too late for this build.
  const wasChanged = changedSinceBuild;
  changedSinceBuild = false;
  try {
    // The file being edited, so Rust can draft its chapter beside the full build (S9.9).
    return await ipc.compile(app.activePath);
  } catch (error) {
    changedSinceBuild ||= wasChanged;
    app.compile = { ...app.compile, phase: 'failed', message: String(error), reason: null };
    app.drawerOpen = true;
    return null;
  }
}

/** Where a PDF was saved last. In the document's own folder it is a change to a file, but not to what a
 * build reads. */
let pdfSavedAt = '';

/** Held from the dialog on, so that the button cannot put up a second one. */
let isSavingPdf = false;

/**
 * *Save PDF…* (S17.7). The place is asked for first, because building may take a while and a dialog that
 * arrives later lands on whatever is being typed by then. Then the newest PDF is waited for: a build of
 * what is unsaved, or the one already running. Rust copies it, and says whether it is the newest.
 */
export async function savePdf(): Promise<void> {
  if (!app.project || !app.hasPdf || isSavingPdf || app.opening !== null) return;
  isSavingPdf = true;
  const epoch = projectEpoch;
  try {
    const destination = await ipc.pickSavePath(words.savePdfTitle, await ipc.suggestedPdfPath());
    if (!destination || epoch !== projectEpoch) return;
    app.savedPdf = null;
    app.savingPdf = true;
    // `idle`: not built since it was opened. `failed`: the last one never ran, so what it was for is unbuilt.
    const isBuilt = app.compile.phase !== 'idle' && app.compile.phase !== 'failed';
    const isUpToDate = isBuilt && !changedSinceBuild && manager.dirtyPaths().length === 0;
    const asked = await (isUpToDate ? buildAskedLast : triggerCompile());
    // Text that could not be saved, or a build that could not be asked for: Rust cannot know of either.
    const isWhole = manager.dirtyPaths().length === 0 && (isUpToDate || asked !== null);
    pdfSavedAt = destination;
    let answer = await ipc.savePdf(destination, Math.max(asked ?? 0, app.compile.generation), false);
    if (epoch !== projectEpoch) return;
    if (answer.kind === 'notKept') {
      // The copy is gone or could not be made, of a document that builds. Building makes it again.
      const again = await triggerCompile();
      answer = await ipc.savePdf(destination, Math.max(again ?? 0, app.compile.generation), true);
      if (epoch !== projectEpoch) return;
    }
    if (answer.kind === 'saved') {
      const { name, place, isNewest } = answer;
      app.savedPdf = { name, place, isNewest: isNewest && isWhole };
    } else if (answer.kind === 'notKept') {
      tell(words.pdfNotKept);
    } else {
      tell(app.compile.diagnostics.length > 0 ? words.noPdfForProblems : words.noPdf);
    }
  } catch (error) {
    tell(String(error));
  } finally {
    isSavingPdf = false;
    app.savingPdf = false;
  }
}

export async function openSavedPdf(): Promise<void> {
  await ipc.openSavedPdf().catch((error) => tell(String(error)));
}

export async function showSavedPdf(): Promise<void> {
  await ipc.showSavedPdf().catch((error) => tell(String(error)));
}

export function dismissSavedPdf(): void {
  app.savedPdf = null;
}

registerCommand({ id: 'save-pdf', title: words.savePdf, category: 'action', run: () => void savePdf() });

/**
 * S9.8: let this folder's documents run programs while they build — what `minted` needs. Asks
 * first, every time, in a native dialog; a "no" changes nothing. Offered from the diagnostic that
 * says a package needs it, and from the command palette.
 */
export async function allowShellEscape(): Promise<void> {
  const project = app.project;
  if (!project || app.shellEscapeAllowed) return;
  try {
    if (!(await ipc.confirmShellEscape(project.rootDir))) return;
    await ipc.allowShellEscape();
    app.shellEscapeAllowed = true;
    await triggerCompile();
  } catch (error) {
    app.notice = String(error);
  }
}

/** Take it back. No question asked: turning a permission off is always safe. */
export async function disallowShellEscape(): Promise<void> {
  if (!app.project || !app.shellEscapeAllowed) return;
  try {
    await ipc.disallowShellEscape();
    app.shellEscapeAllowed = false;
    app.notice = 'Documents in this folder can no longer run programs while the PDF is made.';
  } catch (error) {
    app.notice = String(error);
  }
}

export async function setRootFile(relativePath: string): Promise<void> {
  try {
    const before = app.project?.rootFile;
    app.project = await ipc.setRootFile(relativePath);
    void readSettings();
    if (app.project.rootFile !== before) {
      // The PDF on screen is the other file's. Rust has put the kept one away too.
      app.hasPdf = app.project.hasPdf;
      app.pdfUrl = null;
      app.pdfDraftOf = null;
      fullPdfUrl = null;
    }
    await triggerCompile();
  } catch (error) {
    app.notice = String(error);
  }
}

export async function createFile(relativePath: string): Promise<void> {
  try {
    app.project = await ipc.createFile(relativePath);
    await openFile(relativePath);
  } catch (error) {
    app.notice = String(error);
  }
}

/** Show or hide the `Ctrl P` list. Pressing the chord again while it is up dismisses it. Opening
 * it closes the command palette, so the two never sit on screen together. */
export function toggleQuickOpen(): void {
  if (!app.project) return;
  const opening = !app.quickOpenVisible;
  app.quickOpenVisible = opening;
  if (opening) app.commandPaletteVisible = false;
}

/** The list's answer: open the chosen file and put the list away. */
export async function quickOpenPick(relativePath: string): Promise<void> {
  app.quickOpenVisible = false;
  await openFile(relativePath);
}

/** Show or hide the `Ctrl K` command palette (S4.3). Opening it closes quick-open, for the same
 * reason `toggleQuickOpen` closes this one. */
export function toggleCommandPalette(): void {
  const opening = !app.commandPaletteVisible;
  app.commandPaletteVisible = opening;
  if (opening) app.quickOpenVisible = false;
}

// Every action a chord in `shortcuts.ts` reaches gets a matching entry here, run against the
// same function the chord calls — one action, one callback, so the palette can never drift from
// what the keyboard does. Registered once at module load: `registerCommand` only writes into a
// `Map`, so doing it here (rather than from `start()`) needs no project to be open yet.
// The ones that show a page of the start screen are in `start-controller.svelte.ts`.
registerCommand({ id: 'save', title: 'Save', category: 'action', shortcut: 'Ctrl S', run: () => void saveNow() });
registerCommand({
  id: 'compile',
  title: words.updatePdf,
  category: 'action',
  shortcut: 'F5',
  run: () => void triggerCompile(),
});
// S9.8. Both always listed, each a no-op in the state where it means nothing: the registry is
// static by design (commands.ts), and a palette that hides a permission's off switch would be
// the wrong place to be clever.
// S10.3a. Rule 5 (keyboard first): the two views the activity bar can show are reachable from
// the palette as well as from `Ctrl Shift E`/`Ctrl Shift G`, against the same callback.
registerCommand({
  id: 'view-files',
  title: 'Files',
  category: 'action',
  shortcut: 'Ctrl Shift E',
  run: () => showActivityView('files'),
});
registerCommand({
  id: 'view-source-control',
  title: 'Source Control',
  category: 'action',
  shortcut: 'Ctrl Shift G',
  run: () => showActivityView('source-control'),
});
registerCommand({
  id: 'word-count',
  title: words.wordCount.palette,
  category: 'action',
  run: () => showWordCount(),
});
registerCommand({
  id: 'find-in-pdf',
  title: 'Find in the PDF',
  category: 'action',
  shortcut: 'Ctrl Shift F',
  run: () => openPdfFind(),
});
// ---------------------------------------------------------------------------------------------
// S14.3c: comments. Kept by Rust in the document's Git history, or on this computer where it has none
// (S18.15); nothing here sends them anywhere.
// ---------------------------------------------------------------------------------------------

/** Read every comment. One that cannot be read answers with a sentence, kept as `comments.error` and
 * shown in place of the list rather than as a failure. */
export async function refreshComments(): Promise<void> {
  if (!app.project) {
    comments.rows = null;
    comments.error = null;
    return;
  }
  try {
    const list = await ipc.commentsList();
    comments.rows = list.rows;
    comments.keptHere = list.keptHere;
    comments.error = null;
  } catch (error) {
    comments.rows = null;
    comments.error = String(error);
  }
}

/** Begin a comment on the current selection: open the view with a box to write in. */
export function startComment(): void {
  const doc = app.activeDoc;
  const path = app.activePath;
  const selection = selectionInActiveFile();
  if (!doc || !path || !selection) {
    app.notice = 'Select some text first, then add a comment.';
    return;
  }
  const text = doc.text();
  const quote = text.slice(selection.from, selection.to);
  if (!quote.trim()) {
    app.notice = 'Select some text first, then add a comment.';
    return;
  }
  app.notice = null;
  comments.draft = { file: path, from: selection.from, to: selection.to, text, quote };
  comments.body = '';
  showActivityView('comments');
}

export function cancelComment(): void {
  comments.draft = null;
  comments.body = '';
}

/** Save the comment being written. The buffer's text goes along, so the comment is anchored to
 * what the author was looking at, saved or not. */
export async function saveComment(): Promise<void> {
  const draft = comments.draft;
  const body = comments.body.trim();
  if (!draft || !body || comments.saving) return;
  comments.saving = true;
  try {
    await ipc.commentAdd(draft.file, draft.text, draft.from, draft.to, body);
    cancelComment();
    await refreshComments();
  } catch (error) {
    app.notice = String(error);
  } finally {
    comments.saving = false;
  }
}

export async function setCommentResolved(row: CommentRow, resolved: boolean): Promise<void> {
  try {
    await ipc.commentSetResolved(row.id, resolved);
    await refreshComments();
  } catch (error) {
    app.notice = String(error);
  }
}

/** Open the comment's file and move to its words. A comment whose words are gone opens its file
 * and says so, rather than landing on a line that merely used to matter. */
export async function jumpToComment(row: CommentRow): Promise<void> {
  if (row.state === 'fileMissing') return;
  await openFile(row.file);
  const doc = app.activePath === row.file ? app.activeDoc : null;
  if (!doc) return;
  const text = doc.text();
  const found = locateInBuffer(text, row);
  if (!found) {
    app.notice = 'The text this comment was about is not in the file any more.';
    return;
  }
  jumpToLine(lineAt(text, found.from));
}

registerCommand({
  id: 'comment-on-selection',
  title: 'Comment on selection…',
  category: 'action',
  run: () => startComment(),
});
registerCommand({
  id: 'view-comments',
  title: 'Comments',
  category: 'action',
  run: () => showActivityView('comments'),
});

// S11.4d (A10): the commonest comparison, with no clicking.
registerCommand({
  id: 'show-snapshots',
  title: 'Recover an earlier version…',
  category: 'action',
  run: () => showSnapshots(),
});
registerCommand({
  id: 'next-problem',
  title: words.problemList.next,
  category: 'action',
  shortcut: 'F8',
  run: () => void goToProblem(1),
});
registerCommand({
  id: 'previous-problem',
  title: words.problemList.previous,
  category: 'action',
  shortcut: 'Shift F8',
  run: () => void goToProblem(-1),
});
registerCommand({
  id: 'clone-repository',
  title: 'Get a document from GitHub or a Git address…',
  category: 'action',
  withoutDocument: true,
  run: () => showCloneWindow(),
});
registerCommand({
  id: 'share-live',
  title: 'Share this document, live…',
  category: 'action',
  run: () => showShareWindow(),
});
registerCommand({
  id: 'join-live',
  title: 'Join a live session…',
  category: 'action',
  run: () => showJoinWindow(),
});
registerCommand({
  id: 'compare-previous-commit',
  title: 'Compare with previous commit',
  category: 'action',
  run: () => compareWithPreviousCommit(),
});
registerCommand({
  id: 'allow-shell-escape',
  title: "Allow shell escape (let this folder's documents run programs)…",
  category: 'action',
  run: () => void allowShellEscape(),
});
registerCommand({
  id: 'disallow-shell-escape',
  title: "Disallow shell escape for this folder",
  category: 'action',
  run: () => void disallowShellEscape(),
});
registerCommand({
  id: 'toggle-focus-mode',
  title: 'Toggle focus mode',
  category: 'action',
  run: () => toggleFocusMode(),
});
registerCommand({
  id: 'toggle-typewriter-mode',
  title: 'Toggle typewriter mode',
  category: 'action',
  run: () => toggleTypewriterMode(),
});
// The drawer and the raw log from the keyboard (S6.3). "Raw log one click away" has to hold with
// the drawer closed too — a clean build closes it — and the palette is that one action.
registerCommand({
  id: 'toggle-drawer',
  title: 'Show or hide the problems',
  category: 'action',
  run: () => toggleDrawer(),
});
registerCommand({
  id: 'show-raw-log',
  title: 'Show raw log',
  category: 'action',
  run: () => {
    app.drawerOpen = true;
    if (!app.showRawLog) void toggleRawLog();
  },
});

/** Flip focus mode (S4.5): dim every paragraph but the one under the cursor. No chord in
 * `shortcuts.ts` reaches this yet — command palette only, following S4.3's own "Open folder…"
 * entry, which also has no raw keybinding beyond the ones already listed there. */
export function toggleFocusMode(): void {
  app.focusModeEnabled = !app.focusModeEnabled;
}

/** Flip typewriter mode (S4.5): keep the cursor's line vertically centred. Independent of focus
 * mode — either, both, or neither can be on. */
export function toggleTypewriterMode(): void {
  app.typewriterModeEnabled = !app.typewriterModeEnabled;
}

// ---- What is left to fill in (S11.12) ---------------------------------------------------------

/** One timer per file, so typing in two tabs does not cancel the other's recount. */
const placeholderTimers = new Map<string, ReturnType<typeof setTimeout>>();

function setPlaceholdersFor(path: string, lines: number[]): void {
  const next = new Map(placeholders.byFile);
  if (lines.length > 0) next.set(path, lines);
  else next.delete(path);
  placeholders.byFile = next;
}

/** An open file changed: recount it shortly, off the keystroke path (DESIGN.md §2). The buffer is
 * the truth for an open file, not the disk, so a marker deleted a moment ago is already gone. */
function schedulePlaceholderRefresh(path: string): void {
  const pending = placeholderTimers.get(path);
  if (pending) clearTimeout(pending);
  placeholderTimers.set(
    path,
    setTimeout(() => {
      placeholderTimers.delete(path);
      const doc = manager.get(path);
      if (doc) setPlaceholdersFor(path, findPlaceholderLines(doc.text()));
    }, 200),
  );
}

/** A file that is not open changed on disk (git checkout, another editor): read it again. */
async function refreshPlaceholdersOnDisk(path: string, exists: boolean): Promise<void> {
  try {
    setPlaceholdersFor(path, exists ? findPlaceholderLines(await ipc.readFile(path)) : []);
  } catch {
    // A transient read failure is not an answer; the next event will bring another.
  }
}

/** Count the markers in every `.tex` file of the project: the buffer for an open file, the disk
 * for the rest. A project opened in the meantime wins, so a slow read cannot paint the old
 * project's count onto the new one. */
export async function refreshPlaceholders(): Promise<void> {
  const project = app.project;
  if (!project) return;
  const found = new Map<string, number[]>();
  await Promise.all(
    texPathsOf(project.tree).map(async (path) => {
      try {
        const text = manager.get(path)?.text() ?? (await ipc.readFile(path));
        const lines = findPlaceholderLines(text);
        if (lines.length > 0) found.set(path, lines);
      } catch {
        // An unreadable file has no placeholders we can count.
      }
    }),
  );
  if (app.project === project) placeholders.byFile = found;
}

/** *Go to next placeholder* (`F8`): the next `% FILL IN:` after the cursor, across the project's
 * files, wrapping round. `fromStart` ignores the cursor, for a project that has just been made. */
export async function goToNextPlaceholder(fromStart = false): Promise<void> {
  const project = app.project;
  if (!project) return;
  const order = orderedTexFiles(project.documentFiles, texPathsOf(project.tree));
  const from = !fromStart && app.activePath ? { path: app.activePath, line: placeholders.cursorLine } : null;
  const target = nextPlaceholder(order, placeholders.byFile, from);
  if (!target) {
    app.notice = 'Nothing left to fill in.';
    return;
  }
  await openFile(target.path);
  if (app.activePath === target.path) jumpToLine(target.line);
}

/** Open the one list on one kind of problem (a counter was clicked), or on every kind (S21.9). */
export function showProblems(kind: Kind | null): void {
  problemList.kind = kind;
  app.drawerOpen = true;
  showPane('write');
}

/**
 * F8 and Shift F8 (S21.9): the next problem in reading order, or the one before, across files, wrapping round. Within
 * the kind the open list shows; with no kind chosen, every counted problem and every `% FILL IN:` placeholder
 * together, as F8 visited placeholders alone before (S11.12). A file that is not there has nowhere to go, so it is
 * not visited.
 */
export async function goToProblem(direction: 1 | -1): Promise<void> {
  if (!app.project) return;
  const order = readingOrder();
  const kind = app.drawerOpen ? problemList.kind : null;
  const problems = currentProblems().filter(
    (problem) => (kind === null ? COUNTED.includes(problem.kind as Kind) : problem.kind === kind) && problem.finding?.jump.kind !== 'missingFile',
  );
  const spots: Spot[] =
    kind === null
      ? withPlaceholders(problems, placeholders.byFile, order)
      : problems.map((problem) => ({ file: problem.file, line: problem.line, problem }));
  const from = app.activePath ? { file: app.activePath, line: placeholders.cursorLine } : null;
  const target = nextSpot(spots, order, from, direction);
  if (!target) {
    app.notice = kind === null ? words.problemList.nothingLeft : words.problemList.noneOf(words.problemList.kinds[kind]);
    return;
  }
  if (target.problem?.diagnostic) return jumpToDiagnostic(target.problem.diagnostic);
  if (target.problem?.finding) return jumpToFinding(target.problem.finding);
  if (target.file === null) return;
  await openFile(target.file);
  if (app.activePath === target.file && target.line !== null) jumpToLine(target.line);
}

export function jumpToLine(line: number): void {
  showPane('write');
  app.jumpRequest = { line, nonce: ++jumpNonce };
}

let syncTexNonce = 0;
let pdfFindNonce = 0;

/** Ask the PDF pane to open its search bar. The pane does the rest (`PdfPane.svelte`); this is the part
 * the shortcut and the palette share. */
export function openPdfFind(): void {
  showPane('pdf');
  app.pdfFindRequest = { nonce: ++pdfFindNonce };
}

/**
 * SyncTeX forward search (S3.4): the cursor's line in the active file to a spot in the PDF.
 * Its one caller is the Ctrl-Alt-J key (`editor/synctex.ts`), an explicit command, so a miss says
 * why — "There is no PDF yet", or "Nothing in the PDF comes from line 7" over a blank line — the
 * way `syncTexInverse` does for a double-click (R6.18). A key that does nothing and says nothing
 * looks broken. If forward search is ever run on cursor movement, give that caller its own quiet
 * entry point; do not make this one silent again. `PdfPane.svelte` is what turns the request into
 * a scroll.
 */
export async function syncTexForward(relativePath: string, line: number): Promise<void> {
  if (!app.project) return;
  try {
    const hit = await ipc.synctexForward(relativePath, line, app.pdfDraftOf !== null);
    showPane('pdf');
    app.syncTexScrollRequest = { page: hit.page, x: hit.x, y: hit.y, nonce: ++syncTexNonce };
  } catch (error) {
    app.notice = String(error);
  }
}

/**
 * SyncTeX inverse search (S3.5): a double-click in the PDF, in PDF points, to a source line —
 * opening the file first if it has no tab yet (S2.3's `openFile` already does that, so this adds
 * nothing beyond the coordinate translation `synctex_inverse` did in Rust).
 */
export async function syncTexInverse(page: number, x: number, y: number): Promise<void> {
  if (!app.project) return;
  try {
    const hit = await ipc.synctexInverse(page, x, y, app.pdfDraftOf !== null);
    if (!hit.file) return; // resolved outside the project (a package's own file); nothing to open
    if (app.activePath !== hit.file) await openFile(hit.file);
    jumpToLine(hit.line);
  } catch (error) {
    app.notice = String(error);
  }
}

/** Which tab a diagnostic belongs to, and where in it. The rule itself lives in `drawer.ts` (S6.3)
 * so the gutter and the drawer's grouping apply the same one; this only supplies the current
 * project's root and the files it has (E1: its include graph and its file tree both, since a
 * project's own `.sty` is a tab the author can open though no `\input` names it). */
function placeOf(diagnostic: Diagnostic) {
  return diagnosticPlace(diagnostic, app.project?.rootFile ?? null, app.projectFiles);
}

/**
 * Go to where a diagnostic points, in the file it actually happened in (S5.6's `Diagnostic.file`,
 * finally read by something — S2.7's own comment on the gutter has named this gap since sprint 2).
 *
 * When a package raised the error (E1) there is no line to go to — TeX's number is a line of the
 * package — but the author's file that loaded it is known, so that file comes to the front and the
 * cursor stays where it was. A diagnostic that simply has no line, in a file of its own, still
 * goes nowhere.
 */
export async function jumpToDiagnostic(diagnostic: Diagnostic): Promise<void> {
  const place = placeOf(diagnostic);
  // A lost letter has no line: its first place is found by the letter itself (S20.8).
  if (diagnostic.letter) {
    if (lostInReferences(diagnostic)) {
      app.notice = words.lostLetters.inReferences;
      return;
    }
    if (place.file && app.activePath !== place.file) await openFile(place.file);
    const text = manager.get(place.file ?? app.activePath ?? '')?.text();
    // No text: the file could not be opened, and `openFile` has said why. Blaming the letter would be wrong.
    if (text === undefined) return;
    const first = lostLetterRanges(text, diagnostic.letter)[0];
    if (first === undefined) app.notice = words.lostLetters.notTyped;
    else jumpToLine(lineAtOffset(text, first.from));
    return;
  }
  if (place.line === null && place.raisedIn === null) return;
  if (place.file && app.activePath !== place.file) await openFile(place.file);
  if (place.line !== null) jumpToLine(place.line);
}

/**
 * Go to where a bibliography health finding (S8.3) points: a `.tex` line for an undefined
 * citation, or a `.bib` entry's span otherwise. A span is bytes, not the UTF-16 units `jumpToLine`
 * ultimately drives CodeMirror with, so a `BibEntry` jump opens the file (if it is not already the
 * active tab) and reads *that* file's just-opened text to convert — the same "open, then use the
 * text that came back" order `openFile` itself already applies, since the file may not have been
 * open at all before this call.
 */
export async function jumpToFinding(finding: Finding): Promise<void> {
  const { jump } = finding;
  if (jump.kind === 'missingFile') return; // S8.6: the file is not on disk; there is nothing to open
  if (jump.kind === 'texLine') {
    if (app.activePath !== jump.file) await openFile(jump.file);
    jumpToLine(jump.line);
    return;
  }
  if (app.activePath !== jump.file) await openFile(jump.file);
  const doc = manager.get(jump.file);
  if (!doc) return; // open failed; openFile already left a notice
  // Rust counted the byte offset in the file on disk, so the line is found in the text as the disk has it.
  jumpToLine(lineAtByteOffset(doc.textAsOnDisk(), jump.span.start));
}

/**
 * Apply a rule's one-click fix (S5.5's `Fix`, S6.2 makes it real): open the diagnosed file if
 * needed, then hand the line and the fix to the document's own `applyFix`, which does the actual
 * find/replace through its Y.Doc transaction — the same path every keystroke takes, so Ctrl-Z
 * undoes it and the 700 ms save debounce picks it up like any other edit. Requires a real target
 * file: a diagnostic with no `file` and no project root to fall back to could only guess which
 * tab to edit, and DESIGN.md §5.2's "a fix may only be automatic when it cannot be wrong" applies
 * exactly as hard to picking the file as to picking the edit. Returns whether the fix actually
 * applied, and leaves a notice rather than silently doing nothing when it did not — the same
 * shape `openFile`'s own failure path already uses.
 */
export async function applyDiagnosticFix(diagnostic: Diagnostic): Promise<boolean> {
  const fix = diagnostic.fix;
  // The place's line, not `diagnostic.line`: when a package raised the error the line is the
  // package's and `placeOf` has already dropped it (E1), so no edit is aimed at the wrong text.
  const { file: target, line } = placeOf(diagnostic);
  if (!fix || line === null) return false;
  if (!target) return false;
  if (app.activePath !== target) await openFile(target);
  const doc = manager.get(target);
  if (!doc) return false;
  const applied = doc.applyFix(line, fix);
  if (applied) {
    jumpToLine(line);
  } else {
    app.notice = `Could not find "${fix.find}" on line ${line} of ${target} — nothing was changed.`;
  }
  return applied;
}

/** Read `main.log` into `app.rawLog`. A read failure becomes the view's own text rather than a
 * notice: the author asked to see the log, so the place they are looking is where the answer
 * goes, even when the answer is "there is no log yet". */
async function refreshRawLog(): Promise<void> {
  try {
    app.rawLog = await ipc.readLog();
  } catch (error) {
    app.rawLog = String(error);
  }
}

export async function toggleRawLog(): Promise<void> {
  app.showRawLog = !app.showRawLog;
  if (app.showRawLog) await refreshRawLog();
}

/**
 * The per-card "Raw log" (S6.3): open the drawer on the raw view, scrolled to TeX's own words for
 * this one diagnostic. Where those words are is `drawer.ts`'s `locateInLog`, run by the view over
 * the log text once it has it; this only says which words to look for. The one place a raw TeX
 * line is shown, and only ever on request (DESIGN.md §2, commitment 3).
 */
export async function showRawLogFor(diagnostic: Diagnostic): Promise<void> {
  showPane('write');
  app.drawerOpen = true;
  app.showRawLog = true;
  app.rawLogFocus = { rawMessage: diagnostic.rawMessage, nonce: (app.rawLogFocus?.nonce ?? 0) + 1 };
  await refreshRawLog();
}

/** Show or hide the drawer. The toolbar button and the palette command both come here rather than
 * flipping `app.drawerOpen` themselves, so a later rule about opening it (say, never over a
 * conflict bar) has one place to live. */
export function toggleDrawer(): void {
  // It is under the text. Where that is out of sight, an open drawer is not there to be closed.
  const outOfSight = folded() && app.pane !== 'write';
  app.drawerOpen = outOfSight || !app.drawerOpen;
  if (app.drawerOpen) showPane('write');
}

/** Change part of the drawer's filter (S6.3), leaving the rest as it was. */
export function setDrawerFilter(change: Partial<DrawerFilter>): void {
  app.drawerFilter = { ...app.drawerFilter, ...change };
}

/** Keep the author's buffer and overwrite the disk, or take the disk version into the buffer. */
export async function resolveConflict(choice: 'keep-mine' | 'load-disk'): Promise<void> {
  const conflict = app.conflict;
  app.conflict = null;
  const doc = conflict ? manager.get(conflict.path) : undefined;
  if (!conflict || !doc) return;
  // The bar has been holding the 700 ms debounce back so that it could not answer for the
  // author. They have answered now, so writing is allowed again either way.
  doc.releaseSaves();
  if (choice === 'keep-mine') {
    // Force a write even if the debounce has not fired; the write is remembered, so the
    // watcher will not report it back as another external change.
    await doc.save();
  } else if (await doc.applyExternal(conflict.diskText)) {
    await tellServerTextArrivedFromDisk(conflict.path);
    await triggerCompile();
  } else {
    // Typing overtook the load again. The choice is not made: put the bar back, saves held.
    doc.holdSaves();
    app.conflict = conflict;
  }
}

/** The last *full* build's PDF (S9.9). `app.pdfUrl` may be a draft's instead; when the full build
 * the draft stood in for fails, this is what goes back on screen — a draft is only ever a stand-in
 * for a finished build, so it never outlives the build it was drafted beside. */
let fullPdfUrl: string | null = null;

// ---- The picture of page one, for Home (S17.15) -------------------------------------------------

/** As wide as it is ever shown, on a screen with two pixels to each CSS one. */
const PICTURE_WIDTH = 320;

let drawFirstPage: ((url: string, width: number) => Promise<Blob | null>) | null = null;

/** Whoever has the PDF open says how to draw its first page; `null` when it no longer has. */
export function drawsFirstPage(draw: typeof drawFirstPage): void {
  drawFirstPage = draw;
}

const pictures = new PagePictures(
  async () => {
    const epoch = projectEpoch;
    const [folder, url] = [app.project?.rootDir, fullPdfUrl];
    const png = folder && url ? await drawFirstPage?.(url, PICTURE_WIDTH) : null;
    if (!folder || !png) return;
    const bytes = new Uint8Array(await png.arrayBuffer());
    if (epoch !== projectEpoch) return; // it may be the new document that was drawn
    // `btoa` takes a string with one character to each byte.
    await ipc.savePagePicture(folder, btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')));
  },
  () => app.pdfUrl !== null && app.pdfUrl === fullPdfUrl && !compare.mode && app.compile.phase === 'ok',
);

/** Put the last full build back on screen, if a draft is standing in for it. */
function withdrawDraft(): void {
  if (app.pdfDraftOf === null) return;
  app.pdfDraftOf = null;
  app.pdfUrl = fullPdfUrl;
}

/** Read the document's title again (S17.3): the text that was just built may have a new one. Silent on
 * failure, as a title is never a reason to interrupt. */
async function refreshTitle(): Promise<void> {
  const epoch = projectEpoch;
  const title = await ipc.documentTitle().catch(() => null);
  if (title === null || epoch !== projectEpoch || !app.project || app.project.title === title) return;
  app.project = { ...app.project, title };
  nameWindow(title);
}

/** The window is called after the document (S17.5). A window system that refuses loses nothing else. */
function nameWindow(title: string): void {
  void ipc.setWindowTitle(`${title} - Abstract-Tex`).catch(() => {});
}

/** What this build has said it is fetching. A part that does not come is said again for each attempt. */
const partsSaid = new Set<string>();

function handleCompileEvent(event: CompileEvent): void {
  // A build of the project that was open before this one (R6.6): its PDF and its errors are not
  // this project's, whatever stage it has reached.
  if (event.generation <= newestBuildOfAProjectLeft) return;
  switch (event.status) {
    case 'started':
      partsSaid.clear();
      app.compile = {
        phase: 'running',
        generation: event.generation,
        startedAt: Date.now(),
        durationMs: null,
        diagnostics: [],
        message: null,
        stderr: '',
        progress: null,
        partsFetched: 0,
        reason: null,
      };
      break;
    case 'progress':
      // Superseded builds keep streaming lines after a newer one has already started; a stale
      // line would flash "Downloading…" from a build nobody is waiting on any more.
      if (event.generation !== app.compile.generation) return;
      partsSaid.add(event.message);
      app.compile = { ...app.compile, progress: event.message, partsFetched: partsSaid.size };
      break;
    case 'finished': {
      if (event.generation < app.compile.generation) return; // superseded
      app.compile = {
        phase: event.success ? 'ok' : 'error',
        generation: event.generation,
        startedAt: app.compile.startedAt,
        durationMs: event.durationMs,
        diagnostics: event.diagnostics,
        message: null,
        stderr: event.stderr,
        progress: null,
        partsFetched: 0,
        reason: null,
      };
      if (event.success && event.pdfPath) {
        // The query string defeats the webview's cache; the path itself never changes.
        app.pdfUrl = `${ipc.assetUrl(event.pdfPath)}?v=${event.generation}`;
        fullPdfUrl = app.pdfUrl;
        app.pdfDraftOf = null;
        app.hasPdf = true;
        void refreshTitle();
        pictures.buildFinished();
      } else {
        withdrawDraft();
      }
      // A failed build opens the drawer; a clean build closes it (never shouting when nothing
      // is wrong, DESIGN.md §6). The raw log view is never the default.
      // A successful build is followed by a snapshot, taken off the build's path (`take_snapshot`);
      // the list, if it is on screen, learns about it a moment later (S11.6).
      if (event.success) setTimeout(() => void (app.activityView === 'source-control' && refreshSnapshots()), 1_500);
      app.drawerOpen = !event.success;
      if (event.success) app.showRawLog = false;
      // The excerpt a card asked the raw view to highlight belonged to the log this build just
      // overwrote; and if the raw view is still showing, what it shows must be the new log, not
      // the one read when it was opened (`bugs-issues-fixes.md`, S6.3).
      app.rawLogFocus = null;
      if (app.showRawLog) void refreshRawLog();
      break;
    }
    case 'draft':
      // Only while this very build still runs. Rust already never sends a draft after its
      // `finished`; this also keeps a draft from a superseded generation off the screen.
      if (event.generation !== app.compile.generation || app.compile.phase !== 'running') return;
      app.pdfUrl = `${ipc.assetUrl(event.pdfPath)}?v=${event.generation}-draft`;
      app.pdfDraftOf = event.chapter;
      break;
    case 'failed':
      if (event.generation < app.compile.generation) return;
      withdrawDraft();
      app.compile = {
        ...app.compile,
        phase: 'failed',
        generation: event.generation,
        message: event.message,
        progress: null,
        reason: event.reason,
      };
      app.drawerOpen = true;
      break;
  }
}

async function handleFsEvent(event: FsEvent): Promise<void> {
  const project = app.project;
  if (!project) return;
  const relative = toRelative(event.path, project.rootDir);
  if (relative === null) return;

  scheduleTreeRefresh();
  // Rust adds `.pdf` to a name that has no ending.
  const isSavedPdf = [pdfSavedAt, `${pdfSavedAt}.pdf`].some((saved) => toRelative(saved, project.rootDir) === relative);
  if (!isSavedPdf) changedSinceBuild = true;

  settingsMayHaveChanged(relative);
  if (relative.endsWith('.tex')) scheduleDocumentCount();
  await reconcileOpenDocument(relative, event.exists);
  if (relative.endsWith('.tex') && !manager.isOpen(relative)) void refreshPlaceholdersOnDisk(relative, event.exists);

  // A compile input changed by something else (git checkout, another editor): recompile. Not
  // while this very file is waiting on an answer, though — building one version of the file
  // while the author is being asked which version they want is noise on top of a question.
  // `shouldCompileFor` (S4.1) is what keeps a change to a `.tex` file nothing includes from
  // triggering a rebuild, while still recompiling for every `.tex` when the include graph
  // doesn't fully resolve — see its own doc comment for why that is the safe default.
  const waitingOnThisFile = app.conflict?.path === relative;
  if (event.exists && shouldCompileFor(relative, project) && !waitingOnThisFile) await triggerCompile();
}

/**
 * Fold one filesystem event into whichever open tab it is about, following the table in
 * `document.ts`. Any tab can receive this, not only the active one — S2.3 keeps every open
 * file's `Y.Doc` alive, and disk does not know or care which tab has focus.
 *
 * Saves are held across the whole of it. Reading the disk and diffing are both `await`s, and a
 * 700 ms debounce firing inside that window would write the buffer out to the file we are in
 * the middle of reconciling — turning the question this function may be about to ask into the
 * automatic merge DESIGN.md §5.6 forbids. They stay held while a conflict bar is on screen,
 * and `resolveConflict` releases them.
 */
async function reconcileOpenDocument(relative: string, existsOnDisk: boolean): Promise<void> {
  const doc = manager.get(relative);
  if (!doc) return; // not open in any tab; the tree refresh was the point

  doc.holdSaves();
  let keepHeldForConflict = false;
  try {
    let diskText: string | null = null;
    if (existsOnDisk) {
      try {
        await doc.whenWritten();
        diskText = await ipc.readFile(relative);
      } catch (error) {
        // A transient read failure is not an answer; the next event will bring another. A file that
        // is no longer UTF-8 is different (R7.8): nothing later changes that, and this tab still holds
        // the text from before, which the next save would write over what arrived on disk. Rust's
        // sentence for it contains "not saved as UTF-8" (`project::read_text`; a Rust test pins it).
        if (String(error).includes('not saved as UTF-8')) {
          tellOfText(`${relative} changed on disk and was not reloaded. ${String(error)} The tab still holds the text from before; saving it will replace the file on disk.`);
        }
        return;
      }
    }

    const decision = decideExternalChange({
      isOpenFile: true,
      existsOnDisk,
      sameAsBuffer: diskText !== null && doc.matchesDisk(diskText),
      bufferDirty: doc.dirty,
    });

    // `apply` and `conflict` are the two rows that need the disk text, and the table only
    // reaches them when the file exists — which is exactly when the read above ran. The
    // `!== null` guards are there so that stays true for the type checker as well as the
    // reader; neither of them can be false in practice.
    switch (decision) {
      case 'ignore':
        break;
      case 'apply':
        if (diskText !== null) {
          if (await doc.applyExternal(diskText)) {
            await tellServerTextArrivedFromDisk(relative);
          } else {
            // The author typed through every attempt, so the buffer is no longer clean and the
            // change cannot be folded in under them: the same question as a dirty buffer, asked
            // the same way, with saves held so nothing answers it for them (R4.6).
            askWhichToKeep({ path: relative, diskText });
            keepHeldForConflict = true;
          }
        }
        break;
      case 'conflict':
        // Stop the loop here; the author decides (DESIGN.md §5.6). Bring the tab to the front
        // so the bar is not about to ask a question over a file nobody is looking at.
        if (diskText !== null) {
          askWhichToKeep({ path: relative, diskText });
          keepHeldForConflict = true;
        }
        break;
      case 'vanished':
        // The text is still the author's and we will not throw it away. Releasing before
        // forgetting the disk state means an unsaved buffer writes itself back where the file
        // was, which is the outcome that loses nothing, while a clean buffer only goes dirty
        // and waits for Ctrl S instead of silently resurrecting a file someone just deleted.
        doc.releaseSaves();
        doc.forgetDiskState();
        tellOfText(`${relative} is no longer on disk. The text is still in the editor — save it to write the file back.`);
        break;
    }
  } finally {
    if (!keepHeldForConflict) doc.releaseSaves();
  }
}

/** Put the question up, with its tab in front. On the start screen it is said that there is one. */
function askWhichToKeep(conflict: Conflict): void {
  app.conflict = conflict;
  app.activePath = conflict.path;
  if (startScreen.visible) tell(words.changedElsewhere(conflict.path));
}

/** Read the file tree again in a moment. Also for a file the app wrote itself, which the watcher does not report:
 * the generated references file (S21.7). */
export function scheduleTreeRefresh() {
  if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
  treeRefreshTimer = setTimeout(async () => {
    treeRefreshTimer = null;
    try {
      const root = app.project?.rootFile;
      app.project = await ipc.refreshTree();
      if (app.project.rootFile !== root) void readSettings();
    } catch {
      /* the project may have been closed meanwhile */
    }
  }, 250);
}
