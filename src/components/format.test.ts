// Guards over the toolbar's markup, not renders: what a template can quietly stop obeying (S18.5).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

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

// Every item, by its name (S18.19): what the bar, More and its menus offer is in the palette under the same
// name, with words for its tooltip and for each reason it can be grey.
vi.mock('../lib/controller.svelte', () => ({}));
vi.mock('../lib/ipc', () => ({ ipc: {} }));

describe('every item of the bar, of More and of its menus', async () => {
  const controller = await import('../lib/format-controller.svelte');
  const { allCommands } = await import('../lib/commands');
  const { headingChoices } = await import('../lib/editor/format/heading');
  const { look } = await import('../lib/look.svelte');
  const { words } = await import('../lib/words');
  const { BAR_GROUPS, MORE_ITEMS, FORMULA_KINDS, SIZE_CHOICES, ALIGN_CHOICES, nameOf } = controller;
  type Id = import('../lib/format-controller.svelte').FormatId;

  const items: Id[] = [
    ...BAR_GROUPS.flat().flatMap((slot): Id[] =>
      slot === 'style'
        ? ['heading:none', ...headingChoices('article').map((name): Id => `heading:${name}`), 'headingNumber']
        : slot === 'formula'
          ? FORMULA_KINDS.map((kind): Id => `formula:${kind}`)
          : slot === 'picture'
            ? ['picture:small', 'picture:medium', 'picture:full', 'picture:replace', 'picture:file']
            : slot === 'table'
              ? [...controller.TABLE_CHANGES, 'table:size']
              : [slot],
    ),
    ...MORE_ITEMS.flat(),
    ...SIZE_CHOICES.map((size): Id => `size:${size}`),
    ...ALIGN_CHOICES.map((align): Id => `align:${align}`),
  ];

  it('is a palette command under the same name', () => {
    const commands = allCommands();
    const missing = items.filter((id) => commands.find((command) => command.id === `format:${id}`)?.title !== nameOf(id));
    expect(missing).toEqual([]);
    look.toolbar = true;
    expect(commands.find((command) => command.id === 'toolbar:toggle')?.title).toBe(words.format.hide);
  });

  it('says why, in a sentence, for every reason a picture or table button gives (S19.12)', () => {
    for (const reason of ['inFloat', 'noPicture', 'noTable', 'mergedCells', 'tableByHand', 'lastOne', 'columnsDiffer'] as const) {
      expect(words.format.reasons[reason], reason).toMatch(/^[A-Z].*\.$/);
    }
  });

  it('has a name no other has, and words for its tooltip', () => {
    const names = items.map(nameOf);
    expect(names.filter((name, i) => !name || names.indexOf(name) !== i)).toEqual([]);
    for (const id of items) expect(words.format.tooltip(nameOf(id), controller.FORMAT_KEYS[id])).toContain(nameOf(id));
  });

  it('has words for each reason it can be grey', () => {
    for (const [reason, said] of Object.entries(words.format.reasons)) {
      expect(said.length, reason).toBeGreaterThan(10);
      expect(words.format.greyTooltip('Bold', said)).toContain(said);
    }
  });
});
