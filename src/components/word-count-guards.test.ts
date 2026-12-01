// Guards over the word count's two components, as `start.test.ts` guards the start screen: there is no
// render here, so each rule is read from the source it must not quietly stop obeying (S20.10).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { words } from '../lib/words';

const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');

describe('the word count window', () => {
  const source = read('WordCountWindow.svelte');

  it('shows the pages only of the whole document: not a compared PDF, not a chapter draft', () => {
    expect(source).toMatch(/!compare\.mode/);
    expect(source).toMatch(/app\.pdfDraftOf === null/);
  });

  it('names the files it could not follow, in words that are not in the component', () => {
    expect(source).toContain('said.notFollowed(counted.notFollowed)');
    expect(words.wordCount.notFollowed(['\\import{a/}{b}'])).toContain('\\import{a/}{b}');
  });
});

describe('the writing area, for the word count', () => {
  const source = read('Editor.svelte');

  it('forgets the selection when its view goes, so the next tab is not told of it', () => {
    const teardown = source.slice(source.indexOf('created.destroy()'));
    expect(teardown).toMatch(/selectionChanged\(''\)/);
    expect(teardown).toMatch(/toldOfSelection = false/);
  });

  it('counts a selection only in a file of writing, not in a .bib', () => {
    expect(source).toMatch(/!isCitingSource\(path\)/);
  });
});
