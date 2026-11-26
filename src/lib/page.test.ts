import { describe, expect, it } from 'vitest';
import type { Page, Place } from './ipc';
import { pageChange, startingChoices } from './page';

const place: Place = { file: 'main.tex', line: 1, text: '\\documentclass[11pt]{article}' };

/** The essay as Rust reads it. */
const essay: Page = {
  letters: { how: 'default', value: null },
  size: { how: 'set', value: 11, place },
  spacing: { how: 'default', value: 'single' },
  paper: { how: 'default', value: 'letter' },
  margins: { how: 'default', value: null },
  knownClass: true,
};

describe('the Page window’s choices', () => {
  it('start as the document has them, and nothing is to be used until one changes', () => {
    const start = startingChoices(essay);
    expect(start).toEqual({
      letters: null,
      size: 11,
      spacing: 'single',
      paper: 'letter',
      margins: { left: null, right: null, top: null, bottom: null },
    });
    expect(pageChange(essay, start)).toBeNull();
    expect(pageChange(essay, { ...start, size: 12 })).toEqual({ size: 12 });
    expect(pageChange(essay, { ...start, size: 12, letters: 'times' })).toEqual({ size: 12, letters: 'times' });
  });

  it('what is the document’s own has none taken, until one is', () => {
    const own: Page = { ...essay, spacing: { how: 'own', place: { ...place, line: 4 } }, margins: { how: 'own', place } };
    const start = startingChoices(own);
    expect(start.spacing).toBeUndefined();
    expect(pageChange(own, start)).toBeNull();
    expect(pageChange(own, { ...start, spacing: 'double' })).toEqual({ spacing: 'double' });
  });

  it('margins are used only with all four, and only when they differ', () => {
    const start = startingChoices(essay);
    expect(pageChange(essay, { ...start, margins: { left: 3, right: 2, top: null, bottom: null } })).toBeNull();
    const four = { left: 3, right: 2, top: 3, bottom: 2 };
    expect(pageChange(essay, { ...start, margins: four })).toEqual({ margins: four });
    const set: Page = { ...essay, margins: { how: 'set', value: four, place } };
    expect(pageChange(set, startingChoices(set))).toBeNull();
    expect(pageChange(set, { ...startingChoices(set), margins: { ...four, top: -1 } })).toBeNull();
  });

  it('letters as the class has them is a choice too', () => {
    const times: Page = { ...essay, letters: { how: 'set', value: 'times', place } };
    expect(pageChange(times, { ...startingChoices(times), letters: null })).toEqual({ letters: null });
  });
});
