// The presses, from a button, a key or the palette to the live view.

import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type * as Y from 'yjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenDocument, ORIGIN_EXTERNAL } from './document';
import { pasteTracking } from './editor/paste';
import type { AddAt, ProjectInfo, Settings } from './ipc';

const panes: string[] = [];
/** The tabs that are open, and what is on the disk for those that are not. */
const tabs = new Map<string, OpenDocument>();
const disk = new Map<string, string>();
const shown: string[] = [];
vi.mock('./controller.svelte', () => ({
  showPane: (pane: string) => void panes.push(pane),
  tell: (sentence: string, action: typeof app.noticeAction = null) => {
    app.notice = sentence;
    app.noticeAction = action;
  },
  openDocument: (path: string) => tabs.get(path),
  openBehind: async (path: string) => {
    if (!tabs.has(path) && disk.has(path)) tabs.set(path, document(path, disk.get(path)!));
    return tabs.get(path) ?? null;
  },
  saveOpenFiles: async () => {
    calls.push('save');
    for (const doc of tabs.values()) await doc.saveOrSay();
  },
  openFile: async (path: string) => void (shown.push(path), (app.activePath = path)),
  jumpToLine: (line: number) => void shown.push(String(line)),
  startComment: () => void calls.push('comment'),
  triggerCompile: async () => (calls.push('build'), null),
}));
vi.mock('@codemirror/search', async (original) => ({
  ...(await original<typeof import('@codemirror/search')>()),
  openSearchPanel: () => (calls.push('find'), true),
}));
/** Each question to Rust, waiting for its answer; `null` is a folder with no main file. */
let asked: Array<(answer: Settings | null) => void> = [];
const remembered: unknown[] = [];
const looked: Array<[string, boolean]> = [];
vi.mock('./ipc', () => ({
  ipc: {
    setPreferences: (change: unknown) => Promise.resolve(remembered.push(change) && change),
    documentSettings: () => new Promise<Settings | null>((resolve) => void asked.push(resolve)),
    identifyPaste: async (typed: string) => (typed.startsWith('10.') ? 'doi' : null),
    pasteCite: async (typed: string, createBib: boolean) => {
      looked.push([typed, createBib]);
      return { key: 'found2024', created: true, bibMade: createBib ? 'references.bib' : null };
    },
    addReferenceWithKey: async (identifier: string, key: string) => {
      looked.push([`${identifier} as ${key}`, false]);
      return identifier === '10.1/had' ? { existing: 'eco2016', bibMade: null } : { existing: null, bibMade: null };
    },
    documentPage: async () => {
      calls.push('read the page');
      if (pageOnDisk instanceof Error) throw pageOnDisk;
      return pageOnDisk;
    },
    planPage: async (change: unknown) => {
      calls.push('plan');
      planned.change = change;
      if (planned.answer instanceof Error) throw planned.answer;
      return planned.answer;
    },
    pickPictures: async () => picked.paths,
    placePictureFile: (path: string) =>
      new Promise((resolve, reject) => void placing.push({ path, resolve, reject })),
    placeClipboardPicture: () => new Promise((resolve, reject) => void placing.push({ path: 'the clipboard', resolve, reject })),
    placePictureBytes: (bytes: Uint8Array, name: string | null) =>
      new Promise((resolve, reject) => void placing.push({ path: `${name ?? '(no name)'} ${bytes.length}`, resolve, reject })),
    readFile: async (path: string) => {
      if (!disk.has(path)) throw new Error(`no ${path}`);
      return disk.get(path)!;
    },
  },
}));

const { app } = await import('./state.svelte');
const { activeEditor } = await import('./editor/active-view.svelte');
const { allCommands, paletteCommands } = await import('./commands');
const { words } = await import('./words');
const { look } = await import('./look.svelte');
const { documentSettings, forgetSettings, readSettings, settingsMayHaveChanged } = await import('./settings.svelte');
const { format, goToToolbar, closeSigns, linkAsk, makeLink, nameOf, pressNeeding, putSign, signsAsk, toggleToolbar } = await import('./format-controller.svelte');
const { SIGNS } = await import('./editor/format/signs');
const { citeAsk, citeKey, citeTyped, chooseReferenceFor, chooseLabelFor, findAsk, findByDoiFor, findTyped } = await import('./format-controller.svelte');
const { cancelTable, insertTableOf, pasteSheet, readDocumentLabels, tableAsk } = await import('./format-controller.svelte');
const { bibliography } = await import('./bibliography.svelte');
const { referenceAsk, referTo, closeReference } = await import('./format-controller.svelte');
const { pageAsk, closePage, usePage } = await import('./format-controller.svelte');
const { pastePicture, pictureFromClipboard, placeAndInsert, dropPictures } = await import('./format-controller.svelte');
const { live } = await import('./live.svelte');
/** What Rust plans for the Page window's change, and the change it was asked for. */
const planned: { change: unknown; answer: unknown } = { change: null, answer: null };
/** What Rust says of the page, once the tabs are saved; an `Error` is a question that failed. */
let pageOnDisk: unknown = null;

const calls: string[] = [];
/** What the picker answers, and each picture Rust is placing, waiting for its answer. */
const picked: { paths: string[] | null } = { paths: null };
let placing: Array<{ path: string; resolve: (placed: unknown) => void; reject: (failure: unknown) => void }> = [];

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

/** What is written to the disk, as the file has it. */
function document(path: string, text: string): OpenDocument {
  const backend = {
    writeFile: async (file: string, contents: string) => void disk.set(file, contents),
    diffOps: async () => [],
    afterSave: (file: string) => settingsMayHaveChanged(file),
  };
  return new OpenDocument(path, text, backend, 1e9);
}

/** A file in a tab, in front, with a view that is bound to it as the editor's is. */
function inFront(path: string, text: string, word: string) {
  const doc = document(path, text);
  tabs.set(path, doc);
  const at = doc.text().indexOf(word) + 1;
  let isOwn = false;
  const view = {
    state: EditorState.create({ doc: doc.text(), selection: { anchor: at }, extensions: pasteTracking }),
    dispatch(spec: TransactionSpec) {
      const transaction = view.state.update(spec);
      view.state = transaction.state;
      isOwn = true;
      doc.ydoc.transact(() => {
        let shift = 0;
        transaction.changes.iterChanges((from, to, _a, _b, insert) => {
          doc.ytext.delete(from + shift, to - from);
          doc.ytext.insert(from + shift, insert.toString());
          shift += insert.length - (to - from);
        });
      });
      isOwn = false;
    },
    focus: () => {},
  };
  doc.ytext.observe((event: Y.YTextEvent) => {
    if (isOwn) return;
    let at = 0;
    const changes: { from: number; to?: number; insert?: string }[] = [];
    for (const { retain, insert, delete: gone } of event.delta) {
      if (retain) at += retain;
      if (insert) changes.push({ from: at, insert: insert as string });
      if (gone) changes.push({ from: at, to: (at += gone) });
    }
    view.state = view.state.update({ changes }).state;
  });
  activeEditor.view = view as unknown as EditorView;
  activeEditor.path = path;
  app.activePath = path;
  app.activeDoc = doc;
  return { doc, view };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const ULEM = '\\usepackage[normalem]{ulem}';
const MAIN = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\nsome words\n';
const after = (file: string, line: number, text: string): AddAt => ({ place: { file, line, text }, side: 'after' });

/** What Rust would say of MAIN. */
const said = (over: Partial<Settings> = {}): Settings => ({
  class: { name: 'article', options: [], place: { file: 'main.tex', line: 1, text: '\\documentclass{article}' } },
  usesChapters: false,
  files: ['main.tex'],
  packages: [],
  loaded: ['amsmath'],
  addAt: after('main.tex', 2, '\\usepackage{amsmath}'),
  addHyperrefAt: after('main.tex', 2, '\\usepackage{amsmath}'),
  language: null,
  graphicsPaths: [],
  ...over,
});

async function known(settings: Settings | null): Promise<void> {
  const reading = readSettings();
  asked.pop()!(settings);
  await reading;
}

const underlined = (text: string) => text.replace('words', '\\uline{words}');
const withLine = (text: string) => text.replace('{amsmath}', `{amsmath}\n${ULEM}`);

describe('a press that needs a line', () => {
  beforeEach(() => {
    tabs.clear();
    disk.clear();
    shown.length = 0;
    asked = [];
    forgetSettings();
    app.project = { rootDir: '/a' } as ProjectInfo;
  });
  
  it('one Ctrl Z takes back both, in one file', async () => {
    const { doc, view } = inFront('main.tex', MAIN, 'words');
    await known(said());
    format('underline');
    expect(doc.text()).toBe(underlined(withLine(MAIN)));
    expect(view.state.doc.toString()).toBe(doc.text());
    expect(app.notice).toBe(words.format.added(ULEM));
    doc.undo.undo();
    expect(doc.text()).toBe(MAIN);
    expect(asked).toEqual([]);
  });

  it('another file gets the line behind, the tab in front stays, and the notice has Show it', async () => {
    const main = MAIN.replace('\\usepackage{amsmath}', '\\input{set}');
    const { doc } = inFront('main.tex', main, 'words');
    disk.set('set.tex', '\\usepackage{amsmath}\n');
    const settings = said({ files: ['main.tex', 'set.tex'], addAt: after('set.tex', 1, '\\usepackage{amsmath}') });
    await known(settings);
    format('underline');
    expect(doc.text()).toBe(underlined(main));
    await settle();
    asked.pop()!(settings);
    await settle();
    expect(tabs.get('set.tex')!.text()).toBe(`\\usepackage{amsmath}\n${ULEM}\n`);
    expect(app.activePath).toBe('main.tex');
    expect(app.notice).toBe(words.format.added(ULEM));
    app.noticeAction!.run();
    await settle();
    expect(shown).toEqual(['set.tex', '2']);
    expect(app.noticeAction!.label).toBe(words.format.showLine);
  });

  it('a file already open behind gets it in the same tick', async () => {
    const main = MAIN.replace('\\usepackage{amsmath}', '\\input{set}');
    const set = document('set.tex', '\\usepackage{amsmath}\n');
    const { doc } = inFront('main.tex', main, 'words');
    tabs.set('set.tex', set);
    await known(said({ files: ['main.tex', 'set.tex'], addAt: after('set.tex', 1, '\\usepackage{amsmath}') }));
    format('underline');
    expect(set.text()).toBe(`\\usepackage{amsmath}\n${ULEM}\n`);
    doc.undo.undo();
    expect(doc.text()).toBe(main);
    expect(set.text()).toContain(ULEM); // the line stays, and does no harm
    set.undo.undo();
    expect(set.text()).toContain(ULEM); // nor is it taken back there, where nothing would say why
  });

  it('what is loaded is not added, nor what is only taken off or is a formula’s own', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said({ loaded: ['ulem'] }));
    format('underline');
    expect(doc.text()).toBe(underlined(MAIN));
    expect(app.notice).toBeNull();
    await known(said());
    format('underline');
    expect(doc.text()).toBe(MAIN);
    const formula = inFront('main.tex', MAIN.replace('words', '$words$'), 'words');
    format('underline');
    expect(formula.doc.text()).toBe(MAIN.replace('words', '$\\underline{words}$'));
    await settle();
    expect(asked).toEqual([]);
  });

  it('settings edited since are read again first', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said());
    doc.ytext.insert(0, '% one more line\n');
    format('underline');
    expect(doc.text()).toBe(underlined(`% one more line\n${MAIN}`));
    await settle();
    expect(disk.get('main.tex')).toBe(doc.text()); // saved first: Rust reads the disk
    asked.pop()!(said({ addAt: after('main.tex', 3, '\\usepackage{amsmath}') }));
    await settle();
    expect(doc.text()).toBe(`% one more line\n${underlined(withLine(MAIN))}`);
  });

  it('a line written by hand and not saved yet is not added a second time', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said());
    doc.ytext.insert(doc.text().indexOf('\\begin'), '\\usepackage{ulem}\n');
    const before = doc.text();
    format('underline');
    expect(doc.text()).toBe(underlined(before));
    await settle();
    // Written while the question is out, too.
    doc.ytext.insert(doc.text().indexOf('\\begin'), '% more\n');
    asked.pop()!(said());
    await settle();
    asked.pop()!(said({ loaded: ['amsmath', 'ulem'] }));
    await settle();
    expect(doc.text()).not.toContain(ULEM);
    expect(app.notice).toBeNull();
  });

  it('several lines go each where it goes', async () => {
    const { doc } = inFront('main.tex', MAIN.replace('\\begin', '\\usepackage{x}\n\\begin'), 'words');
    await known(said({ addHyperrefAt: after('main.tex', 3, '\\usepackage{x}') }));
    const need = (name: string) => ({ package: name, line: `\\usepackage{${name}}`, command: '!' });
    pressNeeding([need('a'), need('b'), need('hyperref')], (_text, from) => ({
      changes: [{ from, to: from, insert: '!' }],
      anchor: from,
      head: from,
    }));
    const lines = doc.text().split('\n').slice(1, 6);
    expect(lines.map((line) => line.slice('\\usepackage'.length))).toEqual(['{amsmath}', '{a}', '{b}', '{x}', '{hyperref}']);
  });

  it('a file that cannot be opened is said, and a press that needs nothing asks nothing', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    format('bold');
    await settle();
    expect(asked).toEqual([]);
    const gone = said({ addAt: after('gone.tex', 1, '') });
    await known(gone);
    format('underline');
    await settle();
    asked.pop()!(gone);
    await settle();
    expect(doc.text()).not.toContain(ULEM);
    expect(app.notice).toBe(words.format.notAdded(ULEM));
  });

  it('Show it goes with the notice it belongs to', async () => {
    inFront('main.tex', MAIN, 'words');
    await known(said());
    format('underline');
    expect(app.noticeAction).not.toBeNull();
    app.notice = 'Something else';
    expect(app.noticeAction).toBeNull();
  });

  it('what Ctrl Z takes back is not said to be there, and what it leaves is', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said());
    format('underline');
    doc.undo.undo();
    expect(app.notice).toBeNull();
    doc.undo.redo();
    format('underline');
    format('underline');
    app.notice = 'Something else';
    doc.undo.undo();
    expect(app.notice).toBe('Something else');

    const later = inFront('main.tex', MAIN, 'words').doc;
    forgetSettings();
    format('underline');
    await settle();
    asked.pop()!(said());
    await settle();
    later.undo.undo();
    expect(later.text()).toBe(withLine(MAIN));
    expect(app.notice).toBe(words.format.added(ULEM));
  });

  it('what is edited in the text does not make the settings old', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said());
    doc.ytext.insert(doc.ytext.length, 'more');
    format('underline');
    expect(doc.text()).toBe(underlined(withLine(MAIN)) + 'more');
  });

  it('a line another program changed meanwhile is asked for once more, then said', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    const old = said({ addAt: after('main.tex', 2, '\\usepackage{amssymb}') });
    await known(old);
    format('underline');
    expect(doc.text()).toBe(underlined(MAIN));
    for (let i = 0; i < 2; i++) {
      await settle();
      expect(asked).toHaveLength(1);
      expect(app.notice).toBeNull();
      asked.pop()!(old);
    }
    await settle();
    expect(asked).toEqual([]);
    expect(doc.text()).toBe(underlined(MAIN));
    expect(app.notice).toBe(words.format.notAdded(ULEM));
  });

  it('no root: nothing is written, and it is said', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(null);
    format('underline');
    expect(doc.text()).toBe(MAIN);
    expect(app.notice).toBe(words.format.noPlace(ULEM));
  });

  it('nowhere to put it: known beforehand, nothing is written; found out afterwards, it is said', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said({ addAt: null }));
    format('underline');
    expect([doc.text(), app.notice]).toEqual([MAIN, words.format.noPlace(ULEM)]);
    for (const answer of [said({ addAt: null }), null]) {
      forgetSettings();
      app.notice = null;
      format('underline');
      expect(doc.text()).toBe(underlined(MAIN));
      await settle();
      asked.pop()!(answer);
      await settle();
      expect(app.notice).toBe(words.format.notAdded(ULEM));
      format('underline');
    }
  });

  it('hyperref goes where hyperref goes', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said({ addAt: null }));
    const line = '\\usepackage{hyperref}';
    pressNeeding([{ package: 'hyperref', line, command: '\\href' }], (text, from) => ({
      changes: [{ from, to: from, insert: '\\href' }],
      anchor: from,
      head: from,
    }));
    expect(doc.text()).toContain(`{amsmath}\n${line}\n`);
  });

  it('Ctrl U before the settings are known writes the pair at once, and the line when they are', async () => {
    const { doc, view } = inFront('main.tex', MAIN.replace('words', ''), 'some ');
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('some ') + 5 } });
    format('underline');
    format('underline'); // and out of it again, with no words written
    format('underline');
    expect(doc.text()).toContain('some \\uline{}');
    view.dispatch({ ...view.state.replaceSelection('typed'), userEvent: 'input.type' });
    await settle();
    while (asked.length > 0) {
      asked.shift()!(doc.savedText!.includes(ULEM) ? said({ loaded: ['ulem'] }) : said());
      await settle();
    }
    expect(doc.text()).toBe(withLine(MAIN).replace('words', '\\uline{typed}'));
    expect(view.state.sliceDoc(view.state.selection.main.head - 5, view.state.selection.main.head)).toBe('typed');
    // What came later is in no history: Ctrl Z takes back what was typed, and the line stays.
    doc.undo.undo();
    expect(doc.text()).toBe(withLine(MAIN).replace('words', '\\uline{}'));
    doc.undo.undo();
    expect(doc.text()).toBe(withLine(MAIN).replace('words', ''));
  });

  it('a change arriving from the other person during the question moves nothing', async () => {
    const { doc, view } = inFront('main.tex', MAIN, 'words');
    format('underline');
    await settle();
    doc.ydoc.transact(() => doc.ytext.insert(0, '% theirs\n'), ORIGIN_EXTERNAL);
    asked.pop()!(said());
    await settle();
    expect(doc.text()).not.toContain(ULEM); // what was read is not what is there
    asked.pop()!(said({ addAt: after('main.tex', 3, '\\usepackage{amsmath}') }));
    await settle();
    expect(doc.text()).toBe(`% theirs\n${underlined(withLine(MAIN))}`);
    const head = view.state.selection.main.head;
    expect(view.state.sliceDoc(head, head + 4)).toBe('ords');
  });

  it('a document that was left gets nothing', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    format('underline');
    await settle();
    app.project = { rootDir: '/b' } as ProjectInfo;
    asked.pop()!(said());
    await settle();
    expect(doc.text()).toBe(underlined(MAIN));
    expect(app.notice).toBeNull();
  });

  it('a CRLF file with a mark keeps both on disk', async () => {
    const { doc } = inFront('main.tex', '\ufeff' + MAIN.replaceAll('\n', '\r\n'), 'words');
    await known(said());
    format('underline');
    await doc.save();
    expect(disk.get('main.tex')).toBe('\ufeff' + underlined(withLine(MAIN)).replaceAll('\n', '\r\n'));
  });
});

describe('what S18.11 adds', () => {
  beforeEach(() => {
    tabs.clear();
    asked = [];
    forgetSettings();
    app.project = { rootDir: '/a' } as ProjectInfo;
  });

  it('a link is asked for, written, and brings hyperref where hyperref goes', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said({ addAt: null, addHyperrefAt: after('main.tex', 2, '\\usepackage{amsmath}') }));
    activeEditor.view!.dispatch({ selection: { anchor: doc.text().indexOf('words'), head: doc.text().indexOf('words') + 5 } });
    format('link');
    expect([linkAsk.open, linkAsk.words]).toEqual([true, 'words']);
    expect(doc.text()).toBe(MAIN);
    makeLink('www.a.org', 'the words');
    expect(linkAsk.open).toBe(false);
    expect(doc.text()).toBe(MAIN.replace('{amsmath}', '{amsmath}\n\\usepackage{hyperref}').replace('words', '\\href{https://www.a.org}{the words}'));
  });

  it('a table brings booktabs and tabularx, labelled with the next tab:table-N free (S19.9)', async () => {
    const text = MAIN.replace('some words\n', 'some words\n\\label{tab:table-1}\n');
    const { doc } = inFront('main.tex', text, 'words');
    await known(said());
    insertTableOf(2, 2);
    const now = doc.text();
    expect(now).toContain('\\usepackage{amsmath}\n\\usepackage{booktabs}\n\\usepackage{tabularx}\n\\begin{document}');
    expect(now).not.toContain('{xltabular}');
    expect(now).toContain('\\label{tab:table-2}\n  \\begin{tabularx}{\\linewidth}{XX}');
    expect(activeEditor.view!.state.sliceDoc(activeEditor.view!.state.selection.main.head - 9, activeEditor.view!.state.selection.main.head + 1)).toBe('\\caption{}');
  });

  it('a new label is free across the document: its open files and those on the disk (S19 review)', async () => {
    disk.clear();
    disk.set('ch1.tex', 'A table.\n\\label{tab:table-1}\n');
    tabs.set('ch2.tex', document('ch2.tex', 'Another.\n\\label{tab:table-2}\n'));
    app.project = { rootDir: '/a', rootFile: 'main.tex', documentFiles: ['main.tex', 'ch1.tex', 'ch2.tex'] } as unknown as ProjectInfo;
    try {
      const { doc } = inFront('main.tex', MAIN, 'words');
      await known(said());
      await readDocumentLabels();
      insertTableOf(2, 2);
      expect(doc.text()).toContain('\\label{tab:table-3}');
    } finally {
      tabs.delete('ch2.tex');
      app.project = null;
    }
  });

  it('a long table in two columns is a table that does not break: longtable cannot be in two columns (S19 review)', async () => {
    for (const over of [
      { class: { name: 'article', options: ['twocolumn'], place: { file: 'main.tex', line: 1, text: '' } } },
      { class: { name: 'IEEEtran', options: ['conference'], place: { file: 'main.tex', line: 1, text: '' } } },
    ]) {
      const { doc } = inFront('main.tex', MAIN, 'words');
      await known(said(over));
      insertTableOf(41, 2);
      expect(doc.text(), over.class.name).not.toContain('xltabular');
      expect(doc.text(), over.class.name).toContain('\\begin{table}[htbp]');
    }
  });

  it('a long table brings xltabular instead of tabularx (S19.9)', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said());
    insertTableOf(41, 2);
    expect(doc.text()).toContain('\\usepackage{booktabs}\n\\usepackage{xltabular}\n\\begin{document}');
    expect(doc.text()).not.toContain('{tabularx}');
  });

  it('Table… opens its window where a table can go, and says why not where none can (S19.9)', () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    format('table:size');
    expect(tableAsk.open).toBe(true);
    cancelTable();
    expect([tableAsk.open, doc.text()]).toEqual([false, MAIN]);
    inFront('main.tex', MAIN.replace('words', '$x$'), 'x');
    format('table:size');
    expect(tableAsk.open).toBe(false);
    expect(app.notice).toBe(words.format.reasons.formula);
  });

  it('a row below and a column deleted, by the palette, and a sentence outside a table (S19.10)', () => {
    const table = '\\begin{tabular}{ll}\na & b \\\\\nc & d \\\\\n\\end{tabular}';
    const { doc } = inFront('main.tex', MAIN.replace('words', `words\n\n${table}\n`), 'a &');
    format('table:rowBelow');
    expect(doc.text()).toContain('a & b \\\\\n &  \\\\\nc & d');
    // The cursor is in the new row's first cell: the first column goes.
    format('table:deleteColumn');
    expect(doc.text()).toContain('\\begin{tabular}{l}\nb \\\\\n \\\\\nd \\\\');
    inFront('main.tex', MAIN, 'words');
    format('table:deleteRow');
    expect(app.notice).toBe(words.format.reasons.noTable);
  });

  it('a range from a spreadsheet becomes a table with what it needs, or rows of the table it is pasted in (S19.11)', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said());
    const view = activeEditor.view!;
    expect(pasteSheet([['Month', 'Rain'], ['Jan', '1,5']], view)).toBe(true);
    expect(doc.text()).toContain('\\usepackage{booktabs}\n\\usepackage{tabularx}\n\\begin{document}');
    expect(doc.text()).toContain('\\begin{tabularx}{\\linewidth}{Xr}\n    \\toprule\n    Month & Rain \\\\\n    \\midrule\n    Jan & 1,5 \\\\');
    const row = doc.text().indexOf('Jan &');
    view.dispatch({ selection: { anchor: row } });
    expect(pasteSheet([['Feb', '2']], view)).toBe(true);
    expect(doc.text()).toContain('    Jan & 1,5 \\\\\n    Feb & 2 \\\\\n');
    const before = doc.text();
    expect(pasteSheet([['a', 'b', 'c']], view)).toBe(true);
    expect(doc.text()).toBe(before);
    expect(app.notice).toBe(words.format.reasons.columnsDiffer);
  });

  it('a range pasted in a formula is left to the plain paste (S19.11)', () => {
    const { doc } = inFront('main.tex', MAIN.replace('words', '$x$'), 'x');
    expect(pasteSheet([['a', 'b']], activeEditor.view!)).toBe(false);
    expect(doc.text()).toBe(MAIN.replace('words', '$x$'));
  });

  it('a link with no address writes nothing, and one in a formula is not asked for', () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    format('link');
    makeLink('  ', 'x');
    expect(doc.text()).toBe(MAIN);
    inFront('main.tex', MAIN.replace('words', '$x$'), 'x');
    format('link');
    expect(linkAsk.open).toBe(false);
    expect(app.notice).toBe(words.format.reasons.formula);
  });

  it('strikethrough needs ulem too, and the rest need nothing', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said());
    format('strike');
    expect(doc.text()).toBe(withLine(MAIN).replace('words', '\\sout{words}'));
    expect(asked).toEqual([]);
    for (const id of ['footnote', 'size:large', 'align:centre', 'pageBreak', 'contents'] as const) {
      const fresh = inFront('main.tex', MAIN, 'words').doc;
      format(id);
      expect(fresh.text(), id).not.toBe(MAIN);
      expect(fresh.text(), id).not.toContain('usepackage{ulem}');
    }
    expect(asked).toEqual([]);
  });

  it('a sign is written where the cursor is, with amssymb when it needs it, and the window stays open', async () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    await known(said());
    format('signs');
    expect(signsAsk.open).toBe(true);
    putSign(SIGNS.find((s) => s.command === '\\alpha')!);
    putSign(SIGNS.find((s) => s.command === '\\mathbb{R}')!);
    expect(signsAsk.open).toBe(true);
    expect(doc.text()).toBe(MAIN.replace('{amsmath}', '{amsmath}\n\\usepackage{amssymb}').replace('words', () => 'w$\\alpha\\mathbb{R}$ords'));
    closeSigns();
    expect(signsAsk.open).toBe(false);
    inFront('main.tex', MAIN.replace('words', '% words'), 'words');
    putSign(SIGNS[0]!);
    expect(app.notice).toBe(words.format.reasons.comment);
    expect(asked).toEqual([]);
  });

  it('a formula goes in the line, or on lines of its own', () => {
    const { doc } = inFront('main.tex', MAIN, 'words');
    format('formula:line');
    expect(doc.text()).toBe(MAIN.replace('words', () => 'w$$ords'));
    const fresh = inFront('main.tex', MAIN, 'words').doc;
    format('formula:numbered');
    expect(fresh.text()).toContain('\\begin{equation}  \\end{equation}');
  });

  it('Cite opens its list, and a reference from it is cited where the cursor is', () => {
    bibliography.index = { files: [{ path: 'r.bib', exists: true }], entries: [], citations: [], hasNociteStar: false } as never;
    const { doc } = inFront('main.tex', MAIN, 'words');
    format('cite');
    expect(citeAsk.open).toBe(true);
    citeKey('silva2019');
    expect(citeAsk.open).toBe(false);
    expect(doc.text()).toBe(MAIN.replace('words', 'w~\\cite{silva2019}ords'));
  });

  it('Cite writes the form and the page chosen, in an app style; \\cite and the page where there are no forms', async () => {
    const { references } = await import('./references-controller.svelte');
    bibliography.index = { files: [{ path: 'r.bib', exists: true }], entries: [], citations: [], hasNociteStar: false } as never;
    references.style = 'apa';
    let { doc } = inFront('main.tex', MAIN, 'words');
    format('cite');
    expect(citeAsk.page).toBe('');
    citeAsk.form = 'name';
    citeAsk.page = '12-15';
    citeKey('silva2019');
    expect(doc.text()).toBe(MAIN.replace('words', 'w~\\citet[pp.~12--15]{silva2019}ords'));

    format('cite');
    expect(citeAsk.page).toBe(''); // the page is the citation's; the form is kept for the next one
    expect(citeAsk.form).toBe('name');
    citeAsk.form = 'parens';
    ({ doc } = inFront('main.tex', MAIN, 'words'));
    citeKey('silva2019');
    expect(doc.text()).toBe(MAIN.replace('words', 'w~\\citep{silva2019}ords'));

    references.style = 'own';
    ({ doc } = inFront('main.tex', MAIN, 'words'));
    format('cite');
    citeAsk.page = '3';
    citeKey('silva2019');
    expect(doc.text()).toBe(MAIN.replace('words', 'w~\\cite[p.~3]{silva2019}ords'));
    references.style = undefined;
    citeAsk.page = '';
  });

  it('a letter with no bibliography is not given one', async () => {
    bibliography.index = { files: [], entries: [], citations: [], hasNociteStar: false } as never;
    inFront('main.tex', MAIN, 'words');
    await known(said({ class: { name: 'letter', options: [], place: { file: 'main.tex', line: 1, text: '' } } }));
    format('cite');
    expect(citeAsk.open).toBe(false);
    expect(app.notice).toBe(words.format.reasons.noReferences);
  });

  it('a DOI is looked up, and a first reference brings the list of references before \\end{document}', async () => {
    bibliography.index = { files: [], entries: [], citations: [], hasNociteStar: false } as never;
    app.project = { rootDir: '/a', rootFile: 'main.tex' } as ProjectInfo;
    const text = `${MAIN}\\end{document}\n`;
    const { doc } = inFront('main.tex', text, 'words');
    await citeTyped(' 10.1/x ', null);
    expect(looked.at(-1)).toEqual(['10.1/x', true]);
    expect(doc.text()).toBe(
      text.replace('words', 'w~\\cite{found2024}ords').replace('\\end{document}', '\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}'),
    );
    expect(app.notice).toBe(words.cite.made('references.bib'));
    // With one, nothing more is made.
    bibliography.index = { files: [{ path: 'references.bib', exists: true }], entries: [], citations: [], hasNociteStar: false } as never;
    await citeTyped('10.1/y', null);
    expect(looked.at(-1)).toEqual(['10.1/y', false]);
    // Words that are no number cite the reference marked.
    await citeTyped('silva', 'silva2019');
    expect(doc.text()).toContain('\\cite{silva2019}');
  });

  describe('Cross-reference', () => {
    const CHAPTER = 'Words.\n\\section{Method}\nMore.\n';
    beforeEach(() => {
      disk.clear();
      disk.set('ch1.tex', CHAPTER);
      app.project = { rootDir: '/a', rootFile: 'main.tex', documentFiles: ['main.tex', 'ch1.tex', 'gone.tex'] } as unknown as ProjectInfo;
    });

    it('lists what every file can be referred to, from its tab or the disk, and says what it could not read', async () => {
      inFront('main.tex', MAIN.replace('some', '\\section{Start}\\label{sec:method}\nsome'), 'words');
      format('reference');
      expect(referenceAsk.open).toBe(true);
      await settle();
      expect(referenceAsk.found.map(({ file, target }) => [file, target.title, target.label])).toEqual([
        ['main.tex', 'Start', 'sec:method'],
        ['ch1.tex', 'Method', null],
      ]);
      expect(referenceAsk.unread).toEqual(['gone.tex']);
      closeReference();
      expect(referenceAsk.open).toBe(false);
    });

    it('a label is made where its target stands, in its own file, and the reference written here', async () => {
      const { doc } = inFront('main.tex', MAIN.replace('some', '\\label{sec:method}\nsome'), 'words');
      format('reference');
      await settle();
      await referTo(referenceAsk.found.find(({ file }) => file === 'ch1.tex')!);
      expect(referenceAsk.open).toBe(false);
      expect(doc.text()).toContain('w Section~\\ref{sec:method-2}ords');
      expect(tabs.get('ch1.tex')!.text()).toBe(CHAPTER.replace('{Method}', '{Method}\\label{sec:method-2}'));
    });

    it('a target with a label is referred to by it, and no file but this one changes', async () => {
      disk.set('ch1.tex', CHAPTER.replace('{Method}', '{Method}\\label{sec:m}'));
      const { doc } = inFront('main.tex', MAIN, 'words');
      format('reference');
      await settle();
      await referTo(referenceAsk.found[0]!);
      expect(doc.text()).toBe(MAIN.replace('words', 'w Section~\\ref{sec:m}ords'));
      expect(tabs.has('ch1.tex')).toBe(false);
    });

    it('a target that has moved since the list was read is declined', async () => {
      const { doc } = inFront('main.tex', MAIN.replace('some', '\\section{Start}\nsome'), 'words');
      format('reference');
      await settle();
      const start = referenceAsk.found[0]!;
      doc.ytext.insert(0, '% a line\n');
      await referTo(start);
      expect(doc.text()).toBe(`% a line\n${MAIN.replace('some', '\\section{Start}\nsome')}`);
      expect(app.notice).toBe(words.format.referenceWindow.moved);
    });

    it('is not opened in a formula, nor is Cite', () => {
      bibliography.index = { files: [{ path: 'r.bib', exists: true }], entries: [], citations: [], hasNociteStar: false } as never;
      inFront('main.tex', MAIN.replace('words', '$x$'), 'x');
      format('reference');
      expect(referenceAsk.open).toBe(false);
      expect(app.notice).toBe(words.format.reasons.formula);
      format('cite');
      expect(citeAsk.open).toBe(false);
    });
  });

  describe('fixing what is underlined in purple (S21.10)', () => {
    const CITED = `${MAIN}as \\citep[p.~3]{silva2019}.\n`;
    /** The underlined key or label in the tab in front, as the editor hands it over. */
    const underlined = (name: string, kind: 'citation' | 'label' = 'citation') => {
      const from = activeEditor.view!.state.doc.toString().indexOf(`{${name}}`) + 1;
      return { from, to: from + name.length, kind, name };
    };

    it('Choose another reference puts the choice in place of the key, keeping the page', () => {
      const { doc } = inFront('main.tex', CITED, 'words');
      chooseReferenceFor(underlined('silva2019'));
      expect(citeAsk.open).toBe(true);
      expect(citeAsk.replacing?.name).toBe('silva2019');
      citeKey('eco2016');
      expect(doc.text()).toBe(CITED.replace('silva2019', 'eco2016'));
      expect(citeAsk.replacing).toBeNull();
    });

    it('a key typed over while the window was open is left alone, and that is said', () => {
      const { doc } = inFront('main.tex', CITED, 'words');
      const range = underlined('silva2019');
      chooseReferenceFor(range);
      doc.ytext.insert(0, 'x');
      activeEditor.view!.dispatch({ changes: { from: 0, insert: 'x' } });
      citeKey('eco2016');
      expect(doc.text()).toContain('{silva2019}');
      expect(app.notice).toBe(words.references.marks.moved);
    });

    it('Find by DOI looks up only what was typed and asked for, and adds it under the key already written', async () => {
      const { doc } = inFront('main.tex', CITED, 'words');
      findByDoiFor(underlined('silva2019'));
      expect(findAsk.open).toBe(true);
      const before = looked.length;
      await findTyped('not a number');
      expect(looked.length).toBe(before); // nothing went out
      expect(findAsk.problem).toBe(words.references.notAnIdentifier);
      expect(findAsk.open).toBe(true);
      await findTyped(' 10.1/new ');
      expect(looked.at(-1)).toEqual(['10.1/new as silva2019', false]);
      expect(doc.text()).toBe(CITED); // the text is not touched
      expect(app.notice).toBe(words.references.added('silva2019'));
      // Nothing in the text changed, so the PDF is asked for here, where the document keeps its own style.
      expect(calls).toContain('build');
    });

    it('Find by DOI cites the reference the document has already, rather than adding it twice', async () => {
      const { doc } = inFront('main.tex', CITED, 'words');
      findByDoiFor(underlined('silva2019'));
      await findTyped('10.1/had');
      expect(doc.text()).toBe(CITED.replace('silva2019', 'eco2016'));
      expect(app.notice).toBe(words.references.hadIt('silva2019', 'eco2016'));
    });

    it('Choose a label puts the label in place of the one nothing has, labelling its target first', async () => {
      disk.clear();
      disk.set('ch1.tex', 'Words.\n\\section{Method}\nMore.\n');
      app.project = { rootDir: '/a', rootFile: 'main.tex', documentFiles: ['main.tex', 'ch1.tex'] } as unknown as ProjectInfo;
      const text = `${MAIN}see \\ref{sec:gone}.\n`;
      const { doc } = inFront('main.tex', text, 'words');
      chooseLabelFor(underlined('sec:gone', 'label'));
      await settle();
      expect(referenceAsk.replacing?.name).toBe('sec:gone');
      await referTo(referenceAsk.found.find(({ file }) => file === 'ch1.tex')!);
      expect(doc.text()).toBe(text.replace('sec:gone', 'sec:method'));
      expect(tabs.get('ch1.tex')!.text()).toContain('\\section{Method}\\label{sec:method}');
      expect(referenceAsk.replacing).toBeNull();
    });
  });

  it('Comment on the bar begins a comment on the selection, in a comment of LaTeX too', () => {
    inFront('main.tex', MAIN.replace('words', '% words'), 'words');
    format('comment');
    expect(calls).toContain('comment');
    expect(app.notice).toBeNull();
  });

  it('Find opens the panel in any file, and is in the palette with its key', () => {
    open('a word', 2, 'references.bib');
    format('find');
    expect(calls).toEqual(['find']);
    const entry = allCommands().find((command) => command.id === 'format:find');
    expect([entry?.title, entry?.shortcut]).toEqual(['Find', 'Ctrl F']);
  });

  it('size and alignment are named as the menu has them', () => {
    expect(nameOf('size:LARGE')).toBe(words.format.sizes.LARGE);
    expect(nameOf('align:rest')).toBe(words.format.aligns.rest);
    expect(nameOf('pageBreak')).toBe('Page break');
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
      packages: [],
      loaded: [],
      addAt: null,
      addHyperrefAt: null,
      language: null,
      graphicsPaths: [],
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
    expect(titles).toContainEqual(['Hide the toolbar', undefined]);
    look.toolbar = false;
    expect(allCommands().map((command) => command.title)).toContain('Show the toolbar');
    look.toolbar = true;
  });
});

describe('Page', () => {
  it('saves every tab, then reads the page, and opens the window on it', async () => {
    const place = { file: 'main.tex', line: 1, text: '\\documentclass[11pt]{article}' };
    pageOnDisk = { size: { how: 'set', value: 11, place }, knownClass: true };
    inFront('main.tex', MAIN, 'words');
    calls.length = 0;
    format('page');
    expect(pageAsk.open).toBe(true);
    expect(pageAsk.page).toBeNull();
    await settle();
    expect(calls).toEqual(['save', 'read the page']);
    expect(pageAsk.page).toEqual(pageOnDisk);
    closePage();
    expect(pageAsk.open).toBe(false);
  });

  describe('Use these', () => {
    const PREAMBLE = '\\usepackage{amsmath}\n\\usepackage{setspace}\n';
    const classLine = '\\documentclass{article}';
    const edits = [
      { file: 'main.tex', line: 1, expected: classLine, text: '\\documentclass[12pt]{article}', how: 'replace' },
      { file: 'preamble.tex', line: 2, expected: '\\usepackage{setspace}', text: '\\doublespacing', how: 'after' },
      { file: 'preamble.tex', line: 1, expected: '\\usepackage{amsmath}', text: '\\usepackage{geometry}', how: 'after' },
    ];
    beforeEach(() => {
      disk.clear();
      disk.set('preamble.tex', PREAMBLE);
      tabs.delete('preamble.tex');
    });

    it('applies each edit to its file, behind, one undo step a file, and says which files', async () => {
      const { doc } = inFront('main.tex', MAIN, 'words');
      planned.answer = { edits, refused: null };
      calls.length = 0;
      await usePage({ size: 12, spacing: 'double' });
      expect(calls.slice(0, 2)).toEqual(['save', 'plan']);
      expect(planned.change).toEqual({ size: 12, spacing: 'double' });
      expect(doc.text()).toBe(MAIN.replace(classLine, '\\documentclass[12pt]{article}'));
      const preamble = tabs.get('preamble.tex')!;
      expect(preamble.text()).toBe('\\usepackage{amsmath}\n\\usepackage{geometry}\n\\usepackage{setspace}\n\\doublespacing\n');
      expect(app.activePath).toBe('main.tex');
      expect(app.notice).toBe(words.format.pageWindow.done('main.tex and preamble.tex'));
      preamble.undo.undo();
      expect(preamble.text()).toBe(PREAMBLE);
    });

    it('a file that changed since it was read stops all of them, and is said', async () => {
      const { doc } = inFront('main.tex', MAIN, 'words');
      disk.set('preamble.tex', '\\usepackage{amsmath}\n\\usepackage{xcolor}\n');
      planned.answer = { edits, refused: null };
      await usePage({ size: 12, spacing: 'double' });
      expect(doc.text()).toBe(MAIN);
      expect(tabs.get('preamble.tex')!.text()).toBe('\\usepackage{amsmath}\n\\usepackage{xcolor}\n');
      expect(app.notice).toBe(words.format.pageWindow.changed('preamble.tex'));
    });

    it('what would not take is said, with where it is set', async () => {
      const { doc } = inFront('main.tex', MAIN, 'words');
      const place = { file: 'main.tex', line: 2, text: '\\KOMAoptions{fontsize=12pt}' };
      planned.answer = { edits: [], refused: { why: 'setIn', what: place } };
      await usePage({ size: 10 });
      expect(doc.text()).toBe(MAIN);
      expect(app.notice).toBe(words.format.pageWindow.setInRefused('main.tex', 2));
      expect(app.noticeAction?.label).toBe(words.format.showLine);
    });
  });

  it('a document with no main file says so', async () => {
    pageOnDisk = null;
    inFront('main.tex', MAIN, 'words');
    format('page');
    await settle();
    expect(pageAsk.open).toBe(false);
    expect(app.notice).toBe(words.format.pageWindow.noRoot);
  });

  it('a question to Rust that fails is not taken for a folder with no main file', async () => {
    pageOnDisk = new Error('the app has no project open');
    inFront('main.tex', MAIN, 'words');
    format('page');
    await settle();
    expect(pageAsk.open).toBe(false);
    expect(app.notice).toBe(words.format.pageWindow.unread);

    planned.answer = new Error('the app has no project open');
    await usePage({ size: 12 });
    expect(app.notice).toBe(words.format.pageWindow.failed);
    planned.answer = null;
  });
});

describe('Picture ▸ From a file…', () => {
  const placed = (written: string) => ({ written, converted: false, copied: true });
  const FIGURE = (written: string, label: string) =>
    `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${written}}\n  \\caption{}\n  \\label{${label}}\n\\end{figure}`;
  const BODY = '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nsome words\n\nmore\n';

  beforeEach(async () => {
    tabs.clear();
    disk.clear();
    asked = [];
    placing = [];
    picked.paths = ['/home/a/Field Site.png'];
    live.status = new Map();
    forgetSettings();
    app.project = { rootDir: '/a' } as ProjectInfo;
  });

  it('places the chosen file, then puts the figure after the paragraph, with graphicx known', async () => {
    const { doc, view } = inFront('main.tex', BODY, 'words');
    await known(said({ loaded: ['graphicx'] }));
    format('picture:file');
    await settle();
    expect(placing.map((p) => p.path)).toEqual(['/home/a/Field Site.png']);
    placing.shift()!.resolve(placed('figures/field-site.png'));
    await settle();
    expect(doc.text()).toBe(BODY.replace('some words\n', `some words\n\n${FIGURE('figures/field-site.png', 'fig:field-site')}\n`));
    expect(view.state.selection.main.head).toBe(doc.text().indexOf('\\caption{') + '\\caption{'.length);
    expect(app.notice).toBe(words.pictures.added('figures/field-site.png'));
  });

  it('one press is one undo step, and Ctrl Z leaves the file', async () => {
    const { doc } = inFront('main.tex', BODY, 'words');
    await known(said({ loaded: ['graphicx'] }));
    format('picture:file');
    await settle();
    placing.shift()!.resolve(placed('figures/a.png'));
    await settle();
    doc.undo.undo();
    expect(doc.text()).toBe(BODY);
  });

  it('graphicx is added when the document lacks it, and both are said', async () => {
    const main = BODY.replace('\\usepackage{graphicx}', '\\usepackage{amsmath}');
    const { doc } = inFront('main.tex', main, 'words');
    await known(said());
    format('picture:file');
    await settle();
    placing.shift()!.resolve(placed('figures/a.png'));
    await settle();
    expect(doc.text()).toContain('\\usepackage{amsmath}\n\\usepackage{graphicx}');
    expect(app.notice).toBe(`${words.pictures.added('figures/a.png')} ${words.format.added('\\usepackage{graphicx}')}`);
  });

  it('the cursor moved during the picker: the figure follows the cursor of the moment the file arrived', async () => {
    const { doc, view } = inFront('main.tex', BODY, 'words');
    await known(said({ loaded: ['graphicx'] }));
    format('picture:file');
    await settle();
    view.dispatch({ selection: { anchor: BODY.indexOf('more') } });
    placing.shift()!.resolve(placed('figures/a.png'));
    await settle();
    expect(doc.text()).toBe(`${BODY.slice(0, -1)}\n\n${FIGURE('figures/a.png', 'fig:a')}\n`);
  });

  it('another tab in front when the file arrives: nothing is written, and the notice says where the picture is', async () => {
    const { doc } = inFront('main.tex', BODY, 'words');
    await known(said({ loaded: ['graphicx'] }));
    format('picture:file');
    await settle();
    inFront('other.tex', 'other words', 'words');
    placing.shift()!.resolve(placed('figures/a.png'));
    await settle();
    expect(doc.text()).toBe(BODY);
    expect(app.notice).toBe(words.pictures.elsewhere('figures/a.png'));
  });

  it('several chosen become several figures, in order', async () => {
    picked.paths = ['/x/a.png', '/x/b.png'];
    const { doc } = inFront('main.tex', BODY, 'words');
    await known(said({ loaded: ['graphicx'] }));
    format('picture:file');
    await settle();
    placing.shift()!.resolve(placed('figures/a.png'));
    await settle();
    placing.shift()!.resolve(placed('figures/b.png'));
    await settle();
    expect(doc.text().indexOf('figures/a.png')).toBeLessThan(doc.text().indexOf('figures/b.png'));
    expect(doc.text()).toContain('\\label{fig:b}');
  });

  it('in a letter, several chosen stay together where the cursor was, not after the next paragraph (S19 review)', async () => {
    picked.paths = ['/x/a.png', '/x/b.png'];
    const letter = BODY.replace('{article}', '{letter}');
    const { doc } = inFront('main.tex', letter, 'words');
    await known(said({ loaded: ['graphicx'], class: { name: 'letter', options: [], place: { file: 'main.tex', line: 1, text: '' } } }));
    format('picture:file');
    await settle();
    placing.shift()!.resolve(placed('figures/a.png'));
    await settle();
    placing.shift()!.resolve(placed('figures/b.png'));
    await settle();
    const text = doc.text();
    expect(text.indexOf('figures/a.png')).toBeLessThan(text.indexOf('figures/b.png'));
    expect(text.indexOf('figures/b.png')).toBeLessThan(text.indexOf('more'));
  });

  it('a kind no engine reads is said, and nothing is written', async () => {
    const { doc } = inFront('main.tex', BODY, 'words');
    await known(said({ loaded: ['graphicx'] }));
    format('picture:file');
    await settle();
    placing.shift()!.reject({ kind: 'kind', extension: 'heic' });
    await settle();
    expect(doc.text()).toBe(BODY);
    expect(app.notice).toBe(words.pictures.failed.kind);
  });

  it('a picture that fails stops the ones after it, and what is said is why', async () => {
    picked.paths = ['/x/a.heic', '/x/b.png'];
    const { doc } = inFront('main.tex', BODY, 'words');
    await known(said({ loaded: ['graphicx'] }));
    format('picture:file');
    await settle();
    placing.shift()!.reject({ kind: 'kind', extension: 'heic' });
    await settle();
    expect(placing).toEqual([]);
    expect(doc.text()).toBe(BODY);
    expect(app.notice).toBe(words.pictures.failed.kind);
  });

  it('a live session adds its sentence to the notice', async () => {
    inFront('main.tex', BODY, 'words');
    live.status = new Map([['main.tex', 'connected' as never]]);
    await known(said({ loaded: ['graphicx'] }));
    format('picture:file');
    await settle();
    placing.shift()!.resolve(placed('figures/a.png'));
    await settle();
    expect(app.notice).toBe(`${words.pictures.added('figures/a.png')} ${words.pictures.live}`);
  });

  it('a cancelled picker does nothing', async () => {
    picked.paths = null;
    const { doc } = inFront('main.tex', BODY, 'words');
    format('picture:file');
    await settle();
    expect(placing).toEqual([]);
    expect(doc.text()).toBe(BODY);
  });

  describe('pasted', () => {
    const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

    it('its bytes are placed, and the figure goes after the paragraph of the paste', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      pastePicture(png, null, view as unknown as EditorView, 0);
      await settle();
      expect(placing.map((p) => p.path)).toEqual(['(no name) 3']);
      placing.shift()!.resolve(placed('figures/picture-1.png'));
      await settle();
      expect(doc.text()).toBe(BODY.replace('some words\n', `some words\n\n${FIGURE('figures/picture-1.png', 'fig:picture-1')}\n`));
      expect(app.notice).toBe(words.pictures.added('figures/picture-1.png'));
    });

    it('where the paste was is followed while the bytes travel', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      pastePicture(png, 'Field Site.png', view as unknown as EditorView, 0);
      await settle();
      // Text typed above meanwhile, and the cursor gone elsewhere.
      view.dispatch({ changes: { from: BODY.indexOf('some'), insert: 'Typed.\n\n' }, selection: { anchor: 0 } });
      placing.shift()!.resolve(placed('figures/field-site.png'));
      await settle();
      const text = doc.text();
      expect(text.indexOf('\\begin{figure}')).toBeGreaterThan(text.indexOf('some words'));
      expect(text.indexOf('\\begin{figure}')).toBeLessThan(text.indexOf('more'));
    });

    it('of two pictures the first is taken, and the notice says one at a time', async () => {
      const { view } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      pastePicture(png, null, view as unknown as EditorView, 1);
      await settle();
      placing.shift()!.resolve(placed('figures/picture-1.png'));
      await settle();
      expect(app.notice).toBe(`${words.pictures.added('figures/picture-1.png')} ${words.pictures.oneAtATime}`);
    });

    it('read from the clipboard by Rust, it goes in the same way', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      pictureFromClipboard(view as unknown as EditorView);
      await settle();
      expect(placing.map((p) => p.path)).toEqual(['the clipboard']);
      placing.shift()!.resolve(placed('figures/picture-1.png'));
      await settle();
      expect(doc.text()).toContain(FIGURE('figures/picture-1.png', 'fig:picture-1'));
    });

    it('with no picture on the clipboard, nothing is written or said', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      app.notice = null;
      pictureFromClipboard(view as unknown as EditorView);
      await settle();
      placing.shift()!.resolve(null);
      await settle();
      expect(doc.text()).toBe(BODY);
      expect(app.notice).toBeNull();
      await expect(placeAndInsert(async () => null)).resolves.toBeNull();
    });
  });

  describe('dropped', () => {
    it('three pictures make three figures in order, each after the one before, from where they were dropped', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'more');
      await known(said({ loaded: ['graphicx'] }));
      dropPictures(['/x/a.png', '/x/b.jpg', '/x/c.pdf'], BODY.indexOf('some words') + 'some words'.length, view as unknown as EditorView);
      for (const written of ['figures/a.png', 'figures/b.jpg', 'figures/c.pdf']) {
        await settle();
        placing.shift()!.resolve(placed(written));
      }
      await settle();
      const text = doc.text();
      const [a, b, c] = ['figures/a.png', 'figures/b.jpg', 'figures/c.pdf'].map((w) => text.indexOf(w));
      expect(text.indexOf('some words')).toBeLessThan(a!);
      expect(a).toBeLessThan(b!);
      expect(b).toBeLessThan(c!);
      expect(c).toBeLessThan(text.indexOf('more'));
    });

    it('files that are not pictures are said, and the pictures among them still go in', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      dropPictures(['/x/notes.tex', '/x/a.png'], BODY.length - 1, view as unknown as EditorView);
      await settle();
      expect(placing.map((p) => p.path)).toEqual(['/x/a.png']);
      placing.shift()!.resolve(placed('figures/a.png'));
      await settle();
      expect(doc.text()).toContain('figures/a.png');
      expect(app.notice).toBe(`${words.pictures.added('figures/a.png')} ${words.pictures.onlyPictures}`);
    });

    it('a HEIC alone gets the kind sentence; any other file, that only pictures can be dropped', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'words');
      dropPictures(['/x/IMG_1.HEIC'], 0, view as unknown as EditorView);
      expect(app.notice).toBe(words.pictures.failed.kind);
      dropPictures(['/x/notes.docx'], 0, view as unknown as EditorView);
      expect(app.notice).toBe(words.pictures.onlyPictures);
      await settle();
      expect(placing).toEqual([]);
      expect(doc.text()).toBe(BODY);
    });

    it('a picture that fails stops the ones after it', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      dropPictures(['/x/a.png', '/x/b.png'], BODY.length - 1, view as unknown as EditorView);
      await settle();
      placing.shift()!.reject({ kind: 'read' });
      await settle();
      expect(placing).toEqual([]);
      expect(doc.text()).toBe(BODY);
      expect(app.notice).toBe(words.pictures.failed.read);
    });

    it('where they were dropped is followed while the file is copied', async () => {
      const { doc, view } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      dropPictures(['/x/a.png'], BODY.indexOf('some words') + 'some words'.length, view as unknown as EditorView);
      await settle();
      view.dispatch({ changes: { from: BODY.indexOf('some'), insert: 'Typed first.\n\n' } });
      placing.shift()!.resolve(placed('figures/a.png'));
      await settle();
      const text = doc.text();
      expect(text.indexOf('figures/a.png')).toBeGreaterThan(text.indexOf('some words'));
      expect(text.indexOf('figures/a.png')).toBeLessThan(text.indexOf('more'));
    });
  });

  describe('its size, and replacing it', () => {
    const PICTURED = '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\includegraphics{figures/a.png}\n\\end{document}\n';

    it('a size is written where the cursor is on a picture', async () => {
      const { doc } = inFront('main.tex', PICTURED, 'figures');
      await known(said({ loaded: ['graphicx'] }));
      format('picture:small');
      expect(doc.text()).toContain('\\includegraphics[width=0.5\\linewidth]{figures/a.png}');
    });

    it('with no picture there, nothing is written and why is said', async () => {
      const { doc } = inFront('main.tex', BODY, 'words');
      await known(said({ loaded: ['graphicx'] }));
      format('picture:full');
      expect(doc.text()).toBe(BODY);
      expect(app.notice).toBe(words.format.reasons.noPicture);
    });

    it('Replace the picture… places the file chosen and swaps the name only', async () => {
      picked.paths = ['/x/b.jpg'];
      const { doc } = inFront('main.tex', PICTURED, 'figures');
      await known(said({ loaded: ['graphicx'] }));
      format('picture:replace');
      await settle();
      expect(placing.map((p) => p.path)).toEqual(['/x/b.jpg']);
      placing.shift()!.resolve(placed('figures/b.jpg'));
      await settle();
      expect(doc.text()).toBe(PICTURED.replace('figures/a.png', 'figures/b.jpg'));
    });

    it('Replace, with another tab in front when the file arrives: nothing is written, and where it is is said', async () => {
      picked.paths = ['/x/b.jpg'];
      const { doc } = inFront('main.tex', PICTURED, 'figures');
      format('picture:replace');
      await settle();
      inFront('other.tex', 'other words', 'words');
      placing.shift()!.resolve(placed('figures/b.jpg'));
      await settle();
      expect(doc.text()).toBe(PICTURED);
      expect(app.notice).toBe(words.pictures.elsewhere('figures/b.jpg'));
    });

    it('Replace, with the picker cancelled, does nothing', async () => {
      picked.paths = null;
      const { doc } = inFront('main.tex', PICTURED, 'figures');
      format('picture:replace');
      await settle();
      expect(placing).toEqual([]);
      expect(doc.text()).toBe(PICTURED);
    });

    it('Replace with no picture at the cursor says so, and opens no picker', async () => {
      const { doc } = inFront('main.tex', BODY, 'words');
      format('picture:replace');
      await settle();
      expect(placing).toEqual([]);
      expect(doc.text()).toBe(BODY);
      expect(app.notice).toBe(words.format.reasons.noPicture);
    });
  });
});
