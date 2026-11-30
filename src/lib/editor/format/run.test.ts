import { EditorSelection, EditorState, type Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { defaultKeymap } from '@codemirror/commands';
import { ensureSyntaxTree, StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { SHORTCUTS } from '../../shortcuts';
import { toggleInline, type Declined } from './inline';
import { mark, read } from './marks';
import { formatKeymap, pressIn, pressOn, type Press } from './run';

const bold: Press = (text, from, to, want) => toggleInline(text, from, to, 'bold', want);

/** Each range is on a line of its own. */
function stateOf(lines: string[]): EditorState {
  let at = 0;
  const ranges = lines.map((line) => {
    const { from, to, text } = read(line);
    const range = EditorSelection.range(at + from, at + to);
    at += text.length + 1;
    return range;
  });
  return EditorState.create({
    doc: lines.map((line) => read(line).text).join('\n'),
    selection: EditorSelection.create(ranges),
    extensions: EditorState.allowMultipleSelections.of(true),
  });
}

function drawn(state: EditorState): string[] {
  return state.selection.ranges.map((range) => {
    const line = state.doc.lineAt(range.from);
    return mark({ text: line.text, from: range.from - line.from, to: range.to - line.from });
  });
}

function pressRanges(lines: string[], press = bold): string[] | Declined {
  const state = stateOf(lines);
  const spec = pressOn(state, press);
  return 'declined' in spec ? (spec as Declined) : drawn(state.update(spec).state);
}

/** A view that only dispatches, and an undo manager that only says it was told. */
function viewOf(state: EditorState) {
  const calls: string[] = [];
  const view = {
    state,
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      calls.push('dispatch');
      const transaction: Transaction = view.state.update(spec);
      view.state = transaction.state;
    },
  };
  return { view: view as unknown as EditorView, calls, undo: { stopCapturing: () => void calls.push('stop') } };
}

describe('several ranges', () => {
  it('are all or nothing, one direction, one transaction', () => {
    expect(pressRanges(['o‸ne', 't‸wo'])).toEqual(['\\textbf{o‸ne}', '\\textbf{t‸wo}']);
    expect(pressRanges(['\\textbf{o‸ne}', 't‸wo'])).toEqual(['\\textbf{o‸ne}', '\\textbf{t‸wo}']); // on, as one was not
    expect(pressRanges(['\\textbf{o‸ne}', '\\textbf{t‸wo}'])).toEqual(['o‸ne', 't‸wo']);
    expect(pressRanges(['«one»', 't«w»o', 'x'.repeat(3) + '‸'])).toEqual([
      '\\textbf{«one»}',
      't\\textbf{«w»}o',
      'xxx\\textbf{‸}',
    ]);
    expect(pressRanges(['o‸ne', '\\cite{a‸b}'])).toEqual({ declined: 'name' });
  });

  it('in one word act on it once', () => {
    const state = EditorState.create({
      doc: 'abcd',
      selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]),
      extensions: EditorState.allowMultipleSelections.of(true),
    });
    const spec = pressOn(state, bold);
    expect('declined' in spec ? spec : state.update(spec).state.doc.toString()).toBe('\\textbf{abcd}');
  });

  it('keep which end is the head', () => {
    const state = EditorState.create({ doc: 'one two', selection: { anchor: 7, head: 4 } });
    const spec = pressOn(state, bold);
    if ('declined' in spec) throw new Error('declined');
    const { main } = state.update(spec).state.selection;
    expect([main.anchor, main.head]).toEqual([15, 12]);
  });
});

describe('a press', () => {
  it('tried twice on a parsed state, leaves that state as it was (S19.3)', () => {
    // Trying a press made a state of the longer text, whose parse stopped where the view ends. The
    // language's parse context gave it the very list of skipped ranges the live state holds, so the stop
    // went into that one too, past its end; the next try threw a RangeError.
    const doc = `\\begin{document}\n${'Words in a paragraph.\n'.repeat(300)}\\end{document}\n`;
    const state = EditorState.create({ doc, selection: { anchor: 20 }, extensions: StreamLanguage.define(stex) });
    ensureSyntaxTree(state, state.doc.length, 5000);
    const grow: Press = (text, from) => ({ changes: [{ from, to: from, insert: 'x'.repeat(200) }], anchor: from, head: from });
    pressOn(state, grow);
    expect(() => pressOn(state, grow)).not.toThrow();
  });

  it('finds its place far down a long document', () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `word${i}`);
    const doc = lines.join('\n');
    const at = doc.indexOf('word4000') + 2;
    const state = EditorState.create({ doc, selection: { anchor: at } });
    const spec = pressOn(state, bold);
    if ('declined' in spec) throw new Error('declined');
    expect(state.update(spec).state.doc.toString()).toBe(doc.replace('word4000', '\\textbf{word4000}'));
  });

  it('cuts the undo history on both sides', () => {
    const { view, calls, undo } = viewOf(stateOf(['o‸ne']));
    expect(pressIn(view, undo, bold)).toBeNull();
    expect(calls).toEqual(['stop', 'dispatch', 'stop']);
  });

  it('that is declined dispatches nothing, and says why', () => {
    const { view, calls, undo } = viewOf(stateOf(['\\label{o‸ne}']));
    expect(pressIn(view, undo, bold)).toBe('name');
    expect(calls).toEqual([]);
  });

  it('typed straight after puts the words inside, and after a second press outside', () => {
    const { view, undo } = viewOf(stateOf(['say ‸']));
    const type = (words: string): void => {
      view.dispatch(view.state.replaceSelection(words));
    };
    pressIn(view, undo, bold);
    type('this');
    pressIn(view, undo, bold);
    type(' and that');
    expect(view.state.doc.toString()).toBe('say \\textbf{this} and that');
  });

  it('is not taken in a read-only text', () => {
    const state = EditorState.create({ doc: 'word', selection: { anchor: 2 }, extensions: EditorState.readOnly.of(true) });
    const { view, calls, undo } = viewOf(state);
    pressIn(view, undo, bold);
    expect(calls).toEqual([]);
  });
});

describe('the keys', () => {
  it('are Ctrl B, I and U, and each answers its key', () => {
    const pressed: string[] = [];
    const keys = formatKeymap({ press: (id) => void pressed.push(id) });
    expect(keys.map((b) => b.key)).toEqual(['Mod-b', 'Mod-i', 'Mod-u', 'Enter']);
    for (const binding of keys.slice(0, 3)) expect(binding.run?.({} as EditorView)).toBe(true);
    expect(pressed).toEqual(['bold', 'italic', 'underline']);
  });

  it('collide with no key of the app, and one of them is the editor’s otherwise', () => {
    const chords = SHORTCUTS.map((s) => s.keys.toLowerCase());
    for (const { key } of formatKeymap({ press: () => {} })) expect(chords).not.toContain(key!.toLowerCase());
    expect(defaultKeymap.some((b) => b.key === 'Mod-i')).toBe(true); // selectParentSyntax, which ours comes before
  });
});

describe('Enter', () => {
  const enter = formatKeymap({ press: () => {} }).find((binding) => binding.key === 'Enter')!;
  const list = (inside: string): EditorState => {
    const { text, from, to } = read(`${'x\n'.repeat(1000)}\\begin{itemize}\n${inside}\n\\end{itemize}`);
    return EditorState.create({ doc: text, selection: { anchor: from, head: to } });
  };

  it('in a list starts the next item, at the cursor of a long document', () => {
    const { view } = viewOf(list('  \\item a‸'));
    expect(enter.run!(view)).toBe(true);
    expect(view.state.doc.toString()).toContain('\\begin{itemize}\n  \\item a\n  \\item \n\\end{itemize}');
    expect(view.state.sliceDoc(view.state.selection.main.head - 6, view.state.selection.main.head)).toBe('\\item ');
  });

  it.each([
    ['a selection', list('  \\item «a»')],
    ['a word outside a list', stateOf(['a‸'])],
    ['several cursors', stateOf(['\\begin{itemize}\\item a‸\\end{itemize}', '\\begin{itemize}\\item b‸\\end{itemize}'])],
    [
      'a read-only text',
      EditorState.create({ doc: '\\begin{itemize}\\item a\\end{itemize}', selection: { anchor: 22 }, extensions: EditorState.readOnly.of(true) }),
    ],
  ] as const)('is left to the editor for %s', (_, state) => {
    const { view, calls } = viewOf(state);
    expect(enter.run!(view)).toBe(false);
    expect(calls).toEqual([]);
  });
});
