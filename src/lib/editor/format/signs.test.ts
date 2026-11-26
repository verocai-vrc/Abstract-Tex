import { describe, expect, it } from 'vitest';
import { applied, type Declined, type Edit } from './inline';
import { insertFormula } from './insert';
import { mark, read } from './marks';
import { tokens } from './reader';
import { findSigns, insertSign, SIGNS, type Sign } from './signs';

type Press = (text: string, from: number, to: number) => Edit | Declined;

const draw = (marked: string, press: Press): string => {
  const { text, from, to } = read(marked);
  const edit = press(text, from, to);
  if ('declined' in edit) return edit.declined;
  return mark({ text: applied(text, edit.changes), from: Math.min(edit.anchor, edit.head), to: Math.max(edit.anchor, edit.head) });
};

const sign = (command: string): Sign => SIGNS.find((s) => s.command === command)!;
const put =
  (command: string): Press =>
  (text, from, to) =>
    insertSign(text, from, to, sign(command));

describe('a formula', () => {
  it.each<[string, 'line' | 'own' | 'numbered', string, string]>([
    ['line', 'line', 'a ‸ b', 'a $‸$ b'],
    ['line', 'line', 'a «x» b', 'a $«x»$ b'],
    ['own', 'own', 'a‸', 'a\n\\[ ‸ \\]'],
    ['own', 'own', 'a‸ b\nc', 'a b\n\\[ ‸ \\]\nc'],
    ['numbered', 'numbered', 'a‸', 'a\n\\begin{equation} ‸ \\end{equation}'],
  ])('%s: %s', (_name, kind, before, after) => expect(draw(before, (t, f, e) => insertFormula(t, f, e, kind))).toBe(after));

  it('is declined inside a formula, a name, a comment', () => {
    expect(draw('$a‸b$', (t, f, e) => insertFormula(t, f, e, 'line'))).toBe('formula');
    expect(draw('\\begin{fi‸gure}', (t, f, e) => insertFormula(t, f, e, 'line'))).toBe('name');
    expect(draw('% a‸b', (t, f, e) => insertFormula(t, f, e, 'own'))).toBe('comment');
    expect(draw('\\section{a‸b}', (t, f, e) => insertFormula(t, f, e, 'numbered'))).toBe('\\section{ab}\n\\begin{equation} ‸ \\end{equation}');
    expect(draw('\\section{a‸b\nc}', (t, f, e) => insertFormula(t, f, e, 'numbered'))).toBe('notHere');
    expect(draw('«a\n\nb»', (t, f, e) => insertFormula(t, f, e, 'line'))).toBe('selectWords');
    // Where it would go, not where the cursor is: after the line, which here is a formula's own.
    expect(draw('a‸\n\\begin{equation}x\n\\end{equation}', (t, f, e) => insertFormula(t, f, e, 'own'))).toBe('a\n\\[ ‸ \\]\n\\begin{equation}x\n\\end{equation}');
    expect(draw('a\n«\n\\begin{equation}x»\n\\end{equation}', (t, f, e) => insertFormula(t, f, e, 'own'))).toBe('formula');
    expect(draw('\\begin{tabular}{l}\na‸\n\\end{tabular}', (t, f, e) => insertFormula(t, f, e, 'own'))).toBe('notHere');
  });
});

describe('a sign', () => {
  it.each<[string, Press, string, string]>([
    ['α in prose', put('\\alpha'), 'a ‸b', 'a $\\alpha$‸b'],
    ['α in a formula', put('\\alpha'), '$x‸y$', '$x\\alpha ‸y$'],
    ['α over a selection', put('\\alpha'), 'a «x» b', 'a $\\alpha$‸ b'],
    ['§ in prose', put('\\S'), 'a ‸', 'a \\S{}‸'],
    ['§ in a formula', put('\\S'), '$a‸$', '$a\\mbox{\\S{}}‸$'],
    ['± in a formula', put('\\pm'), '$a‸$', '$a\\pm ‸$'],
    ['≪ just after a formula joins it', put('\\ll'), 'a $\\leq$‸ b', 'a $\\leq\\ll$‸ b'],
    ['≪ after a formula and a space does not', put('\\ll'), 'a $\\leq$ ‸b', 'a $\\leq$ $\\ll$‸b'],
    ['≪ after a dollar sign is its own', put('\\ll'), 'costs 5\\$‸', 'costs 5\\$$\\ll$‸'],
    ['≪ after a display formula is its own', put('\\ll'), '$$a$$‸', '$$a$$$\\ll$‸'],
    ['§ just after a formula is still text', put('\\S'), '$a$‸', '$a$\\S{}‸'],
  ])('%s', (_name, press, before, after) => expect(draw(before, press)).toBe(after));

  it('is declined in a comment and a name', () => {
    expect(draw('% a‸', put('\\alpha'))).toBe('comment');
    expect(draw('\\begin{fi‸gure}', put('\\alpha'))).toBe('name');
  });

  it('about 150 signs, each once, each named, searched by name', () => {
    expect(SIGNS.length).toBeGreaterThanOrEqual(140);
    expect(new Set(SIGNS.map((s) => s.command)).size).toBe(SIGNS.length);
    expect(new Set(SIGNS.map((s) => s.name)).size).toBe(SIGNS.length);
    for (const s of SIGNS) {
      // One command, and at most its one argument: `\mathbb{R}`.
      const read = tokens(s.command).map((t) => t.kind);
      expect(read[0], s.command).toBe('command');
      expect(read.length === 1 || read.join(' ') === 'command open text close', `${s.command}: ${read.join(' ')}`).toBe(true);
      expect(s.name.trim(), s.command).not.toBe('');
      if (s.inText) expect(tokens(s.inText).length, s.inText).toBeGreaterThanOrEqual(1);
    }
    expect(findSigns('alp').map((s) => s.command)).toEqual(['\\alpha']);
    expect(findSigns('α').map((s) => s.command)).toEqual(['\\alpha']);
    expect(findSigns('ARROW').length).toBeGreaterThan(5);
    expect(findSigns('').length).toBe(SIGNS.length);
  });
});
