// A press declines, or keeps the braces, the environments and the words, and a second one takes it
// back: forty places of every template and fixture, every kind of formatting (§11 of the design).

import { describe, expect, it } from 'vitest';
import { corpus } from './corpus';
import { toggleInline, type Edit } from './inline';
import { INLINE, tokens, type Inline } from './reader';

const PLACES = 40;
const KINDS = Object.keys(INLINE) as Inline[];

/** The same places on every run, so that a failure can be looked at. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}

export function balance(text: string): string {
  let depth = 0;
  let lowest = 0;
  let environments = 0;
  for (const { kind } of tokens(text)) {
    if (kind === 'open') depth++;
    if (kind === 'close') lowest = Math.min(lowest, --depth);
    if (kind === 'begin') environments++;
    if (kind === 'end') environments--;
  }
  return `${depth} ${lowest} ${environments}`;
}

/** Without any command of this kind, and without the `{}` a command word may have been given. */
function withoutMarkup(text: string, kind: Inline): string {
  const { reads, inFormula, write } = INLINE[kind];
  const names = [...new Set([write, ...reads, ...(inFormula ? [inFormula] : [])])];
  const opening = new RegExp(`\\\\(?:${names.join('|')})\\{`, 'g');
  let out = text;
  for (;;) {
    const found = opening.exec(out);
    if (!found) return out.replaceAll('{}', '');
    const line = out.lastIndexOf('\n', found.index) + 1;
    if (/(^|[^\\])%/.test(out.slice(line, found.index))) continue;
    let depth = 1;
    let i = found.index + found[0].length;
    for (; i < out.length && depth > 0; i++) {
      if (out[i] === '\\') i++;
      else if (out[i] === '%') i = Math.max(i, out.indexOf('\n', i));
      else if (out[i] === '{') depth++;
      else if (out[i] === '}') depth--;
    }
    out = out.slice(0, found.index) + out.slice(found.index + found[0].length, i - 1) + out.slice(i);
    opening.lastIndex = found.index;
  }
}

export function apply(text: string, edit: Edit): string {
  let out = '';
  let last = 0;
  for (const { from, to, insert } of edit.changes) {
    out += text.slice(last, from) + insert;
    last = to;
  }
  return out + text.slice(last);
}

const bodies = corpus().flatMap(({ name, text }) => {
  const begin = text.indexOf('\\begin{document}');
  const start = begin < 0 ? 0 : begin + '\\begin{document}'.length;
  return text.length - start > 6 ? [{ name, text, start }] : [];
});

describe('a press', () => {
  it.each(bodies.map((body) => [body.name, body] as const))('%s', (name, { text, start }) => {
    const next = random(name.length * 7919 + text.length);
    const before = balance(text);
    for (let n = 0; n < PLACES; n++) {
      const length = next(5) === 0 ? 0 : 1 + next([12, 60, 400][next(3)]!);
      const from = start + next(Math.max(1, text.length - start - length));
      const to = Math.min(text.length, from + length);
      for (const kind of KINDS) {
        const where = `${kind} ${JSON.stringify(`${text.slice(Math.max(0, from - 20), from)}«${text.slice(from, to)}»${text.slice(to, to + 20)}`)}`;
        const edit = toggleInline(text, from, to, kind);
        if ('declined' in edit) continue;
        const after = apply(text, edit);
        expect(balance(after), where).toBe(before);
        expect(withoutMarkup(after, kind), where).toBe(withoutMarkup(text, kind));

        const [start2, end2] = [Math.min(edit.anchor, edit.head), Math.max(edit.anchor, edit.head)];
        const again = toggleInline(after, start2, end2, kind);
        if (edit.off && from === to) continue; // out of a group: pressed again it opens an empty pair
        if (!edit.off) {
          if ('declined' in again) throw new Error(`the second press was declined (${again.declined}): ${where}`);
          expect(again.off, where).toBe(true);
          const back = apply(after, again);
          expect(balance(back), where).toBe(before);
          expect(withoutMarkup(back, kind), where).toBe(withoutMarkup(text, kind));
          const none = !INLINE[kind].reads.some((command) => text.slice(Math.max(0, from - 400), to + 400).includes(`\\${command}{`));
          if (none) expect(back.replaceAll('{}', ''), where).toBe(text.replaceAll('{}', ''));
        }
      }
    }
  });
});
