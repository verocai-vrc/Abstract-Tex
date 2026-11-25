// Guards over the toolbar's markup, not renders: what a template can quietly stop obeying (S18.5).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string): string => (existsSync(join(__dirname, name)) ? readFileSync(join(__dirname, name), 'utf8') : '');
const bar = read('FormatBar.svelte');
const menu = read('FormatMenu.svelte');

/** What is left of a template once everything that is not its own text is gone. */
function ownText(source: string): string {
  let rest = source
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  for (let before = ''; before !== rest; ) {
    before = rest;
    rest = rest.replace(/\{[^{}]*\}/g, '');
  }
  return rest.replace(/<[^>]*>/g, '');
}

const styleOf = (source: string): string => (/<style>([\s\S]*)<\/style>/.exec(source)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
const heights = (source: string, rule = ''): number[] =>
  [...styleOf(source).matchAll(/([^{}]*)\{[^}]*min-height:\s*(\d+)px/g)].filter((m) => m[1]!.trim().startsWith(rule)).map((m) => Number(m[2]));

describe.each([['FormatBar.svelte', bar], ['FormatMenu.svelte', menu]])('%s', (_name, source) => {
  it('is there', () => expect(source.length).toBeGreaterThan(500));

  it('has no words of its own', () => {
    expect(ownText(source).replace(/[\s›▾▸✓·]/g, '')).toBe('');
    expect(source).not.toMatch(/(aria-label|placeholder|title|alt)="[^"{]+"/);
  });

  it('never disables a button: grey is aria-disabled, so that its reason can be reached', () => {
    expect(source).not.toMatch(/\sdisabled[=\s}>]/);
    expect(source).toMatch(/aria-disabled=/);
  });

  it('never takes the focus from the text with the mouse', () => {
    expect(source).toMatch(/onmousedown=\{[^}]*preventDefault/);
  });

  it('marks what is grey without making it faint', () => expect(styleOf(source)).not.toMatch(/opacity/));
});

describe('the bar', () => {
  it('is one toolbar, with a name and one Tab stop', () => {
    expect(bar).toMatch(/role="toolbar"/);
    expect(bar).toMatch(/aria-label=\{words\.format\.toolbar\}/);
    expect(bar).toMatch(/tabindex=\{[^}]*0[^}]*-1[^}]*\}/);
  });

  it('has targets of 32 px, and menus of 44 px', () => {
    expect(Math.min(...heights(bar))).toBeGreaterThanOrEqual(32);
    expect(Math.min(...heights(menu))).toBeGreaterThanOrEqual(32);
    expect(heights(menu, '.menu ').length).toBeGreaterThan(0);
    expect(Math.min(...heights(menu, '.menu '))).toBeGreaterThanOrEqual(44);
  });

  it('shows what is pressed by a mark as well as a colour', () => {
    const pressed = /\[aria-pressed='true'\][^{]*\{([^}]*)\}/.exec(styleOf(bar))?.[1] ?? '';
    expect(pressed).toMatch(/box-shadow|border-bottom|text-decoration/);
  });

  it('measures itself, and fixes no widths of its groups', () => {
    expect(bar).toMatch(/ResizeObserver/);
    expect(bar).toMatch(/whatFits\(/);
  });
});

describe('a menu', () => {
  it('has the roles of one, and letters go to its lines', () => {
    expect(menu).toMatch(/role="menu"/);
    expect(menu).toMatch(/menuitem/);
    expect(menu).toMatch(/aria-haspopup="menu"/);
    expect(menu).toMatch(/aria-expanded=/);
    expect(menu).toMatch(/typeahead\(/);
  });
});
