import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { words } from '../words';
import { searchKeymap } from '@codemirror/search';
import { SHORTCUTS } from '../shortcuts';
import { formatKeymap } from './format/run';
import { baseKeymap, editorKeymap, editorSearchKeymap } from './setup';

describe('the editor search keymap', () => {
  it('does not bind find-next on Mod-g, which carries Ctrl Shift G, the app’s Source Control chord', () => {
    expect(searchKeymap.some((binding) => binding.key === 'Mod-g')).toBe(true); // the library still has it
    expect(editorSearchKeymap.some((binding) => binding.key === 'Mod-g')).toBe(false);
  });

  it('keeps find, F3 and Shift F3', () => {
    const keys = editorSearchKeymap.map((binding) => binding.key);
    expect(keys).toContain('Mod-f');
    const f3 = editorSearchKeymap.find((binding) => binding.key === 'F3');
    expect(f3?.run).toBeTypeOf('function'); // find next
    expect(f3?.shift).toBeTypeOf('function'); // Shift F3: find previous
  });

  it('binds no key that an app shortcut already owns, so one keypress does one thing', () => {
    const chords = SHORTCUTS.map((shortcut) => shortcut.keys.toLowerCase());
    for (const binding of editorSearchKeymap) {
      const keys = [binding.key, binding.mac, binding.win, binding.linux].filter((key): key is string => !!key);
      for (const key of keys) {
        expect(chords, `${key} is bound by both the editor search and the app`).not.toContain(key.toLowerCase());
        if (binding.shift) expect(chords).not.toContain(`${key}-shift`.toLowerCase());
      }
    }
  });
});

describe('the base keymap', () => {
  it('binds undo and redo itself, because WebKitGTK does not fire the native event y-codemirror relies on', () => {
    const keys = baseKeymap().map((binding) => binding.key);
    expect(keys).toContain('Mod-z');
    expect(keys).toContain('Mod-y');
    expect(keys).toContain('Mod-Shift-z');
  });

  it('puts undo before the default bindings, so nothing else answers Ctrl Z first', () => {
    const keys = baseKeymap().map((binding) => binding.key);
    expect(keys.indexOf('Mod-z')).toBe(0);
  });

  it('does not collide with an app shortcut', () => {
    const chords = SHORTCUTS.map((shortcut) => shortcut.keys.toLowerCase());
    for (const binding of baseKeymap()) {
      if (binding.key) expect(chords).not.toContain(binding.key.toLowerCase());
    }
  });
});

describe('the formatting keys', () => {
  const format = { press: () => {} };

  it('come before the default ones, whose Ctrl I selects what is round the cursor', () => {
    const keys = editorKeymap(format).map((binding) => binding.key);
    expect(keys.filter((key) => key === 'Mod-i')).toHaveLength(2);
    expect(editorKeymap(format).find((binding) => binding.key === 'Mod-i')?.run).not.toBe(
      baseKeymap().find((binding) => binding.key === 'Mod-i')?.run,
    );
    expect(keys.indexOf('Mod-z')).toBe(0);
  });

  it('are the editor’s own: no app shortcut has them', () => {
    const chords = SHORTCUTS.map((shortcut) => shortcut.keys.toLowerCase());
    for (const binding of formatKeymap(format)) expect(chords).not.toContain(binding.key!.toLowerCase());
  });

  it('are not there where nothing is formatted', () => {
    expect(editorKeymap().map((binding) => binding.key)).not.toContain('Mod-b');
  });
});

describe('the search panel (S18.16)', () => {
  const source = readFileSync(new URL('./setup.ts', import.meta.url), 'utf8');
  const searchThemeSource = source.slice(source.indexOf('export const searchTheme'), source.indexOf('});', source.indexOf('export const searchTheme')));

  it('themes every part of CodeMirror’s search panel by token', () => {
    expect(searchThemeSource).not.toBe('');
    for (const part of ['.cm-panels', '.cm-panel.cm-search', '.cm-textfield', '.cm-button', '.cm-searchMatch', '.cm-searchMatch-selected'])
      expect(searchThemeSource).toContain(`'${part}`);
    expect(searchThemeSource).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
    expect(searchThemeSource).toContain('var(--match)');
    expect(searchThemeSource).toContain('var(--match-current)');
    // CodeMirror puts its panels at 300: above the start screen and Text and colours (40), which cover the text.
    expect(searchThemeSource).toMatch(/'\.cm-panels': \{[^}]*zIndex: '1'/);
    // and the editor is given it, with the words
    expect(source).toMatch(/\n\s+searchTheme,\n\s+EditorState\.phrases\.of\(words\.find\),/);
  });

  it('every phrase the panel asks for has words', () => {
    const library = readFileSync(new URL('../../../node_modules/@codemirror/search/dist/index.js', import.meta.url), 'utf8');
    const asked = new Set([...library.matchAll(/phrase\((?:view, )?"([^"]+)"/g)].map((m) => m[1]!));
    expect(asked.size).toBeGreaterThan(10);
    expect([...asked].filter((phrase) => !(phrase in words.find))).toEqual([]);
    expect(words.find.regexp).toBe('Pattern');
    expect(words.find['by word']).toBe('Whole words');
  });
});
