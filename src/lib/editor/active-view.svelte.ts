// The editor someone is writing in (S18.4): its CodeMirror view and the file it shows. `Editor.svelte`
// writes it, as it does the cursor's line; the toolbar, the keys and the palette read it.

import type { EditorView } from '@codemirror/view';

class ActiveEditor {
  /** Raw, because CodeMirror's view must never be proxied. `null` while a conflict stands in front. */
  view = $state.raw<EditorView | null>(null);
  path = $state<string | null>(null);
}

export const activeEditor = new ActiveEditor();
