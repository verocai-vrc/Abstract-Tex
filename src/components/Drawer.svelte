<script lang="ts">
  // The diagnostics drawer: the application's conscience (DESIGN.md §6). One card per problem,
  // each a title and a couple of sentences from texlog's rule catalog (S2.6) — TeX's own words
  // are behind a "Raw log" button, never the default (DESIGN.md §2, rule 3). Clicking a card goes
  // to its line in its own file; a card whose rule carries a `Fix` (S5.5) also gets an "Apply fix"
  // button (S6.2).
  //
  // S6.3 (drawer v1): cards sit under a heading per file, errors before warnings within it; the
  // header carries a severity filter and a "this file" scope, each with live counts; every card
  // has its own "Raw log" that opens the transcript scrolled to that diagnostic's words. All of
  // the deciding — which file, what order, what the filter hides, where in the log — is in
  // `drawer.ts`, tested; this file only lays it out.
  import { app } from '../lib/state.svelte';
  import { compare } from '../lib/compare.svelte';
  import { assistant } from '../lib/assistant.svelte';
  import {
    allowShellEscape,
    applyDiagnosticFix,
    applyFindingFix,
    explainWithAssistant,
    jumpToDiagnostic,
    jumpToFinding,
    loadComparisonLog,
    retryComparisonWithSimplerMarkup,
    setDrawerFilter,
    showRawLogFor,
    toggleRawLog,
    triggerCompile,
    unlinkBibFile,
  } from '../lib/controller.svelte';
  import { diagnosticPlace, groupDiagnostics, locateInLog } from '../lib/drawer';
  import type { Diagnostic, Finding } from '../lib/ipc';
  import { COUNTED, countsOf, type Problem } from '../lib/problems';
  import { currentProblems, problemList } from '../lib/problems.svelte';
  import { findingsByFile } from '../lib/bibliography.svelte';
  import { words } from '../lib/words';

  const summary = $derived.by(() => {
    const c = app.compile;
    if (c.phase === 'failed') return 'The PDF could not be made.';
    if (c.phase === 'error') {
      const n = app.errorCount;
      if (n === 0) return 'The PDF could not be made.';
      return n === 1 ? '1 error kept the PDF from being made.' : `${n} errors kept the PDF from being made.`;
    }
    // Errors too: BibTeX's (E3) arrive on a build that succeeded, because the engine ignores them. Only what the
    // counter counts (S21.9): the small things are not "to look at".
    if (c.phase === 'ok' && counts.pdf > 0) {
      const n = counts.pdf;
      return n === 1 ? 'The PDF is up to date, with 1 thing to look at.' : `The PDF is up to date, with ${n} things to look at.`;
    }
    return 'The PDF is up to date.';
  });

  // S11.4d: a failed comparison's problems are shown in place of the live ones, under a heading
  // that says whose they are. They name files of the *export* (`main.tex` in a history folder),
  // never the author's tabs, so these cards neither jump nor offer a fix, and are not grouped by
  // the live build's filter. Leaving diff mode brings the live cards back untouched.
  const comparisonProblems = $derived(compare.view.phase === 'failed' ? compare.view : null);
  let showComparisonOutput = $state(false);

  const rootFile = $derived(app.project?.rootFile ?? null);
  const projectFiles = $derived(app.projectFiles);

  // S21.9: one list, by kind. The PDF's problems are the build's errors and lost letters, with LaTeX's minor
  // warnings under *Small things*; the references' are the index's findings and the log's broken cross-references.
  const problems = $derived(currentProblems());
  const counts = $derived(countsOf(problems));
  const kindShown = $derived(problemList.kind ?? (counts.pdf > 0 || counts.references === 0 ? 'pdf' : 'references'));
  const diagnosticsOf = (kind: Problem['kind']): Diagnostic[] =>
    problems.filter((problem) => problem.kind === kind && problem.diagnostic).map((problem) => problem.diagnostic!);
  const everyFile = $derived({ ...app.drawerFilter, severity: 'all' as const });
  const groups = $derived(groupDiagnostics(diagnosticsOf('pdf'), everyFile, app.activePath, rootFile, projectFiles));
  const smallGroups = $derived(groupDiagnostics(diagnosticsOf('small'), everyFile, app.activePath, rootFile, projectFiles));
  const smallCount = $derived(smallGroups.reduce((n, g) => n + g.diagnostics.length, 0));
  const shownCount = $derived(groups.reduce((n, g) => n + g.diagnostics.length, 0) + smallCount);
  const total = $derived(diagnosticsOf('pdf').length + diagnosticsOf('small').length);
  const referenceDiagnostics = $derived(diagnosticsOf('references'));
  /** The index's findings the list shows, by file, in reading order. */
  const findingGroups = $derived(
    findingsByFile(problems.filter((problem) => problem.kind === 'references' && problem.finding).map((problem) => problem.finding!)),
  );
  const referencesSummary = $derived(
    counts.references === 0
      ? words.problemList.noReferenceProblems
      : words.problemList.counter(counts.references, words.problemList.kinds.references),
  );

  // The raw view, split around the words the last "Raw log" click asked for (S6.3), so a `<mark>`
  // can wrap them. Three plain strings rather than markup built by hand: the log is untrusted
  // text and goes into text nodes only.
  const rawView = $derived.by(() => {
    const text = app.rawLog || app.compile.stderr || '(no output)';
    const focus = app.rawLogFocus;
    const range = focus && app.rawLog ? locateInLog(app.rawLog, focus.rawMessage) : null;
    if (!range) return { before: text, match: '', after: '' };
    return { before: text.slice(0, range.from), match: text.slice(range.from, range.to), after: text.slice(range.to) };
  });

  // Scroll the highlighted words into view once they are rendered. `mark` is set by `bind:this`
  // when the `{#if}` around it renders and cleared when it goes away; the effect reads only that
  // and the focus nonce, never writes either, so it cannot loop (MEMORY: effect_update_depth_exceeded).
  let mark: HTMLElement | undefined = $state();
  $effect(() => {
    const nonce = app.rawLogFocus?.nonce;
    if (mark && nonce !== undefined) mark.scrollIntoView({ block: 'center' });
  });

  function toggleComparisonOutput() {
    showComparisonOutput = !showComparisonOutput;
    if (showComparisonOutput) void loadComparisonLog();
  }

  function onFindingKeydown(event: KeyboardEvent, finding: Finding) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    void jumpToFinding(finding);
  }
  // As for a diagnostic's fix: the row is itself a "go there" button, so the fix must not jump a second time.
  function onApplyFindingFix(event: MouseEvent, finding: Finding) {
    event.stopPropagation();
    void applyFindingFix(finding);
  }

  /** What to call a group: the file as TeX spelled it, or an honest "we do not know". */
  function groupTitle(file: string | null): string {
    return file ?? 'Not inside any file';
  }

  function onKeydown(event: KeyboardEvent, diagnostic: Diagnostic) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    void jumpToDiagnostic(diagnostic);
  }

  // The card itself is `role="button"` for "go to this line"; the buttons inside it must stop
  // the click from also bubbling up to that outer handler, or applying a fix would jump to the
  // line twice — once from each handler reaching the same `jumpToLine` call — and "Raw log"
  // would jump away from the card the author just asked to read the log for.
  function onApplyFix(event: MouseEvent, diagnostic: Diagnostic) {
    event.stopPropagation();
    void applyDiagnosticFix(diagnostic);
  }
  function onAllowShellEscape(event: MouseEvent) {
    event.stopPropagation();
    void allowShellEscape();
  }
  function onExplain(event: MouseEvent, diagnostic: Diagnostic) {
    event.stopPropagation();
    void explainWithAssistant(diagnostic);
  }
  function onRawLog(event: MouseEvent, diagnostic: Diagnostic) {
    event.stopPropagation();
    void showRawLogFor(diagnostic);
  }
</script>

<div class="drawer" role="region" aria-label={words.problems}>
  {#if comparisonProblems}
    <header>
      <strong>The comparison could not be made.</strong>
      <span class="spacer"></span>
      {#if comparisonProblems.retryable}
        <button class="ghost" onclick={() => void retryComparisonWithSimplerMarkup()}>Try again with simpler markup</button>
      {/if}
      <button class="ghost" onclick={toggleComparisonOutput}>
        {showComparisonOutput ? 'Back to explanations' : 'Raw output'}
      </button>
      <button class="ghost" title="Close" aria-label="Close the problems" onclick={() => (app.drawerOpen = false)}>×</button>
    </header>
    <div class="body">
      {#if showComparisonOutput}
        <pre>{compare.rawLog || comparisonProblems.stderr || '(no output)'}</pre>
      {:else}
        <p>{comparisonProblems.message}</p>
        {#each comparisonProblems.diagnostics as diagnostic, i (i)}
          <div class="diag" class:warning={diagnostic.severity === 'warning'} class:unexplained={diagnostic.rule === null}>
            <span class="loc">{diagnostic.line ? `line ${diagnostic.line}` : '—'}</span>
            <span class="title"><span class="severity">{diagnostic.severity}</span> {diagnostic.title}</span>
            <span class="explanation">{diagnostic.explanation}</span>
          </div>
        {/each}
      {/if}
    </div>
  {:else}
  <header>
    <strong>{kindShown === 'pdf' ? summary : referencesSummary}</strong>
    {#if !app.showRawLog}
      <!-- S21.9: the one list, by kind; each kind a click away, with how many it has. -->
      <span class="filters" role="group" aria-label="Show">
        {#each COUNTED as kind (kind)}
          <button class="chip {kind}" class:active={kindShown === kind} aria-pressed={kindShown === kind} onclick={() => (problemList.kind = kind)}>
            {words.problemList.kinds[kind]} · {counts[kind]}
          </button>
        {/each}
        {#if kindShown === 'pdf' && total > 0}
          <button
            class="chip"
            class:active={app.drawerFilter.activeFileOnly}
            aria-pressed={app.drawerFilter.activeFileOnly}
            disabled={!app.activePath}
            title={app.activePath ? `Only problems in ${app.activePath}` : 'No file is open'}
            onclick={() => setDrawerFilter({ activeFileOnly: !app.drawerFilter.activeFileOnly })}
          >
            This file
          </button>
        {/if}
      </span>
    {/if}
    <span class="spacer"></span>
    <button class="ghost" onclick={() => void toggleRawLog()}>
      {app.showRawLog ? 'Back to explanations' : 'Raw log'}
    </button>
    <button class="ghost" title="Close" aria-label="Close the problems" onclick={() => (app.drawerOpen = false)}>×</button>
  </header>
  <div class="body">
    {#if app.showRawLog}
      <pre>{rawView.before}{#if rawView.match}<mark bind:this={mark}>{rawView.match}</mark>{/if}{rawView.after}</pre>
    {:else if kindShown === 'references'}
      {#if referenceDiagnostics.length === 0 && findingGroups.length === 0}
        <p class="muted">{words.problemList.noReferenceProblems}</p>
      {/if}
      {#if referenceDiagnostics.length > 0}
        <section class="group">
          <h3><span class="file">{rootFile ?? ''}</span></h3>
          {#each referenceDiagnostics as diagnostic, i (i)}
            {@render card(diagnostic, diagnosticPlace(diagnostic, rootFile, projectFiles).file)}
          {/each}
        </section>
      {/if}
      {#each findingGroups as { file, findings } (file)}
        <section class="group">
          <h3><span class="file">{file}</span></h3>
          {#each findings as finding, i (i)}
            {#if finding.jump.kind === 'missingFile'}
              <!-- Nothing to open for a file that is not on disk (S8.6), so not a button; an export that will never
                   appear can be unlinked from here (S8.7), which is the one place that works with Zotero closed. -->
              <div class="diag finding static">
                <span class="explanation">{finding.message}</span>
                <span class="actions">
                  <button class="ghost fix" onclick={() => void unlinkBibFile(finding.jump.file)}>{words.problemList.unlink}</button>
                </span>
              </div>
            {:else}
              <div
                class="diag finding"
                role="button"
                tabindex="0"
                onclick={() => void jumpToFinding(finding)}
                onkeydown={(e) => onFindingKeydown(e, finding)}
              >
                <span class="explanation">{finding.message}</span>
                {#if finding.fix}
                  <span class="actions">
                    <button class="ghost fix" onclick={(e) => onApplyFindingFix(e, finding)}>{finding.fix.description}</button>
                  </span>
                {/if}
              </div>
            {/if}
          {/each}
        </section>
      {/each}
    {:else if app.compile.phase === 'failed'}
      {#if app.compile.reason === 'needsInternetOnce'}
        <p>{words.needsInternetOnce} <button onclick={() => void triggerCompile()}>{words.tryAgain}</button></p>
      {:else}
        <p>{app.compile.message}</p>
      {/if}
    {:else if total === 0 && app.compile.phase === 'error'}
      <p>TeX stopped without reporting a specific error. The raw output may say why.</p>
      {#if app.compile.stderr}<pre>{app.compile.stderr.split('\n').slice(-12).join('\n')}</pre>{/if}
    {:else}
      {#if total === 0}
        <p class="muted">{words.problemList.noPdfProblems}</p>
      {:else if shownCount === 0}
        <!-- The filter hid everything. Say so, and offer the way back — never a blank pane that
             looks like "nothing is wrong" when something is (DESIGN.md §6). -->
        <p class="filtered-out">
          Nothing reported in {app.activePath}. {total === 1 ? '1 problem is' : `${total} problems are`} in other files.
          <button class="ghost" onclick={() => setDrawerFilter({ activeFileOnly: false })}>Show all</button>
        </p>
      {/if}
      {#each groups as group (group.file)}
        <section class="group">
          <h3>
            <span class="file" class:unknown={group.file === null}>{groupTitle(group.file)}</span>
          </h3>
          {#each group.diagnostics as diagnostic, i (i)}
            {@render card(diagnostic, group.file)}
          {/each}
        </section>
      {/each}
      {#if smallGroups.length > 0}
        <!-- LaTeX's minor warnings: not counted, closed, there for whoever wants them. -->
        <details class="small-things">
          <summary>{words.problemList.smallThings(smallCount)}</summary>
          <p class="muted">{words.problemList.smallThingsWhy}</p>
          {#each smallGroups as group (group.file)}
            <section class="group">
              <h3><span class="file" class:unknown={group.file === null}>{groupTitle(group.file)}</span></h3>
              {#each group.diagnostics as diagnostic, i (i)}
                {@render card(diagnostic, group.file)}
              {/each}
            </section>
          {/each}
        </details>
      {/if}
    {/if}
  </div>
  {/if}
</div>

{#snippet card(diagnostic: Diagnostic, groupFile: string | null)}
    {@const answer = assistant.answers[diagnostic.rawMessage]}
    <!-- E1: the group's cards already have the line made true for their tab; this is only
         for the words, which say so when a package, not the author's file, raised it. -->
    {@const raisedIn = diagnosticPlace(diagnostic, rootFile, projectFiles).raisedIn}
    <div
      class="diag"
      class:warning={diagnostic.severity === 'warning'}
      class:unexplained={diagnostic.rule === null}
      role="button"
      tabindex="0"
      title={diagnostic.line
        ? `Go to line ${diagnostic.line}`
        : raisedIn
          ? `Raised inside ${raisedIn}, not one of your files. Opens ${groupFile}.`
          : 'TeX did not say which line'}
      onclick={() => void jumpToDiagnostic(diagnostic)}
      onkeydown={(e) => onKeydown(e, diagnostic)}
    >
      <span class="loc">{diagnostic.line ? `line ${diagnostic.line}` : '—'}</span>
      <span class="title">
        <span class="severity">{diagnostic.severity}</span>
        {diagnostic.title}
      </span>
      <span class="explanation">{diagnostic.explanation}</span>
      <span class="actions">
        {#if diagnostic.fix}
          <button class="ghost fix" onclick={(e) => onApplyFix(e, diagnostic)}>
            {diagnostic.fix.description}
          </button>
        {/if}
        {#if diagnostic.rule === 'shell-escape-required' && !app.shellEscapeAllowed}
          <!-- S9.8: not a text fix, a permission; the dialog behind it asks first. -->
          <button class="ghost fix" onclick={onAllowShellEscape}>Allow for this folder…</button>
        {/if}
        {#if assistant.ready && diagnostic.rule === null && diagnostic.severity === 'error'}
          <!-- S13.2: never automatic; this only builds the request and shows it. -->
          <button
            class="ghost fix"
            disabled={assistant.explaining !== null || assistant.asking}
            title="Show exactly what would be sent, and send it only if you say so"
            onclick={(e) => onExplain(e, diagnostic)}
          >
            {assistant.explaining === diagnostic.rawMessage ? 'Asking…' : 'Ask the assistant'}
          </button>
        {/if}
        <button class="ghost raw" title="Show what TeX printed for this" onclick={(e) => onRawLog(e, diagnostic)}>
          Raw log
        </button>
      </span>
      {#if answer}
        <span class="assistant-answer">
          {answer.text}
          <span class="assistant-note">
            From the assistant, so it may be wrong.{#if answer.remembered}{' '}Remembered from earlier on this computer; nothing was sent.{/if}
          </span>
        </span>
      {/if}
    </div>
{/snippet}
