// The bar's decisions (S18.5), with literals.

import { describe, expect, it } from 'vitest';
import { NO_FACTS, type Place } from './editor/format/reader';
import { rove, typeahead, whatFits, whyGrey, type Where } from './format-bar';
import { TABLE_CHANGES } from './format-controller.svelte';

const given = (at: Partial<Omit<Where, 'facts'>> & { place?: Place }): Where => {
  const { place, ...rest } = at;
  return { path: 'a.tex', hasView: true, family: 'article', inSettings: false, ...rest, facts: { ...NO_FACTS, place: place ?? 'text' } };
};

describe('what fits', () => {
  it('folds from the right, with room kept for More', () => {
    expect(whatFits([100, 100, 100], 340, 40)).toBe(3);
    expect(whatFits([100, 100, 100], 339, 40)).toBe(2);
    expect(whatFits([100, 100, 100], 0, 40)).toBe(0);
    expect(whatFits([], 500, 40)).toBe(0);
  });

  it('never skips a group for a narrower one after it', () => expect(whatFits([100, 300, 10], 200, 40)).toBe(1));
});

describe('why a button is grey', () => {
  it.each([
    ['bold', { path: null, hasView: false }, 'noDocument'],
    ['bold', { path: 'a.bib' }, 'onlyTex'],
    ['bold', { path: 'a.tex', hasView: false }, 'conflict'],
    ['bold', { place: 'comment' }, 'comment'],
    ['bold', { place: 'verbatim' }, 'verbatim'],
    ['bold', { place: 'formula' }, null],
    ['underline', { place: 'formula' }, null],
    ['italic', { place: 'formula' }, 'formula'],
    ['smallCaps', { place: 'formula' }, 'formula'],
    ['clear', { place: 'formula' }, null],
    ['bold', { place: 'settings' }, null],
    ['bold', { place: 'name' }, null],
    ['bold', { path: 'a.ltx' }, null],
    ['bold', {}, null],
  ] as const)('%s %o', (id, at, reason) => expect(whyGrey(id, given(at))).toBe(reason));

  it.each([
    [{ family: 'letter' }, 'noHeadings'],
    [{ place: 'settings' }, 'settings'],
    [{ place: 'after' }, 'after'],
    [{ path: 'preamble.tex', inSettings: true }, 'settings'],
    [{ place: 'formula' }, null],
    [{ place: 'verbatim' }, 'verbatim'],
    [{}, null],
  ] as const)('a heading %o', (at, reason) => {
    expect(whyGrey('heading:section', given(at))).toBe(reason);
    expect(whyGrey('heading:none', given(at))).toBe(reason);
    expect(whyGrey('headingNumber', given(at))).toBe(reason);
  });

  it.each([
    ['pageBreak', { family: 'beamer' }, 'inSlides'],
    ['pageBreak', { place: 'settings' }, 'settings'],
    ['pageBreak', {}, null],
    ['contents', { family: 'letter' }, 'noContents'],
    ['contents', { family: 'moderncv' }, 'noContents'],
    ['footnote', { family: 'moderncv' }, 'noFootnotes'],
    ['formula:line', { place: 'formula' }, 'formula'],
    ['formula:numbered', { place: 'formula' }, 'formula'],
    ['signs', { place: 'formula' }, null],
    ['cite', { place: 'formula' }, 'formula'],
    ['reference', { place: 'formula' }, 'formula'],
    ['comment', { place: 'comment' }, null],
    ['find', { place: 'verbatim' }, null],
    ['page', { place: 'formula' }, null],
    ['page', { place: 'comment' }, null],
    ['comment', { place: 'formula' }, null],
    ['signs', { place: 'comment' }, 'comment'],
    ['contents', { family: 'beamer' }, null],
    ['contents', { place: 'after' }, 'after'],
    ['align:centre', { place: 'settings' }, 'settings'],
    ['footnote', { place: 'formula' }, 'formula'],
    ['link', { place: 'formula' }, 'formula'],
    ['size:large', { place: 'formula' }, 'formula'],
    ['strike', { place: 'formula' }, 'formula'],
    ['footnote', {}, null],
  ] as const)('%s %o', (id, at, reason) => expect(whyGrey(id, given(at))).toBe(reason));

  it.each(['bullets', 'numbers', 'quotation'] as const)('%s, as any paragraph', (id) => {
    expect(whyGrey(id, given({ place: 'settings' }))).toBe('settings');
    expect(whyGrey(id, given({ inSettings: true }))).toBe('settings');
    expect(whyGrey(id, given({ place: 'after' }))).toBe('after');
    expect(whyGrey(id, given({ family: 'letter' }))).toBeNull();
    expect(whyGrey(id, given({ place: 'formula' }))).toBeNull();
  });

  it('a heading this kind of document does not have', () => {
    expect(whyGrey('heading:chapter', given({}))).toBe('noSuchHeading');
    expect(whyGrey('heading:chapter', given({ family: 'report' }))).toBeNull();
    expect(whyGrey('heading:slide', given({}))).toBe('noSuchHeading');
    expect(whyGrey('bold', given({ inSettings: true }))).toBeNull();
  });

  it('undo is never grey for where the cursor is, or in what file', () => {
    expect(whyGrey('undo', given({ place: 'verbatim' }))).toBeNull();
    expect(whyGrey('redo', given({ path: 'a.bib' }))).toBeNull();
    expect(whyGrey('undo', given({ path: null, hasView: false }))).toBe('noDocument');
    expect(whyGrey('undo', given({ hasView: false }))).toBe('conflict');
  });
});

describe('the keys in a row', () => {
  it('arrows, Home and End, round both ends', () => {
    expect(rove(3, 0, 'ArrowRight')).toBe(1);
    expect(rove(3, 2, 'ArrowRight')).toBe(0);
    expect(rove(3, 0, 'ArrowLeft')).toBe(2);
    expect(rove(3, 1, 'ArrowDown')).toBe(2);
    expect(rove(3, 0, 'ArrowUp')).toBe(2);
    expect(rove(3, 1, 'Home')).toBe(0);
    expect(rove(3, 1, 'End')).toBe(2);
    expect(rove(3, 1, 'x')).toBe(1);
    expect(rove(0, 0, 'ArrowRight')).toBe(0);
  });

  it('and a letter goes to the next that begins with it', () => {
    const labels = ['Superscript', 'Subscript', 'Typewriter', 'Época'];
    expect(typeahead(labels, 0, 's')).toBe(1);
    expect(typeahead(labels, 1, 's')).toBe(0);
    expect(typeahead(labels, 0, 'su')).toBe(0); // what was typed goes on fitting where it is
    expect(typeahead(labels, 0, 'sub')).toBe(1);
    expect(typeahead(labels, 0, 'T')).toBe(2);
    expect(typeahead(labels, 0, 'e')).toBe(3);
    expect(typeahead(labels, 2, 'z')).toBe(2);
  });
});

describe('a picture size', () => {
  const withPicture = (picture: { size: 'small' | null } | null | undefined): Where => ({
    ...given({}),
    facts: { ...NO_FACTS, picture },
  });

  it('is grey with no picture at the cursor, and Replace with it', () => {
    expect(whyGrey('picture:small', withPicture(null))).toBe('noPicture');
    expect(whyGrey('picture:replace', withPicture(null))).toBe('noPicture');
    expect(whyGrey('picture:file', withPicture(null))).toBeNull();
  });

  it('a row or column button is grey outside a table; Table… never is', () => {
    const inTable = (table: { columns: number; row: number } | null | undefined): Where => ({ ...given({}), facts: { ...NO_FACTS, table } });
    for (const id of TABLE_CHANGES) {
      expect(whyGrey(id, inTable(null))).toBe('noTable');
      expect(whyGrey(id, inTable({ columns: 2, row: 0 }))).toBeNull();
      expect(whyGrey(id, inTable(undefined))).toBeNull();
      expect(whyGrey(id, inTable({ columns: 2, row: -1 })), 'on a rule').toBe('noTable');
    }
    expect(whyGrey('table:size', inTable(null))).toBeNull();
    expect(whyGrey('table:size', inTable({ columns: 2, row: -1 }))).toBeNull();
  });

  it('is not grey on a picture, nor while it is not known where the cursor is', () => {
    expect(whyGrey('picture:full', withPicture({ size: 'small' }))).toBeNull();
    expect(whyGrey('picture:full', withPicture(undefined))).toBeNull();
  });
});
