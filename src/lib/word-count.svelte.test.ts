// S20.6: when the word count is asked for, with a fake Rust that records every call.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentCount } from './ipc';

const calls: unknown[][] = [];
let answers: Record<string, (...args: any[]) => unknown> = {};

vi.mock('./ipc', () => ({
  ipc: new Proxy({}, {
    get: (_target, name: string) => (...args: unknown[]) => {
      calls.push([name, ...args]);
      if (name.startsWith('on')) return Promise.resolve(() => {});
      return Promise.resolve(answers[name]?.(...args) ?? null);
    },
  }),
}));

const { app } = await import('./state.svelte');
const { wordCount, scheduleDocumentCount, forgetDocumentCount, selectionChanged } = await import('./word-count.svelte');

const counted = (words: number): DocumentCount => ({
  total: { words, charactersWithSpaces: words * 6, charactersWithoutSpaces: words * 5 },
  chapters: [],
  notRead: [],
  notFollowed: [],
  wholeDocument: true,
});

beforeEach(() => {
  calls.length = 0;
  answers = {};
  vi.useFakeTimers();
  forgetDocumentCount();
  selectionChanged('');
});

afterEach(() => {
  vi.useRealTimers();
});

const named = (name: string) => calls.filter((call) => call[0] === name);

describe('word count state', () => {
  it('counts a selection once it stops changing, and forgets it when it is gone', async () => {
    answers.countWords = () => ({ words: 3, charactersWithSpaces: 5, charactersWithoutSpaces: 3 });
    selectionChanged('a b');
    selectionChanged('a b c');
    await vi.advanceTimersByTimeAsync(149);
    expect(named('countWords')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(named('countWords')).toEqual([['countWords', 'a b c']]);
    expect(wordCount.selection?.words).toBe(3);
    selectionChanged('');
    expect(wordCount.selection).toBeNull();
  });

  it('asks for the open file when there is no main file, and for the document when there is', async () => {
    const project = { rootDir: '/d', title: 'd', rootFile: null as string | null, buildDir: '', tree: [], documentFiles: [], documentFilesComplete: true };
    app.project = project as never;
    app.activePath = 'notes.tex';
    scheduleDocumentCount();
    await vi.advanceTimersByTimeAsync(1000);
    app.project = { ...project, rootFile: 'main.tex' } as never;
    scheduleDocumentCount();
    await vi.advanceTimersByTimeAsync(1000);
    expect(named('documentWordCount')).toEqual([
      ['documentWordCount', 'notes.tex'],
      ['documentWordCount', null],
    ]);
  });

  it('drops an answer that comes back after the document changed', async () => {
    let answer: (value: DocumentCount) => void = () => {};
    answers.documentWordCount = () => new Promise<DocumentCount>((resolve) => (answer = resolve));
    scheduleDocumentCount();
    await vi.advanceTimersByTimeAsync(1000);
    forgetDocumentCount();
    answer(counted(10));
    await vi.advanceTimersByTimeAsync(0);
    expect(wordCount.document).toBeNull();
  });

  it('keeps the newest answer when an older question is answered last', async () => {
    const waiting: Array<(value: DocumentCount) => void> = [];
    answers.documentWordCount = () => new Promise<DocumentCount>((resolve) => waiting.push(resolve));
    scheduleDocumentCount();
    await vi.advanceTimersByTimeAsync(1000);
    scheduleDocumentCount();
    await vi.advanceTimersByTimeAsync(1000);
    expect(waiting.length).toBeGreaterThanOrEqual(2);
    const older = waiting[waiting.length - 2]!;
    const newer = waiting[waiting.length - 1]!;
    newer(counted(20));
    await vi.advanceTimersByTimeAsync(0);
    older(counted(10));
    await vi.advanceTimersByTimeAsync(0);
    expect(wordCount.document?.total.words).toBe(20);
  });

  it('keeps an answer that is still about this document', async () => {
    answers.documentWordCount = () => counted(12);
    scheduleDocumentCount();
    // The throttle is the module's, so it may be waiting out the count of the test before.
    await vi.advanceTimersByTimeAsync(1000);
    expect(wordCount.document?.total.words).toBe(12);
  });
});
