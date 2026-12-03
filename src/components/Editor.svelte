<script lang="ts">
  import type { EditorView } from '@codemirror/view';
  import { untrack } from 'svelte';
  import { app } from '../lib/state.svelte';
  import { bibliography } from '../lib/bibliography.svelte';
  import {
    liveAwarenessFor,
    lspCompletion,
    lspDiagnosticsFor,
    lspGoToDefinition,
    lspHover,
    pasteCite,
    toldOfWordPaste,
    reportSelection,
    resolveConflict,
    syncTexForward,
  } from '../lib/controller.svelte';
  import { live } from '../lib/live.svelte';
  import { look } from '../lib/look.svelte';
  import { startScreen } from '../lib/start.svelte';
  import { factsMayHaveChanged, setActiveView } from '../lib/editor/active-view.svelte';
  import { chooseLabelFor, chooseReferenceFor, dropPictures, findByDoiFor, format, pastePicture, pasteSheet, pictureFromClipboard, readDocumentLabels, sheetTooBig } from '../lib/format-controller.svelte';
  import { ipc } from '../lib/ipc';
  import { dropPlace, picturesChanged, showDropAt } from '../lib/editor/pictures';
  import { picturesAmong } from '../lib/editor/picture-paste';
  import { createEditor, goToLine, setFocusMode, setPicturesShown, setTypewriterMode, setWriting } from '../lib/editor/setup';
  import { applyDiagnostics, applyLspDiagnostics } from '../lib/editor/diagnostics';
  import { applyMissing, missingFrom } from '../lib/editor/references-marks';
  import { diagnosticsForFile } from '../lib/drawer';
  import { isCitingSource } from '../lib/paths';
  import { citeThenLsp } from '../lib/editor/cite';
  import { lspCompletionSource } from '../lib/editor/completion';
  import { git } from '../lib/git.svelte';
  import { placeholders } from '../lib/placeholders.svelte';
  import { assistant } from '../lib/assistant.svelte';
  import ConflictResolver from './ConflictResolver.svelte';
  import SavedPdfNotice from './SavedPdfNotice.svelte';
  import Drawer from './Drawer.svelte';
  import Tabs from './Tabs.svelte';
  import { selectionChanged } from '../lib/word-count.svelte';

  let host: HTMLDivElement | undefined = $state();
  // `$state.raw` rather than a plain `let` so the gutter effect below re-runs when a tab switch
  // replaces the view; raw because CodeMirror's view must never be proxied.
  let view = $state.raw<EditorView | null>(null);

  /** Whether the word count was last told of a selection. The cursor moves on every key, and with
   * nothing selected the count must hear nothing then: nothing new runs on a keystroke (S20.6). */
  let toldOfSelection = false;
  function reportSelectionToWordCount(path: string, from: number, to: number): void {
    // A `.bib` or `.sty` is not writing: its selection is not compared with the document's words.
    if (from === to || !isCitingSource(path)) {
      if (toldOfSelection) selectionChanged('');
      toldOfSelection = false;
      return;
    }
    toldOfSelection = true;
    selectionChanged(view?.state.sliceDoc(from, to) ?? '');
  }

  // Rebuild the editor whenever the open document changes — including switching tabs: each
  // open file keeps its own Y.Doc (S2.3), but only the active one has a live CodeMirror view.
  // CodeMirror owns everything inside `host`; Svelte only provides the element.
  $effect(() => {
    const doc = app.activeDoc;
    const path = app.activePath;
    if (!host || !doc || !path) return;
    // The teardown below assigns to `view`, and `view` is reactive state this component also
    // reads. An $effect that writes state it depends on re-runs itself forever
    // (effect_update_depth_exceeded), so the instance the teardown needs is held in a local
    // that is never read reactively; `view` is only ever *written* here, for the benefit of
    // the two effects below.
    //
    // The completion source, and the hover/definition requesters below, are all built fresh per
    // tab, closing over `path`, rather than reading `app.activePath` at call time: each runs
    // asynchronously and a tab switch mid-request must not silently redirect an in-flight query
    // to a different file.
    //
    // `citeThenLsp` (S7.3) wraps the LSP source rather than sitting beside it in a second
    // `override` entry: inside a `\cite{`-family argument it answers from the bibliography index
    // on its own and never calls the LSP source at all, so there is one popup at that position,
    // not TexLab's word completion competing with the reference list. `() => [...bibliography.
    // entries.values()]` reads the store fresh on every keystroke rather than closing over a
    // snapshot, the same freshness `citeSource`'s own doc comment requires.
    const completionSource = citeThenLsp(
      () => [...bibliography.entries.values()],
      lspCompletionSource((line, character) => lspCompletion(path, line, character)),
    );
    const hoverRequest = (line: number, character: number) => lspHover(path, line, character);
    const definitionRequest = (line: number, character: number) => lspGoToDefinition(path, line, character);
    const forwardSearchRequest = (line: number) => void syncTexForward(path, line);
    // S14.2c: reading `live.status` here, even though only its *presence* is used, is what makes
    // this effect re-run — and so rebuild the editor with or without awareness — the moment a
    // live session starts or ends on this document; `live.status` is itself written only by the
    // controller, same as every other piece of `app` this effect depends on.
    const awareness = live.status.has(path) ? liveAwarenessFor(path) : null;
    const created = createEditor(
      host,
      doc,
      completionSource,
      hoverRequest,
      definitionRequest,
      forwardSearchRequest,
      // `untrack`: these two are only the *initial* values. Reading them as ordinary dependencies
      // made this whole effect re-run, and rebuild the editor from scratch, every time either
      // mode was toggled, which threw the cursor back to line 1. The two effects below push later
      // changes into the live view's compartments without rebuilding anything.
      untrack(() => app.focusModeEnabled),
      untrack(() => app.typewriterModeEnabled),
      // Paste-to-cite only where a citation is being written: in a `.bib` a pasted DOI is a field's text.
      isCitingSource(path) ? pasteCite : undefined,
      (line) => (placeholders.cursorLine = line),
      (from, to) => {
        reportSelection(path, from, to);
        reportSelectionToWordCount(path, from, to);
      },
      awareness,
      isCitingSource(path) ? toldOfWordPaste : undefined,
      { press: format, moved: factsMayHaveChanged },
      isCitingSource(path),
      isCitingSource(path) ? untrack(() => look.writing) : 'typewriter',
      isCitingSource(path) ? { paste: pastePicture, fromClipboard: pictureFromClipboard } : undefined,
      isCitingSource(path) ? { paste: pasteSheet, tooBig: sheetTooBig } : undefined,
      isCitingSource(path)
        ? { findByDoi: findByDoiFor, chooseReference: chooseReferenceFor, chooseLabel: chooseLabelFor }
        : undefined,
    );
    view = created;
    setActiveView(created, path);
    created.focus();
    return () => {
      created.destroy();
      view = null;
      setActiveView(null, null);
      // A new view reports its selection only when the cursor moves, so what the last view reported
      // would otherwise stand for the next tab (R7.1; the controller also files it under its path).
      assistant.selection = null;
      // The same goes for the word count's: it must not say "120 of 2,345 words" about the next tab.
      selectionChanged('');
      toldOfSelection = false;
    };
  });

  $effect(() => {
    const request = app.jumpRequest;
    if (request && view) goToLine(view, request.line);
  });

  // S17.2: the shell was `inert` while a folder was being opened, which takes the focus away. The
  // counter is compared with the last one answered, so a new view alone never takes the focus.
  let focusAnswered = app.editorFocusRequest;
  $effect(() => {
    if (!view || app.editorFocusRequest === focusAnswered) return;
    focusAnswered = app.editorFocusRequest;
    view.focus();
  });

  // S4.5's two writing modes: the card that defined this loop did not list this file, but the
  // toggle lives in `app` (state.svelte.ts) and something has to push a changed value into the
  // live `EditorView`'s `Compartment` — the same "state changes, an effect applies it to the
  // view" shape `applyDiagnostics`/`applyLspDiagnostics` below already use. Reconfiguring is
  // idempotent, so these also run harmlessly once at view creation, in addition to the initial
  // values already passed into `createEditor`.
  $effect(() => {
    if (view) setFocusMode(view, app.focusModeEnabled);
  });
  // S19.5: files dropped on the text, where prose is written. While they are dragged a line shows the end
  // of the paragraph under the pointer, where they will go. Outside the text, nothing.
  $effect(() => {
    const current = view;
    const path = app.activePath;
    if (!current || !path || !isCitingSource(path)) return;
    let shown: number | null = null;
    const show = (at: number | null): void => {
      if (at !== shown) current.dispatch({ effects: showDropAt.of(at) });
      shown = at;
    };
    const unlisten = ipc.onFileDrop((drop) => {
      const at = drop.type === 'leave' ? null : dropPlace(current, drop.x, drop.y);
      show(drop.type === 'over' ? at : null);
      if (drop.type === 'drop' && at !== null) dropPictures(drop.paths, at, current);
    });
    return () => void unlisten.then((stop) => stop());
  });
  $effect(() => {
    if (view) setTypewriterMode(view, app.typewriterModeEnabled);
  });
  // S19.8: a small picture under each `\includegraphics` line of a `.tex` file, unless turned off; drawn
  // again when a picture file changes on the disk.
  $effect(() => {
    const path = app.activePath;
    if (view && path) setPicturesShown(view, path.toLowerCase().endsWith('.tex') && look.pictures);
  });
  $effect(() => {
    const current = view;
    if (!current) return;
    const unlisten = ipc.onFsChanged((event) => {
      if (picturesAmong([event.path]).pictures.length > 0) current.dispatch({ effects: picturesChanged.of(null) });
    });
    return () => void unlisten.then((stop) => stop());
  });
  // A new table's label must be free in the document's other files too: theirs are read when a file comes
  // to the front, as a table cannot wait for the disk.
  $effect(() => {
    if (app.activePath) void readDocumentLabels();
  });
  $effect(() => {
    const path = app.activePath;
    if (view && path) setWriting(view, isCitingSource(path) ? look.writing : 'typewriter');
  });

  // Gutter dots for the last build (S2.7), on the tab each diagnostic belongs to (S6.3): a
  // chapter's own dots on the chapter's tab, and the ones that named no file on the root's —
  // `diagnosticsForFile` applies the same rule the drawer's click and one-click fix use. Until
  // S6.3 every dot was drawn on the root file's tab, the only honest place before `Diagnostic.file`
  // existed (S5.6).
  $effect(() => {
    if (view) applyDiagnostics(view, diagnosticsForFile(app.compile.diagnostics, app.activePath, app.project?.rootFile ?? null, app.projectFiles));
  });

  // S21.10: purple under each key no reference has and each label nothing gives. Keys are the whole document's,
  // as are the labels a build could not find, so every file is told the same; each finds its own places.
  $effect(() => {
    const path = app.activePath;
    if (view && path && isCitingSource(path)) applyMissing(view, missingFrom(bibliography.index, app.compile.diagnostics));
  });

  // Gutter dots from the language server (S3.3b), in a second effect so a publish and a build
  // never clear each other's dots — `applyLspDiagnostics` writes its own CodeMirror field.
  //
  // Unlike the effect above this is not root-file-only: a `publishDiagnostics` names its own
  // URI, so the controller can answer for whichever tab is open.
  //
  // The rows themselves live in a plain, non-reactive store, so the only thing in `app` that
  // moves when the server publishes is `lspDiagnosticsVersion`, a counter. It is passed as an
  // argument rather than read and discarded, so the `$derived` depends on it visibly and no
  // later reader mistakes the subscription for dead code. Nothing here writes what it reads
  // (MEMORY: `effect_update_depth_exceeded`).
  const lspRows = $derived(lspDiagnosticsFor(app.activePath, app.lspDiagnosticsVersion));

  $effect(() => {
    if (view) applyLspDiagnostics(view, lspRows);
  });

  /** S11.2b: whether the active tab is a conflicted file. `openFile` still opens it normally — a
   * tab and a `Y.Doc` both exist — but CodeMirror never mounts over it while this is true;
   * `ConflictResolver` reads the file itself and is what the author sees instead. */
  const activeIsConflicted = $derived(app.activePath !== null && git.conflictedRows.some((row) => row.path === app.activePath));
</script>

<section class="editor-column">
  <Tabs />
  <div class="messages">
    {#if app.conflict}
      <div class="bar conflict" role="alert">
        <strong>{app.conflict.path}</strong> changed on disk while you had unsaved edits. Nothing has been merged.
        <span class="spacer"></span>
        <button onclick={() => void resolveConflict('keep-mine')}>Keep mine</button>
        <button class="primary" onclick={() => void resolveConflict('load-disk')}>Load from disk</button>
      </div>
    {/if}
    {#if !startScreen.visible}<SavedPdfNotice />{/if}
    {#if app.notice}
      <div class="bar notice" role="status">
        <span>{app.notice}</span>
        <span class="spacer"></span>
        {#if app.noticeAction}
          <button onclick={app.noticeAction.run}>{app.noticeAction.label}</button>
        {/if}
        <button class="ghost" aria-label="Dismiss" onclick={() => (app.notice = null)}>×</button>
      </div>
    {/if}
  </div>

  {#if activeIsConflicted}
    <ConflictResolver />
  {:else if app.activeDoc}
    <div class="editor-host" bind:this={host}></div>
  {:else}
    <div class="empty">
      <!-- With no document at all the start screen covers this (S17.4). -->
      <p>Pick a file on the left, or press <kbd>Ctrl</kbd> <kbd>P</kbd>.</p>
    </div>
  {/if}

  {#if app.drawerOpen}
    <Drawer />
  {/if}
</section>
