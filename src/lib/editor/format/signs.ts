// The signs of the Symbols window (S18.12): about 150, in groups, each with its English name, and what
// a press on one writes. In a formula the command; among words the sign's own text command where it has one
// (`\S{}`), or else the command in `$ $`.

import { type Declined, type Edit } from './inline';
import { placeIn, tree, type Reason } from './reader';

export type SignGroup = 'greek' | 'operators' | 'relations' | 'arrows' | 'sets' | 'text';

export interface Sign {
  /** As it is printed. */
  sign: string;
  /** What a formula is given. */
  command: string;
  name: string;
  group: SignGroup;
  /** What words are given, where it is not the formula in `$ $`. */
  inText?: string;
  needs?: 'amssymb';
}

export const SIGN_GROUPS: readonly SignGroup[] = ['greek', 'operators', 'relations', 'arrows', 'sets', 'text'];

/** sign, command, name, and for some what words are given or the package it needs. */
type Row = [string, string, string, { inText?: string; needs?: 'amssymb' }?];

const AMS = { needs: 'amssymb' } as const;

const ROWS: Record<SignGroup, Row[]> = {
  greek: [
    ['α', '\\alpha', 'alpha'],
    ['β', '\\beta', 'beta'],
    ['γ', '\\gamma', 'gamma'],
    ['δ', '\\delta', 'delta'],
    ['ε', '\\epsilon', 'epsilon'],
    ['ϵ', '\\varepsilon', 'epsilon, curly'],
    ['ζ', '\\zeta', 'zeta'],
    ['η', '\\eta', 'eta'],
    ['θ', '\\theta', 'theta'],
    ['ϑ', '\\vartheta', 'theta, curly'],
    ['ι', '\\iota', 'iota'],
    ['κ', '\\kappa', 'kappa'],
    ['λ', '\\lambda', 'lambda'],
    ['μ', '\\mu', 'mu'],
    ['ν', '\\nu', 'nu'],
    ['ξ', '\\xi', 'xi'],
    ['π', '\\pi', 'pi'],
    ['ϖ', '\\varpi', 'pi, curly'],
    ['ρ', '\\rho', 'rho'],
    ['ϱ', '\\varrho', 'rho, curly'],
    ['σ', '\\sigma', 'sigma'],
    ['ς', '\\varsigma', 'sigma, final'],
    ['τ', '\\tau', 'tau'],
    ['υ', '\\upsilon', 'upsilon'],
    ['φ', '\\phi', 'phi'],
    ['ϕ', '\\varphi', 'phi, curly'],
    ['χ', '\\chi', 'chi'],
    ['ψ', '\\psi', 'psi'],
    ['ω', '\\omega', 'omega'],
    ['Γ', '\\Gamma', 'Gamma, capital'],
    ['Δ', '\\Delta', 'Delta, capital'],
    ['Θ', '\\Theta', 'Theta, capital'],
    ['Λ', '\\Lambda', 'Lambda, capital'],
    ['Ξ', '\\Xi', 'Xi, capital'],
    ['Π', '\\Pi', 'Pi, capital'],
    ['Σ', '\\Sigma', 'Sigma, capital'],
    ['Υ', '\\Upsilon', 'Upsilon, capital'],
    ['Φ', '\\Phi', 'Phi, capital'],
    ['Ψ', '\\Psi', 'Psi, capital'],
    ['Ω', '\\Omega', 'Omega, capital'],
  ],
  operators: [
    ['±', '\\pm', 'plus or minus'],
    ['∓', '\\mp', 'minus or plus'],
    ['×', '\\times', 'times'],
    ['÷', '\\div', 'divided by'],
    ['·', '\\cdot', 'dot, centred'],
    ['∘', '\\circ', 'composed with'],
    ['∗', '\\ast', 'asterisk'],
    ['⋆', '\\star', 'star'],
    ['†', '\\dagger', 'dagger, in a formula'],
    ['⊕', '\\oplus', 'plus in a circle'],
    ['⊗', '\\otimes', 'times in a circle'],
    ['√', '\\surd', 'square root sign'],
    ['∑', '\\sum', 'sum'],
    ['∏', '\\prod', 'product'],
    ['∐', '\\coprod', 'coproduct'],
    ['∫', '\\int', 'integral'],
    ['⨁', '\\bigoplus', 'plus in a circle, big'],
    ['∮', '\\oint', 'integral round a contour'],
    ['∂', '\\partial', 'partial derivative'],
    ['∇', '\\nabla', 'nabla'],
    ['∞', '\\infty', 'infinity'],
    ['ℏ', '\\hbar', 'h-bar'],
    ['ℓ', '\\ell', 'l, script'],
    ['℘', '\\wp', 'p, Weierstrass'],
    ['ℜ', '\\Re', 'real part'],
    ['ℑ', '\\Im', 'imaginary part'],
    ['ℵ', '\\aleph', 'aleph'],
    ['′', '\\prime', 'prime'],
    ['…', '\\ldots', 'dots, low'],
    ['⋯', '\\cdots', 'dots, centred'],
    ['⋮', '\\vdots', 'dots, upright'],
    ['⋱', '\\ddots', 'dots, slanting'],
  ],
  relations: [
    ['≤', '\\leq', 'less than or equal to'],
    ['≥', '\\geq', 'greater than or equal to'],
    ['≪', '\\ll', 'much less than'],
    ['≫', '\\gg', 'much greater than'],
    ['≠', '\\neq', 'not equal to'],
    ['≈', '\\approx', 'approximately equal to'],
    ['≃', '\\simeq', 'asymptotically equal to'],
    ['≅', '\\cong', 'congruent to'],
    ['≡', '\\equiv', 'identical to'],
    ['∼', '\\sim', 'similar to'],
    ['∝', '\\propto', 'proportional to'],
    ['≺', '\\prec', 'precedes'],
    ['≻', '\\succ', 'succeeds'],
    ['∥', '\\parallel', 'parallel to'],
    ['⊥', '\\perp', 'perpendicular to'],
    ['∣', '\\mid', 'divides'],
    ['⊢', '\\vdash', 'proves'],
    ['⊨', '\\models', 'models'],
    ['≐', '\\doteq', 'equal by definition'],
    ['⩽', '\\leqslant', 'less than or equal to, slanted', AMS],
    ['⩾', '\\geqslant', 'greater than or equal to, slanted', AMS],
    ['≰', '\\nleq', 'not less than or equal to', AMS],
    ['≱', '\\ngeq', 'not greater than or equal to', AMS],
    ['≲', '\\lesssim', 'less than or similar to', AMS],
    ['≳', '\\gtrsim', 'greater than or similar to', AMS],
  ],
  arrows: [
    ['→', '\\rightarrow', 'arrow right'],
    ['←', '\\leftarrow', 'arrow left'],
    ['↑', '\\uparrow', 'arrow up'],
    ['↓', '\\downarrow', 'arrow down'],
    ['↔', '\\leftrightarrow', 'arrow left and right'],
    ['↕', '\\updownarrow', 'arrow up and down'],
    ['⇒', '\\Rightarrow', 'double arrow right'],
    ['⇐', '\\Leftarrow', 'double arrow left'],
    ['⇔', '\\Leftrightarrow', 'double arrow left and right'],
    ['⇑', '\\Uparrow', 'double arrow up'],
    ['⇓', '\\Downarrow', 'double arrow down'],
    ['⟶', '\\longrightarrow', 'long arrow right'],
    ['⟵', '\\longleftarrow', 'long arrow left'],
    ['⟹', '\\Longrightarrow', 'long double arrow right'],
    ['⟺', '\\iff', 'if and only if'],
    ['↦', '\\mapsto', 'maps to'],
    ['↪', '\\hookrightarrow', 'arrow right with a hook'],
    ['↗', '\\nearrow', 'arrow up and right'],
    ['↘', '\\searrow', 'arrow down and right'],
    ['↙', '\\swarrow', 'arrow down and left'],
    ['↖', '\\nwarrow', 'arrow up and left'],
    ['⇌', '\\rightleftharpoons', 'harpoons right and left'],
    ['⇝', '\\rightsquigarrow', 'arrow right, wavy', AMS],
  ],
  sets: [
    ['∈', '\\in', 'element of'],
    ['∉', '\\notin', 'not an element of'],
    ['∋', '\\ni', 'contains as an element'],
    ['⊂', '\\subset', 'subset of'],
    ['⊃', '\\supset', 'superset of'],
    ['⊆', '\\subseteq', 'subset of or equal to'],
    ['⊇', '\\supseteq', 'superset of or equal to'],
    ['⊊', '\\subsetneq', 'subset of and not equal to', AMS],
    ['∪', '\\cup', 'union'],
    ['∩', '\\cap', 'intersection'],
    ['⋃', '\\bigcup', 'union, big'],
    ['⋂', '\\bigcap', 'intersection, big'],
    ['∖', '\\setminus', 'set minus'],
    ['∅', '\\emptyset', 'empty set'],
    ['∅', '\\varnothing', 'empty set, round', AMS],
    ['∀', '\\forall', 'for all'],
    ['∃', '\\exists', 'there exists'],
    ['∄', '\\nexists', 'there does not exist', AMS],
    ['¬', '\\neg', 'not'],
    ['∧', '\\wedge', 'and'],
    ['∨', '\\vee', 'or'],
    ['∴', '\\therefore', 'therefore', AMS],
    ['∵', '\\because', 'because', AMS],
    ['ℕ', '\\mathbb{N}', 'natural numbers', AMS],
    ['ℤ', '\\mathbb{Z}', 'integers', AMS],
    ['ℚ', '\\mathbb{Q}', 'rational numbers', AMS],
    ['ℝ', '\\mathbb{R}', 'real numbers', AMS],
    ['ℂ', '\\mathbb{C}', 'complex numbers', AMS],
    ['□', '\\square', 'square', AMS],
    ['■', '\\blacksquare', 'square, filled', AMS],
  ],
  text: [
    ['§', '\\S', 'section sign', { inText: '\\S{}' }],
    ['¶', '\\P', 'paragraph sign', { inText: '\\P{}' }],
    ['†', '\\dag', 'dagger', { inText: '\\dag{}' }],
    ['‡', '\\ddag', 'dagger, double', { inText: '\\ddag{}' }],
    ['©', '\\copyright', 'copyright', { inText: '\\copyright{}' }],
    ['®', '\\textregistered', 'registered', { inText: '\\textregistered{}' }],
    ['™', '\\texttrademark', 'trade mark', { inText: '\\texttrademark{}' }],
    ['£', '\\pounds', 'pound sterling', { inText: '\\pounds{}' }],
    ['€', '\\texteuro', 'euro', { inText: '\\texteuro{}' }],
    ['°', '\\textdegree', 'degree, among words', { inText: '\\textdegree{}' }],
    ['‰', '\\textperthousand', 'per thousand', { inText: '\\textperthousand{}' }],
    ['–', '\\textendash', 'dash, short', { inText: '--' }],
    ['—', '\\textemdash', 'dash, long', { inText: '---' }],
    ['…', '\\dots', 'dots, among words', { inText: '\\dots{}' }],
    ['«', '\\guillemotleft', 'quotation mark, angled, left', { inText: '\\guillemotleft{}' }],
    ['»', '\\guillemotright', 'quotation mark, angled, right', { inText: '\\guillemotright{}' }],
    ['•', '\\textbullet', 'bullet', { inText: '\\textbullet{}' }],
    ['✓', '\\checkmark', 'tick', AMS],
    ['~', '\\textasciitilde', 'tilde', { inText: '\\textasciitilde{}' }],
    ['\\', '\\textbackslash', 'backslash', { inText: '\\textbackslash{}' }],
  ],
};

/** A sign that only words know: a formula takes it in `\mbox{}`, which needs no package. */
const TEXT_ONLY = (s: Sign): boolean => s.group === 'text' && s.inText !== undefined;

export const SIGNS: readonly Sign[] = SIGN_GROUPS.flatMap((group) =>
  ROWS[group].map(([sign, command, name, more]) => ({ sign, command, name, group, ...(more ?? {}) })),
);

/** The signs whose name has every word typed in it, in their order. */
export function findSigns(typed: string): Sign[] {
  const wanted = typed.toLowerCase().split(/\s+/).filter((part) => part !== '');
  return SIGNS.filter((s) => wanted.every((part) => s.name.toLowerCase().includes(part) || s.sign === part));
}

const declined = (reason: Reason): Declined => ({ declined: reason });

/** A sign in the place of the selection: in a formula its command, among words its text or `$command$`. */
export function insertSign(text: string, from: number, to: number, sign: Sign): Edit | Declined {
  const nodes = tree(text);
  const { place } = placeIn(nodes, from, to);
  if (place === 'text' && from === to && sign.inText === undefined) {
    // Just after a `$…$` (the sign before, most often) the command goes in at its end, so that signs
    // pressed one after the other make one formula and not `$\leq$$\ll$`.
    const before = placeIn(nodes, from - 1, from - 1);
    if (before.place === 'formula' && before.formula?.[1] === from - 1 && text[from - 1] === '$') {
      return { changes: [{ from: from - 1, to: from - 1, insert: sign.command }], anchor: from + sign.command.length, head: from + sign.command.length };
    }
  }
  let insert: string;
  if (place === 'formula') {
    insert = TEXT_ONLY(sign) ? `\\mbox{${sign.inText}}` : sign.command;
    // A command that ends in a letter would join the letters typed after it.
    if (/[a-zA-Z]$/.test(insert)) insert += ' ';
  } else if (place === 'text') {
    insert = sign.inText ?? `$${sign.command}$`;
  } else {
    return declined(place);
  }
  return { changes: [{ from, to, insert }], anchor: from + insert.length, head: from + insert.length };
}
