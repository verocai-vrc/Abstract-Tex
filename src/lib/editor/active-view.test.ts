// When the bar's facts are read: after the paint, never in the keystroke, and only for the view there is.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activeEditor, factsMayHaveChanged, setActiveView } from './active-view.svelte';
import { NO_FACTS } from './format/reader';

let frames: Array<() => void> = [];
const nextFrame = async () => {
  const now = frames;
  frames = [];
  for (const frame of now) frame();
  await vi.advanceTimersByTimeAsync(0);
};

const viewOf = (doc: string, at: number): EditorView =>
  ({ state: EditorState.create({ doc, selection: { anchor: at } }) }) as unknown as EditorView;

beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frames.push(frame));
  setActiveView(null, null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reads them after the next frame when the cursor moved', async () => {
  const view = viewOf('\\textbf{a}', 9);
  setActiveView(view, 'main.tex');
  expect(activeEditor.facts).toBe(NO_FACTS);
  await nextFrame();
  expect(activeEditor.facts.inline.bold).toBe(true);
});

it('reads them once for many moves in a frame', async () => {
  const view = viewOf('a', 0);
  setActiveView(view, 'main.tex');
  for (let i = 0; i < 10; i++) factsMayHaveChanged(view, false);
  expect(frames).toHaveLength(1);
});

it('waits for the typing to stop: 100 ms after the last letter', async () => {
  const view = viewOf('\\textbf{a}', 9);
  setActiveView(view, 'main.tex');
  for (let i = 0; i < 5; i++) {
    factsMayHaveChanged(view, true);
    factsMayHaveChanged(view, false); // each letter moves the cursor too
    await nextFrame();
    await vi.advanceTimersByTimeAsync(90);
  }
  expect(activeEditor.facts.inline.bold).toBe(false);
  await vi.advanceTimersByTimeAsync(10);
  expect(activeEditor.facts.inline.bold).toBe(true);
});

it('keeps nothing of a view that is gone', async () => {
  const view = viewOf('\\textbf{a}', 9);
  setActiveView(view, 'main.tex');
  setActiveView(null, null);
  await nextFrame();
  await vi.advanceTimersByTimeAsync(1000);
  expect(activeEditor.facts).toBe(NO_FACTS);
  expect([activeEditor.view, activeEditor.path]).toEqual([null, null]);
});

it('takes no facts of another view than the one in front', async () => {
  const view = viewOf('\\textbf{a}', 9);
  setActiveView(view, 'main.tex');
  setActiveView(viewOf('a', 1), 'main.tex');
  factsMayHaveChanged(view, true);
  await nextFrame();
  await vi.advanceTimersByTimeAsync(1000);
  expect(activeEditor.facts.inline.bold).toBe(false);
});

it('does not read a file where LaTeX is not written, or a selection of a whole book', async () => {
  setActiveView(viewOf('\\textbf{a}', 9), 'references.bib');
  await nextFrame();
  expect(activeEditor.facts).toBe(NO_FACTS);
  const long = `\\textbf{${'word '.repeat(40_000)}}`;
  const all = { state: EditorState.create({ doc: long, selection: { anchor: 0, head: long.length } }) } as unknown as EditorView;
  setActiveView(all, 'main.tex');
  await nextFrame();
  expect(activeEditor.facts).toBe(NO_FACTS);
});

it('reads no rune on the way: an effect of Editor.svelte says which view it is, and would run again for ever', () => {
  const source = readFileSync(join(__dirname, 'active-view.svelte.ts'), 'utf8');
  for (const name of ['setActiveView', 'factsMayHaveChanged']) {
    const body = new RegExp(`function ${name}\\(([\\s\\S]*?)\\n}\\n`).exec(source)![1]!;
    expect(body.replace(/activeEditor\.\w+ = /g, '')).not.toContain('activeEditor');
  }
});
