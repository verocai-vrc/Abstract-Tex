// The presses, from a button, a key or the palette to the live view.

import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const panes: string[] = [];
vi.mock('./controller.svelte', () => ({ showPane: (pane: string) => void panes.push(pane), tell: () => {} }));
const remembered: unknown[] = [];
vi.mock('./ipc', () => ({
  ipc: { setPreferences: (change: unknown) => Promise.resolve(remembered.push(change) && change) },
}));

const { app } = await import('./state.svelte');
const { activeEditor } = await import('./editor/active-view.svelte');
const { allCommands, paletteCommands } = await import('./commands');
const { words } = await import('./words');
const { look } = await import('./look.svelte');
const { documentSettings } = await import('./settings.svelte');
const { format, goToToolbar, toggleToolbar } = await import('./format-controller.svelte');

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
  app.activePath = path;
  app.activeDoc = {
    undo: {
      stopCapturing: () => void calls.push('stop'),
      undo: () => void calls.push('undo'),
      redo: () => void calls.push('redo'),
    },
  } as unknown as typeof app.activeDoc;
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

  it('undoes and does again, in any file', () => {
    open('a word', 4, 'references.bib');
    format('undo');
    format('redo');
    expect(calls).toEqual(['undo', 'focus', 'redo', 'focus']);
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

describe('headings', () => {
  const classIs = (name: string, files: string[] = []): void => {
    documentSettings.current = {
      class: { name, options: [], place: { file: 'main.tex', line: 1, text: '' } },
      usesChapters: false,
      files,
    };
  };

  it('are set, numbered and made words again', () => {
    classIs('article');
    const text = open('Results', 3);
    format('heading:section');
    expect(text()).toBe('\\section{Results}');
    format('headingNumber');
    expect(text()).toBe('\\section*{Results}');
    format('heading:none');
    expect(text()).toBe('Results');
  });

  it('that this document does not have are declined, and said', () => {
    classIs('article');
    const text = open('Results', 3);
    format('heading:chapter');
    expect([text(), app.notice]).toEqual(['Results', words.format.reasons.noSuchHeading]);
    classIs('letter');
    format('heading:section');
    expect([text(), app.notice]).toEqual(['Results', words.format.reasons.noHeadings]);
  });

  it('are not put in a file of the settings, which has no \\begin{document} of its own', () => {
    classIs('article', ['main.tex', 'preamble.tex']);
    const text = open('Results', 3, 'preamble.tex');
    format('heading:section');
    expect([text(), app.notice]).toEqual(['Results', words.format.reasons.settings]);
    const body = open('% \\begin{document}\n\\documentclass{article}\n\\begin{document}\nResults', 63);
    format('heading:section');
    expect(body()).toContain('\\section{Results}');
  });

  it('are in the palette under the names the menu gives them, and only those there are', () => {
    const names = () => paletteCommands(true).map((command) => command.title);
    classIs('article');
    expect(names()).toEqual(expect.arrayContaining(['Normal text', 'Heading 1 (Section)', 'Heading without a number']));
    expect(names()).not.toContain('Heading 1 (Chapter)');
    expect(names()).not.toContain('New slide');
    classIs('book');
    expect(names()).toEqual(expect.arrayContaining(['Heading 1 (Chapter)', 'Heading 2 (Section)']));
    classIs('beamer');
    expect(names()).toEqual(expect.arrayContaining(['Section', 'Subsection', 'New slide']));
    classIs('letter');
    expect(names()).not.toContain('Normal text');
  });
});

describe('the toolbar', () => {
  it('is gone to by a key: shown if it was hidden, and with the text in sight', () => {
    look.toolbar = false;
    const before = app.toolbarFocusRequest;
    goToToolbar();
    expect([look.toolbar, app.toolbarFocusRequest, panes.at(-1)]).toEqual([true, before + 1, 'write']);
  });

  it('is shown and hidden from the palette', () => {
    look.toolbar = true;
    toggleToolbar();
    expect(look.toolbar).toBe(false);
    toggleToolbar();
    expect(look.toolbar).toBe(true);
    const titles = allCommands().map((command) => [command.title, command.shortcut]);
    expect(titles).toContainEqual(['Go to the toolbar', 'F10']);
    expect(titles).toContainEqual(['Show or hide the toolbar', undefined]);
  });
});
