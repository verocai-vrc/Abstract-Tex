// The document's style and its generated file, from the index and the question to the disk and the build.

import { flushSync } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenDocument } from './document';
import type { BibliographyIndex, ProjectInfo, Settings } from './ipc';

/** Everything that reached Rust or the build, in order. */
const calls: string[] = [];
const tabs = new Map<string, OpenDocument>();
let onDisk = '';
let styleInToml: 'abnt' | 'apa' | 'ieee' | 'own' | null = null;
let settingsNow: Settings | null = null;

vi.mock('./controller.svelte', () => ({
  tell: (sentence: string) => void (app.notice = sentence),
  openBehind: async (path: string) => tabs.get(path) ?? null,
  saveOpenFiles: async () => void calls.push('save'),
  triggerCompile: async () => void calls.push('build'),
  scheduleTreeRefresh: () => undefined,
}));
vi.mock('./ipc', () => ({
  ipc: {
    referencesStyle: async () => styleInToml,
    setReferencesStyle: async (style: string) => void calls.push(`toml ${style}`),
    writeReferencesFile: async (text: string) => {
      if (text === onDisk) return false;
      onDisk = text;
      calls.push('write');
      return true;
    },
    documentSettings: async () => settingsNow,
    createFile: async (path: string) => void calls.push(`create ${path}`),
  },
}));
vi.mock('./references/references', () => ({
  formatter: {
    document: async ({ input }: { input: { cited: Array<{ keys: string[] }> } }) => ({
      citations: new Map(input.cited.map((each) => [`parens|||${each.keys.join(',')}`, `(${each.keys.join('; ')})`])),
      list: [],
      missing: [],
    }),
  },
}));

const { app } = await import('./state.svelte');
const { bibliography } = await import('./bibliography.svelte');
const { words } = await import('./words');
const { references, styleAsk, withStyle, chooseStyle, cancelStyle, readReferencesStyle, referencesIndexChanged } =
  await import('./references-controller.svelte');

const settle = async (): Promise<void> => {
  flushSync();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  flushSync();
};

function index(keys: string[], bibExists = true): BibliographyIndex {
  return {
    files: [{ path: 'references.bib', exists: bibExists, entryCount: 0, problems: [], origin: { kind: 'named' } }],
    entries: [],
    citations: [],
    uses: keys.map((key) => ({ command: 'citep', keys: [key], prefix: null, suffix: null, file: 'main.tex', line: 1, column: 0 })),
    csl: [],
    hasNociteStar: false,
  } as unknown as BibliographyIndex;
}

const MAIN = '\\documentclass{article}\n\\begin{document}\nText.\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}';

function documentWith(text: string): OpenDocument {
  const backend = { writeFile: async () => undefined, diffOps: async () => [], afterSave: () => undefined };
  return new OpenDocument('main.tex', text, backend, 1e9);
}

beforeEach(async () => {
  calls.length = 0;
  tabs.clear();
  onDisk = '';
  styleInToml = null;
  app.notice = null;
  settingsNow = {
    class: { name: 'article', options: [], place: { file: 'main.tex', line: 1, text: '\\documentclass{article}' } },
    usesChapters: false,
    files: ['main.tex'],
    packages: [],
    loaded: [],
    addAt: { place: { file: 'main.tex', line: 1, text: '\\documentclass{article}' }, side: 'after' },
    addHyperrefAt: null,
    language: null,
    graphicsPaths: [],
  };
  bibliography.index = null;
  app.project = null;
  await settle();
});

async function open(style: typeof styleInToml): Promise<void> {
  styleInToml = style;
  app.project = { rootDir: '/doc', rootFile: 'main.tex' } as ProjectInfo;
  await readReferencesStyle(); // as the controller does when a document opens
}

/** A new index, as the controller hands on `bibliography:changed`. */
async function indexChanged(next: BibliographyIndex): Promise<void> {
  bibliography.index = next;
  referencesIndexChanged();
  await settle();
}

describe('the generated file', () => {
  it('is made when the index changes in an app style, with a build only when its text changed', async () => {
    await open('apa');
    expect(references.style).toBe('apa');
    await indexChanged(index(['silva2019']));
    expect(calls).toEqual(['write', 'build']);
    expect(onDisk).toContain('\\abx@def{parens}{}{}{silva2019}{(silva2019)}');

    await indexChanged(index(['silva2019'])); // a save that changed nothing the file says
    expect(calls).toEqual(['write', 'build']);
  });

  it('is not made for a document with its own style, or none', async () => {
    await open('own');
    await indexChanged(index(['silva2019']));
    await open(null);
    await indexChanged(index(['eco2016']));
    expect(calls).toEqual([]);
  });
});

describe('the style question', () => {
  it('is asked the first time, and Keep the document\'s own is offered only to a document that has one', async () => {
    await open(null);
    const opened: string[] = [];
    withStyle(() => opened.push('cite'), [MAIN]);
    expect(styleAsk.open).toBe(true);
    expect(styleAsk.offerOwn).toBe(false);
    cancelStyle();
    expect(opened).toEqual([]);

    withStyle(() => opened.push('cite'), ['\\bibliographystyle{abntex2-alf}']);
    expect(styleAsk.offerOwn).toBe(true);
    cancelStyle();

    settingsNow!.loaded = ['biblatex'];
    const { documentSettings } = await import('./settings.svelte');
    documentSettings.current = settingsNow;
    withStyle(() => opened.push('cite'), [MAIN]);
    expect(styleAsk.open).toBe(false);
    expect(opened).toEqual(['cite']);
    documentSettings.current = null;
  });

  it('is not asked again once a style is kept', async () => {
    await open('ieee');
    const opened: string[] = [];
    withStyle(() => opened.push('cite'), [MAIN]);
    expect(styleAsk.open).toBe(false);
    expect(opened).toEqual(['cite']);
  });

  it('answered with a style: kept, the file made before the settings change, the settings changed, then Cite', async () => {
    await open(null);
    await indexChanged(index(['silva2019'], false));
    const doc = documentWith(MAIN);
    tabs.set('main.tex', doc);
    const opened: string[] = [];
    withStyle(() => opened.push('cite'), [MAIN]);
    await chooseStyle('abnt', 'article');
    await settle();
    expect(calls.slice(0, 3)).toEqual(['toml abnt', 'write', 'save']);
    expect(calls).toContain('create references.bib');
    expect(calls).not.toContain('build'); // the edits' own save builds; the file alone needs none
    expect(doc.text()).toBe(
      '\\documentclass{article}\n\\input{abstract-references}\n\\begin{document}\nText.\n\n\\bibliography{references}\n\\end{document}',
    );
    expect(app.notice).toBe(words.references.styleSet('ABNT'));
    expect(opened).toEqual(['cite']);
    expect(references.style).toBe('abnt');
  });

  it("answered with the document's own: kept, and nothing else changes", async () => {
    await open(null);
    const doc = documentWith(MAIN);
    tabs.set('main.tex', doc);
    withStyle(() => undefined, ['\\bibliographystyle{apalike}']);
    await chooseStyle('own', 'article');
    await settle();
    expect(calls).toEqual(['toml own']);
    expect(doc.text()).toBe(MAIN);
  });
});
