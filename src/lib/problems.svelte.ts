// The one list's state (S21.9): the problems of the open document as they stand, and the kind the list shows.

import { app } from './state.svelte';
import { bibliography } from './bibliography.svelte';
import { references } from './references-controller.svelte';
import { diagnosticPlace } from './drawer';
import { orderedTexFiles, texPathsOf } from './editor/placeholders';
import { problemsFrom, type Kind, type Problem } from './problems';

class ProblemsState {
  /** The kind the list shows, chosen by a counter or a chip; `null` for every kind. */
  kind = $state<Kind | null>(null);
}
export const problemList = new ProblemsState();

/** The document's files in reading order, then its `.bib` files: the order problems are listed and visited in. */
export function readingOrder(): string[] {
  const project = app.project;
  if (!project) return [];
  const order = orderedTexFiles(project.documentFiles, texPathsOf(project.tree));
  for (const file of bibliography.index?.files ?? []) if (!order.includes(file.path)) order.push(file.path);
  return order;
}

/** Every problem of the open document, from its last build and its index, in reading order. */
export function currentProblems(): Problem[] {
  const style = references.style;
  const rootFile = app.project?.rootFile ?? null;
  return problemsFrom({
    diagnostics: app.compile.diagnostics,
    findings: bibliography.findings,
    appStyle: style === 'abnt' || style === 'apa' || style === 'ieee',
    place: (diagnostic) => diagnosticPlace(diagnostic, rootFile, app.projectFiles),
    order: readingOrder(),
  });
}
