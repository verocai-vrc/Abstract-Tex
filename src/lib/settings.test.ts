// When the settings are asked for, and which answer is kept.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Settings } from './ipc';

let asked: Array<(answer: Settings | null | Error) => void> = [];
vi.mock('./ipc', () => ({
  ipc: {
    documentSettings: () =>
      new Promise<Settings | null>((resolve, reject) => {
        asked.push((answer) => (answer instanceof Error ? reject(answer) : resolve(answer)));
      }),
  },
}));

const { documentSettings, forgetSettings, readSettings, settingsAreKnown, settingsMayHaveChanged } = await import('./settings.svelte');

const settings = (name: string, files = ['main.tex', 'preamble.tex']): Settings => ({
  class: { name, options: [], place: { file: 'main.tex', line: 1, text: '' } },
  usesChapters: false,
  files,
  packages: [],
  loaded: [],
  addAt: null,
  addHyperrefAt: null,
  language: null,
  graphicsPaths: [],
});

const className = () => documentSettings.current?.class?.name;

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  forgetSettings();
});
afterEach(() => void vi.useRealTimers());

it('asks at once for a document that was opened', async () => {
  void readSettings();
  expect(asked).toHaveLength(1);
  asked[0]!(settings('book'));
  await vi.advanceTimersByTimeAsync(0);
  expect(className()).toBe('book');
});

it('asks again 300 ms after one of its files changed, once for several changes', async () => {
  void readSettings();
  asked[0]!(settings('book'));
  await vi.advanceTimersByTimeAsync(0);
  settingsMayHaveChanged('chapter.tex');
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toHaveLength(1);
  settingsMayHaveChanged('preamble.tex');
  await vi.advanceTimersByTimeAsync(200);
  settingsMayHaveChanged('main.tex');
  await vi.advanceTimersByTimeAsync(299);
  expect(asked).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(asked).toHaveLength(2);
  expect(className()).toBe('book'); // what is known stands until it is known better
});

it('keeps the newest answer, whichever comes last', async () => {
  void readSettings();
  void readSettings();
  asked[1]!(settings('article'));
  asked[0]!(settings('book'));
  await vi.advanceTimersByTimeAsync(0);
  expect(className()).toBe('article');
});

it('keeps no answer about a document that was left', async () => {
  void readSettings();
  forgetSettings();
  asked[0]!(settings('book'));
  await vi.advanceTimersByTimeAsync(0);
  expect(documentSettings.current).toBeNull();
});

it('knows nothing of a document with no main file, and says nothing when the question fails', async () => {
  void readSettings();
  asked[0]!(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(documentSettings.current).toBeNull();
  void readSettings();
  asked[1]!(new Error('the disk is gone'));
  await vi.advanceTimersByTimeAsync(0);
  expect(documentSettings.current).toBeNull();
  settingsMayHaveChanged('main.tex'); // nothing is known, so it may be one of its files
  await vi.advanceTimersByTimeAsync(300);
  expect(asked).toHaveLength(3);
});

it('is known from an answer until one of its files changes, and not from an answer asked for before', async () => {
  expect(settingsAreKnown()).toBe(false);
  const reading = readSettings();
  expect(settingsAreKnown()).toBe(false);
  asked[0]!(settings('book'));
  expect((await reading)?.class?.name).toBe('book');
  expect(settingsAreKnown()).toBe(true);
  settingsMayHaveChanged('chapter.tex');
  expect(settingsAreKnown()).toBe(true);
  settingsMayHaveChanged('mine.sty');
  expect(settingsAreKnown()).toBe(false);
  void readSettings();
  settingsMayHaveChanged('main.tex');
  asked[1]!(settings('book'));
  await vi.advanceTimersByTimeAsync(0);
  expect(settingsAreKnown()).toBe(false);
  forgetSettings();
  void readSettings();
  asked[2]!(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(settingsAreKnown()).toBe(true); // that there is no main file is known too
  const failing = readSettings();
  asked[3]!(new Error('no'));
  expect(await failing).toBeUndefined();
  expect(settingsAreKnown()).toBe(false);
  forgetSettings();
  expect(settingsAreKnown()).toBe(false);
});
