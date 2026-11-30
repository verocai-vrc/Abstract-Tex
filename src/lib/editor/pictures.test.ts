import { EditorState } from '@codemirror/state';
import type { DecorationSet } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { pictureLines, pictureRanges, picturesExtension, picturesChanged, picturesInText } from './pictures';
import type { Thumbnail } from './thumbnails';

const never = (): Promise<Thumbnail> => new Promise(() => {});

const state = (doc: string, on = true): EditorState => EditorState.create({ doc, extensions: picturesExtension(on, never) });

const inSight = (s: EditorState, ranges: readonly { from: number; to: number }[]): EditorState =>
  s.update({ effects: pictureRanges.of(ranges) }).state;

const all = (s: EditorState): EditorState => inSight(s, [{ from: 0, to: s.doc.length }]);

const widgets = (s: EditorState): { at: number; written: string }[] => {
  const out: { at: number; written: string }[] = [];
  const set: DecorationSet | undefined = s.field(picturesInText, false)?.decorations;
  if (!set) return out;
  for (const cursor = set.iter(); cursor.value; cursor.next()) {
    const widget = cursor.value.spec.widget as { written: string };
    out.push({ at: cursor.from, written: widget.written });
  }
  return out;
};

describe('pictureLines', () => {
  it('each \\includegraphics line in the range, none in a comment or verbatim', () => {
    const text = [
      'A \\includegraphics{a.png} here',
      '% \\includegraphics{commented}',
      'Words 50\\% then % \\includegraphics{late}',
      '\\begin{verbatim}',
      '\\includegraphics{shown-as-code}',
      '\\end{verbatim}',
      '  \\includegraphics[width=0.5\\linewidth]{figures/b}',
      '\\begin{lstlisting}\n\\includegraphics{code}\n\\end{lstlisting}',
      '\\includegraphics*{c.pdf}',
    ].join('\n');
    const lines = pictureLines(text, 0, text.length);
    expect(lines.map((l) => l.written)).toEqual(['a.png', 'figures/b', 'c.pdf']);
    for (const { at } of lines) expect(text[at] === '\n' || at === text.length).toBe(true);
    expect(lines[0]!.at).toBe(text.indexOf('\n'));
  });

  it('a verbatim begun before the range still hides what is in it', () => {
    const text = '\\begin{verbatim}\nx\n\\includegraphics{a}\n\\end{verbatim}\n\\includegraphics{b}';
    const from = text.indexOf('x');
    expect(pictureLines(text, from, text.length).map((l) => l.written)).toEqual(['b']);
  });

  it('only whole lines the range touches', () => {
    const text = '\\includegraphics{a}\nplain\n\\includegraphics{b}';
    expect(pictureLines(text, text.indexOf('plain'), text.indexOf('plain') + 2).map((l) => l.written)).toEqual([]);
    expect(pictureLines(text, 3, 4).map((l) => l.written)).toEqual(['a']);
  });
});

describe('picturesInText', () => {
  it('two on one line give one widget each, in order', () => {
    const s = all(state('\\includegraphics{a}\\hfill\\includegraphics{b}\nnext'));
    expect(widgets(s)).toEqual([
      { at: s.doc.line(1).to, written: 'a' },
      { at: s.doc.line(1).to, written: 'b' },
    ]);
  });

  it('only the ranges in sight get widgets', () => {
    const lines: string[] = [];
    for (let n = 0; n < 5000; n++) lines.push(n % 10 === 0 ? `\\includegraphics{p${n}}` : `Line ${n} of words.`);
    const s0 = state(lines.join('\n'));
    expect(widgets(s0)).toEqual([]);
    const s = inSight(s0, [
      { from: s0.doc.line(1).from, to: s0.doc.line(60).to },
      { from: s0.doc.line(2001).from, to: s0.doc.line(2060).to },
    ]);
    expect(widgets(s).map((w) => w.written)).toEqual([
      ...[0, 10, 20, 30, 40, 50].map((n) => `p${n}`),
      ...[2000, 2010, 2020, 2030, 2040, 2050].map((n) => `p${n}`),
    ]);
  });

  it('typing elsewhere does not rebuild the widgets', () => {
    const s = all(state('Words here.\n\n\\includegraphics{a}\n\nMore words.'));
    const typed = s.update({ changes: { from: 5, insert: 'x' } }).state;
    expect(typed.field(picturesInText).rebuilds).toBe(s.field(picturesInText).rebuilds);
    expect(widgets(typed)).toEqual([{ at: typed.doc.line(3).to, written: 'a' }]);
  });

  it('typing a picture in, or commenting one out, is seen', () => {
    const s = all(state('Words.\n\\includegraphics{a}\n'));
    const added = s.update({ changes: { from: s.doc.length, insert: '\\includegraphics{b}' } }).state;
    expect(widgets(added).map((w) => w.written)).toEqual(['a', 'b']);
    const commented = added.update({ changes: { from: added.doc.line(2).from, insert: '% ' } }).state;
    expect(widgets(commented).map((w) => w.written)).toEqual(['b']);
  });

  it('a new generation makes new widgets; the same one keeps them', () => {
    const s = all(state('\\includegraphics{a}'));
    const [before] = widgetsOf(s);
    const again = s.update({ effects: picturesChanged.of(null) }).state;
    const [after] = widgetsOf(again);
    expect(after!.eq(before!)).toBe(false);
    const same = all(again);
    expect(widgetsOf(same)[0]!.eq(after!)).toBe(true);
  });

  it('off, there are none', () => {
    const s = all(state('\\includegraphics{a}', false));
    expect(widgets(s)).toEqual([]);
  });
});

function widgetsOf(s: EditorState): { eq(other: unknown): boolean }[] {
  const out: { eq(other: unknown): boolean }[] = [];
  for (const cursor = s.field(picturesInText).decorations.iter(); cursor.value; cursor.next()) {
    out.push(cursor.value.spec.widget as { eq(other: unknown): boolean });
  }
  return out;
}

describe('ranges that overlap', () => {
  it('give each picture once', () => {
    const s = inSight(state('\\includegraphics{a}\nx\n\\includegraphics{b}'), [
      { from: 0, to: 25 },
      { from: 5, to: 40 },
    ]);
    expect(widgets(s).map((w) => w.written)).toEqual(['a', 'b']);
  });
});

describe('what is in sight', () => {
  it('moves with the text typed above it', () => {
    const lines = Array.from({ length: 80 }, (_, n) => (n === 50 ? '\\includegraphics{a}' : `Line ${n}.`));
    const s = state(lines.join('\n'));
    const seen = inSight(s, [{ from: s.doc.line(41).from, to: s.doc.line(60).to }]);
    const typed = seen.update({ changes: { from: 0, insert: 'More.\n'.repeat(30) } }).state;
    expect(widgets(typed)).toEqual([{ at: typed.doc.line(81).to, written: 'a' }]);
  });

  it('a percent sign written as \\% starts no comment', () => {
    const text = 'Cost 5\\% \\includegraphics{d}';
    expect(pictureLines(text, 0, text.length).map((l) => l.written)).toEqual(['d']);
  });

  it('a verbatim never closed hides the rest; one closed by another name is still open', () => {
    const open = '\\begin{verbatim}\n\\includegraphics{a}';
    expect(pictureLines(open, 0, open.length)).toEqual([]);
    const other = '\\begin{verbatim}\n\\end{lstlisting}\n\\includegraphics{a}\n\\end{verbatim}\n\\includegraphics{b}';
    expect(pictureLines(other, 0, other.length).map((l) => l.written)).toEqual(['b']);
  });

  it('a picture line taken out takes its picture with it', () => {
    const s = all(state('Words.\n\\includegraphics{a}\nMore.'));
    const line = s.doc.line(2);
    const gone = s.update({ changes: { from: line.from - 1, to: line.to } }).state;
    expect(widgets(gone)).toEqual([]);
  });

  it('a verbatim begun in a comment hides nothing', () => {
    const text = '% \\begin{verbatim}\n\\includegraphics{a}';
    expect(pictureLines(text, 0, text.length).map((l) => l.written)).toEqual(['a']);
  });
});
