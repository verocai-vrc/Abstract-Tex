// The presses, from a button, a key or the palette to the live view.

import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./controller.svelte', () => ({}));

const { app } = await import('./state.svelte');
const { activeEditor } = await import('./editor/active-view.svelte');
const { allCommands } = await import('./commands');
const { words } = await import('./words');
const { format } = await import('./format-controller.svelte');

const calls: string[] = [];

/** A view that only dispatches and takes the focus, over `word`, with the cursor in it. */
function open(doc: string, at: number, path = 'main.tex') {
  const view = {
    state: EditorState.create({ doc, selection: { anchor: at } }),
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      view.state = view.state.update(spec).state;
    },
    focus: () => void calls.push('focus'),
  };
  activeEditor.view = view as unknown as EditorView;
  activeEditor.path = path;
  app.activeDoc = { undo: { stopCapturing: () => void calls.push('stop') } } as unknown as typeof app.activeDoc;
  return () => view.state.doc.toString();
}

beforeEach(() => {
  calls.length = 0;
  app.notice = null;
  activeEditor.view = null;
  activeEditor.path = null;
});

describe('format', () => {
  it('runs on the live view, and leaves the focus in the text', () => {
    const text = open('a word', 4);
    format('bold');
    expect(text()).toBe('a \\textbf{word}');
    expect(calls).toEqual(['stop', 'stop', 'focus']);
    expect(app.notice).toBeNull();
  });

  it('says why it did nothing', () => {
    const text = open('\\label{word}', 9);
    format('bold');
    expect(text()).toBe('\\label{word}');
    expect(app.notice).toBe(words.format.reasons.name);
  });

  it('takes its own sentence away when the next press works, and no one else’s', () => {
    open('\\label{word}', 9);
    format('bold');
    open('word', 2);
    format('bold');
    expect(app.notice).toBeNull();
    app.notice = 'Something else';
    format('bold');
    expect(app.notice).toBe('Something else');
  });

  it('does nothing, without a word, where LaTeX is not written or nothing is open', () => {
    const text = open('a word', 4, 'references.bib');
    format('bold');
    expect(text()).toBe('a word');
    activeEditor.view = null;
    format('bold');
    expect(app.notice).toBeNull();
  });

  it('clears', () => {
    const text = open('a \\textbf{word}', 12);
    format('clear');
    expect(text()).toBe('a word');
  });
});

describe('the palette', () => {
  it('has every press under its name, with its key', () => {
    const entries = allCommands().filter((command) => command.id.startsWith('format:'));
    expect(entries.map((e) => e.title)).toEqual(expect.arrayContaining(['Bold', 'Italics', 'Underline', 'Clear formatting']));
    expect(entries.find((e) => e.id === 'format:bold')?.shortcut).toBe('Ctrl B');
    expect(entries.find((e) => e.id === 'format:clear')?.shortcut).toBeUndefined();
    const text = open('a word', 4);
    entries.find((e) => e.id === 'format:italic')!.run();
    expect(text()).toBe('a \\emph{word}');
  });
});
