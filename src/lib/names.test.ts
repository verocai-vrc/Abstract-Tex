// What the window calls things (S18.2). The PDF is *updated*, and what keeps it from being made is a
// *problem*: "Build" and "Diagnostics" are a programmer's words, and they were on screen, read aloud to
// screen readers, and in messages that told people to press a button of that name.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHORTCUTS } from './shortcuts';
import { words } from './words';

const root = join(__dirname, '../..');

/** A source without its comments: what is left is code, and what people read. */
function withoutComments(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/ .*$/gm, '');
}

function sourcesIn(folder: string, ending: string): [string, string][] {
  return readdirSync(join(root, folder))
    .filter((name) => name.endsWith(ending) && !name.endsWith('.test.ts'))
    .map((name) => [`${folder}/${name}`, withoutComments(readFileSync(join(root, folder, name), 'utf8'))]);
}

const window: [string, string][] = [
  ...sourcesIn('src', 'App.svelte'),
  ...sourcesIn('src/components', '.svelte'),
  ...sourcesIn('src/lib', '.ts'),
];

/** The lines of `source` that match, so that a failure shows the sentence and not the file. */
const linesSaying = (source: string, said: RegExp) => source.split('\n').filter((line) => said.test(line));

const BUILD = /\b(Build|Building|[Bb]uilt|Diagnostics)\b|\b([Tt]he|last|first|your|not|they|document) builds?\b(?! folder)|<\/kbd> build/;
const BUILD_OR = /\b([Cc]lose|[Tt]oggle) diagnostics\b|\bbuild (log|error|finishes)\b/;

it('reads the window, so the guards below cannot pass by matching nothing', () => {
  const names = window.map(([name]) => name);
  for (const known of ['src/App.svelte', 'src/components/Drawer.svelte', 'src/lib/announce.ts', 'src/lib/controller.svelte.ts'])
    expect(names).toContain(known);
  expect(linesSaying("return 'Build failed';", BUILD)).toHaveLength(1);
  expect(linesSaying('<button>Close diagnostics</button>', BUILD_OR)).toHaveLength(1);
});

describe.each(window)('%s', (_name, source) => {
  it('says neither Build nor Diagnostics', () => {
    expect(linesSaying(source, BUILD)).toEqual([]);
    expect(linesSaying(source, BUILD_OR)).toEqual([]);
  });
});

// Rust writes sentences too. Only those that name the button are ours to change here: that a document
// "builds" is what LaTeX people call it, and the assistant's and the engine's own sentences keep it.
it.each(sourcesIn('src-tauri/src', '.rs'))('%s tells nobody to press Build', (_name, source) => {
  const code = source.split('#[cfg(test)]')[0]!;
  expect(linesSaying(code, /"[^"\n]*\b(Build (again|the)|[Bb]uild again|building again|last build|build log)\b/)).toEqual([]);
});

it('the PDF is updated with F5, and the button, the key and the palette call it the same', () => {
  expect(words.updatePdf).toBe('Update PDF');
  expect(words.problems).toBe('Problems');
  expect(SHORTCUTS.filter((shortcut) => shortcut.action === 'compile')).toEqual([{ action: 'compile', keys: 'F5', label: words.updatePdf }]);
  const app = window.find(([name]) => name === 'src/App.svelte')![1];
  expect(app).toContain('{words.updatePdf}');
  expect(app).toContain('{words.problems}');
});
