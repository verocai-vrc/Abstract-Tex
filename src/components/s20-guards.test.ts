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

describe('the bar under the PDF', () => {
  const source = read('PdfBar.svelte');

  it('is a group, since each control is its own Tab stop, and says what it holds', () => {
    expect(source).not.toMatch(/role="toolbar"/);
    expect(source).toContain('aria-label={words.pdfBar.group}');
  });

  it('follows the scroll again once Enter or Escape is pressed, though the box keeps the focus', () => {
    const keydown = source.slice(source.indexOf('function onPageKeydown'), source.indexOf('const zoomGroups'));
    expect(keydown.match(/editing = false/g)?.length).toBe(2);
    expect(source).toMatch(/oninput=\{\(\) => \(editing = true\)\}/);
  });

  it('groups the digits of the page count and says nothing before a PDF is drawn', () => {
    expect(source).toContain('view.pages > 0 ? words.pdfBar.of(formatCount(view.pages)) :');
  });
});

describe('the Page window', () => {
  it('draws its Letters list from the theme: the native look was dark and faint in the light look', () => {
    const source = read('PageWindow.svelte');
    expect(source).toMatch(/select \{[^}]*appearance: none/);
  });
});
