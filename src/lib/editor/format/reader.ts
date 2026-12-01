// What is under the cursor, for the toolbar (S18.3).
//
// A small reader of our own, and on purpose: it answers the few questions the buttons ask (is this
// bold, is this a formula, which words may one command hold) from a bounded window of the text, and
// where it does not understand it says so instead of guessing. It is not a LaTeX parser. A home-made
// macro that means bold is not recognised, and is then left alone.
//
// Text becomes tokens (without gaps), tokens become a tree, and everything else walks the tree. The
// window may cut an environment or a group in two; what is left over of it is kept as such and is
// never an error, because the author's document is not wrong for being longer than our window.

import type { PictureSize } from './picture';
import type { Text } from '@codemirror/state';

// ---------------------------------------------------------------------------
// The window
// ---------------------------------------------------------------------------

export const WINDOW_LINES = 400;
export const WINDOW_CHARS = 40_000;

/** The text around a range, and where it starts: bounded in lines and in characters either side. */
export function windowAround(doc: Text, from: number, to: number = from): { text: string; base: number } {
  const first = doc.lineAt(from).number;
  const last = doc.lineAt(to).number;
  let start = doc.line(Math.max(1, first - WINDOW_LINES)).from;
  if (from - start > WINDOW_CHARS) {
    // Stopped by its characters: at the next line's start if there is one, since half a line can be
    // half a comment. One line of a megabyte has none.
    start = from - WINDOW_CHARS;
    const line = doc.lineAt(start);
    if (line.from < start && line.number < first) start = doc.line(line.number + 1).from;
  }
  const end = Math.min(doc.line(Math.min(doc.lines, last + WINDOW_LINES)).to, to + WINDOW_CHARS);
  return { text: doc.sliceString(start, end), base: start };
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export type TokenKind =
  | 'text'
  | 'space' // spaces and tabs, or one line break
  | 'blank' // a blank line, or several: a paragraph ends here
  | 'comment' // up to its line's end, without it
  | 'open' // {
  | 'close' // }
  | 'amp' // &
  | 'math' // $…$, \(…\)
  | 'display' // $$…$$, \[…\], equation and its kin
  | 'verb' // \verb|…|, \lstinline…
  | 'verbatim' // an environment whose text is not read
  | 'char' // a command of one sign: \%, \,
  | 'break' // \\, with its star and its length
  | 'fence' // \left(, \big|: never parted from what follows
  | 'atom' // \url{…}
  | 'begin'
  | 'end'
  | 'item'
  | 'command'
  | 'broken'; // half of something: a $ with no partner, \begin with no name

export interface Token {
  kind: TokenKind;
  from: number;
  to: number;
  /** Of a command, or of an environment (without its star). */
  name?: string;
  star?: boolean;
  /** Of a formula or a verbatim text: what its delimiters enclose. */
  inner?: readonly [number, number];
}

const setOf = (names: string): ReadonlySet<string> => new Set(names.split(/\s+/).filter(Boolean));

export const VERBATIM = setOf('verbatim Verbatim lstlisting minted comment alltt filecontents');
export const DISPLAY = setOf('equation align gather multline displaymath math eqnarray flalign alignat');

/** Environments whose `\begin` takes `{…}` that are names and lengths, not words. */
const WITH_ARGUMENTS = setOf(`tabular tabularx longtable xltabular array minipage frame block alertblock exampleblock column columns
  letter multicols thebibliography wrapfigure subfigure alignedat`);

const FENCE = /^(?:left|right|middle|[bB]igg?[lrm]?)$/;

/** Past the partner of the sign at `at`, or -1. A blank line ends the search for a `]`. */
function pastPartner(text: string, at: number, open: string, close: string, comments = true): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '%' && comments) {
      const end = text.indexOf('\n', i);
      if (end < 0) return -1;
      i = end - 1;
    } else if (c === open) depth++;
    else if (c === close) {
      if (--depth === 0) return i + 1;
    } else if (c === '\n' && open === '[' && blankAt(text, i)) return -1;
  }
  return -1;
}

/** Whether the line break at `at` is followed by a line with nothing on it. */
function blankAt(text: string, at: number): boolean {
  let i = at + 1;
  while (text[i] === ' ' || text[i] === '\t') i++;
  return text[i] === '\n';
}

function hasBlankLine(text: string, from: number, to: number): boolean {
  for (let i = text.indexOf('\n', from); i >= 0 && i < to; i = text.indexOf('\n', i + 1)) {
    if (blankAt(text, i)) return true;
  }
  return false;
}

/** The next `mark` that no backslash escapes, or -1. */
function unescaped(text: string, mark: string, at: number): number {
  for (let i = text.indexOf(mark, at); i >= 0; i = text.indexOf(mark, i + 1)) {
    let slashes = 0;
    while (text[i - 1 - slashes] === '\\') slashes++;
    if (slashes % 2 === 0) return i;
  }
  return -1;
}

export function tokens(text: string): Token[] {
  const out: Token[] = [];
  const end = text.length;
  let i = 0;
  const push = (kind: TokenKind, to: number, extra: Partial<Token> = {}): void => {
    out.push({ kind, from: i, to, ...extra });
    i = to;
  };

  while (i < end) {
    const c = text[i];
    if (c === '%') {
      const lineEnd = text.indexOf('\n', i);
      push('comment', lineEnd < 0 ? end : lineEnd);
    } else if (c === '\n') {
      let to = i + 1;
      for (let at = to; at < end; at++) {
        if (text[at] === '\n') to = at + 1;
        else if (text[at] !== ' ' && text[at] !== '\t') break;
      }
      push(to > i + 1 ? 'blank' : 'space', to);
    } else if (c === ' ' || c === '\t') {
      let to = i;
      while (text[to] === ' ' || text[to] === '\t') to++;
      push('space', to);
    } else if (c === '{') push('open', i + 1);
    else if (c === '}') push('close', i + 1);
    else if (c === '&') push('amp', i + 1);
    else if (c === '$') {
      const mark = text[i + 1] === '$' ? '$$' : '$';
      const partner = unescaped(text, mark, i + mark.length);
      if (partner < 0 || hasBlankLine(text, i, partner)) push('broken', i + mark.length);
      else push(mark === '$' ? 'math' : 'display', partner + mark.length, { inner: [i + mark.length, partner] });
    } else if (c === '\\') control();
    else {
      let to = i;
      while (to < end && !'%\n \t{}&$\\'.includes(text[to]!)) to++;
      push('text', to);
    }
  }
  return out;

  function control(): void {
    const word = /^\\([A-Za-z@]+)(\*?)/.exec(text.slice(i, i + 80));
    if (!word) {
      const two = text.slice(i, i + 2);
      if (two === '\\\\') {
        let to = i + 2;
        if (text[to] === '*') to++;
        if (text[to] === '[') to = Math.max(to, pastPartner(text, to, '[', ']'));
        push('break', to);
      } else if (two === '\\(' || two === '\\[') {
        const close = text.indexOf(two === '\\(' ? '\\)' : '\\]', i + 2);
        if (close < 0) push('broken', i + 2);
        else push(two === '\\(' ? 'math' : 'display', close + 2, { inner: [i + 2, close] });
      } else push('char', Math.min(end, i + 2));
      return;
    }
    const name = word[1]!;
    const star = word[2] === '*';
    const after = i + word[0].length;

    if (name === 'verb' || name === 'lstinline' || name === 'mintinline') {
      let at = after;
      if (name !== 'verb' && text[at] === '[') at = Math.max(at, pastPartner(text, at, '[', ']'));
      if (name === 'mintinline' && text[at] === '{') at = Math.max(at, pastPartner(text, at, '{', '}'));
      const delimiter = text[at];
      const close = delimiter === undefined || /[A-Za-z\s]/.test(delimiter) ? -1
        : delimiter !== '{' ? text.indexOf(delimiter, at + 1)
        : name === 'verb' ? -1 : pastPartner(text, at, '{', '}', false) - 1;
      const lineEnd = text.indexOf('\n', at);
      if (close > at && (lineEnd < 0 || close < lineEnd)) push('verb', close + 1, { inner: [at + 1, close] });
      else push('broken', after);
    } else if ((name === 'url' || name === 'path') && text[after] === '{' && pastPartner(text, after, '{', '}', false) > 0) {
      push('atom', pastPartner(text, after, '{', '}', false), { name });
    } else if (name === 'href' && text[after] === '{' && pastPartner(text, after, '{', '}', false) > 0) {
      // An address may hold a %, which starts no comment there.
      const to = pastPartner(text, after, '{', '}', false);
      push('command', after, { name, star });
      push('open', after + 1);
      if (to - 1 > i) push('text', to - 1);
      push('close', to);
    } else if (name === 'begin' || name === 'end') {
      const named = /^\{([^{}\\%\s*]+)(\*?)\}/.exec(text.slice(after, after + 80));
      if (!named) return push('broken', after);
      const environment = named[1]!;
      let to = after + named[0].length;
      const which = { name: environment, star: named[2] === '*' };
      if (name === 'end') return push('end', to, which);
      const opaque = VERBATIM.has(environment) ? 'verbatim' : DISPLAY.has(environment) ? 'display' : null;
      if (opaque) {
        const closing = `\\end${named[0]}`;
        const at = text.indexOf(closing, to);
        if (at < 0) return push('broken', to);
        const start = environment === 'alignat' && text[to] === '{' ? Math.max(to, pastPartner(text, to, '{', '}')) : to;
        return push(opaque, at + closing.length, { ...which, inner: [start, at] });
      }
      for (;;) {
        const next = text[to];
        const past = next === '[' ? pastPartner(text, to, '[', ']')
          : next === '<' ? text.indexOf('>', to) + 1
          : next === '{' && WITH_ARGUMENTS.has(environment) ? pastPartner(text, to, '{', '}')
          : -1;
        if (past <= to) break;
        to = past;
      }
      push('begin', to, which);
    } else if (name === 'item') {
      let to = after;
      if (text[to] === '<' && text.indexOf('>', to) > 0) to = text.indexOf('>', to) + 1;
      let bracket = to;
      while (text[bracket] === ' ' || text[bracket] === '\t') bracket++;
      if (text[bracket] === '[') to = Math.max(to, pastPartner(text, bracket, '[', ']'));
      push('item', to);
    } else if (FENCE.test(name)) {
      const sign = /^[ \t]*(?:\\[A-Za-z]+|\\[^A-Za-z]|[^\s\\{}%&$])/.exec(text.slice(after, after + 40));
      push('fence', sign ? after + sign[0].length : after, { name });
    } else push('command', after, { name, star });
  }
}

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

export type NodeType =
  | Exclude<TokenKind, 'open' | 'close' | 'begin' | 'end'>
  | 'group' // {…}
  | 'script' // _{…} and ^{…}; in a formula also _x
  | 'env' // \begin … \end
  | 'stray' // a } with no {
  | 'edge'; // an \end with no \begin

/** What a group, an environment or one argument encloses. */
export interface Part {
  from: number;
  to: number;
  nodes: Node[];
}

export interface Node {
  type: NodeType;
  from: number;
  to: number;
  name?: string;
  star?: boolean;
  /** Of a command: past its word, and past what stands between the word and its first `{…}`. */
  wordTo: number;
  headTo: number;
  parts: Part[];
  inner?: readonly [number, number];
  /** Its closing brace, or its `\end`, is not in the window. */
  open: boolean;
  /** Of a command: nothing else on its line. */
  alone: boolean;
}

export type Inline =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'smallCaps'
  | 'typewriter'
  | 'superscript'
  | 'subscript';

interface InlineCommand {
  write: string;
  reads: readonly string[];
  inFormula?: string;
  /** Cannot hold a footnote: the build stops. */
  noNote?: true;
}

export const INLINE: Record<Inline, InlineCommand> = {
  bold: { write: 'textbf', reads: ['textbf'], inFormula: 'mathbf' },
  italic: { write: 'emph', reads: ['emph', 'textit', 'textsl'] },
  underline: { write: 'uline', reads: ['uline', 'underline'], inFormula: 'underline', noNote: true },
  strike: { write: 'sout', reads: ['sout'], noNote: true },
  smallCaps: { write: 'textsc', reads: ['textsc'] },
  typewriter: { write: 'texttt', reads: ['texttt'] },
  superscript: { write: 'textsuperscript', reads: ['textsuperscript'] },
  subscript: { write: 'textsubscript', reads: ['textsubscript'] },
};

export const HEADINGS = setOf('part chapter section subsection subsubsection paragraph subparagraph');

/** Commands of one argument, so that in `\textbf{}{a}` the second group is not theirs. */
const ONE = setOf(`textbf textit textsl emph uline underline sout textsc texttt textsuperscript textsubscript textrm textsf
  textmd textup textnormal footnote mbox text caption label ref cite mathbf alert enquote
  ${[...HEADINGS].join(' ')}`);

/** Which arguments of a command are words of the document, when it may also be held whole. */
const PROSE_ARGUMENTS: Readonly<Record<string, readonly number[]>> = {
  ...Object.fromEntries(
    'textbf textit textsl emph uline underline sout textsc texttt textsuperscript textsubscript textrm textsf textmd textup textnormal footnote thanks mbox text enquote alert structure'
      .split(' ')
      .map((name) => [name, [0]]),
  ),
  href: [1],
  textcolor: [1],
};

/** Entered, never held: a formatting command round a heading is not a heading. `null` is every argument. */
const OWN: ReadonlyMap<string, readonly number[] | null> = new Map([
  ...[...HEADINGS, 'caption', 'title', 'subtitle', 'author', 'date', 'frametitle', 'framesubtitle', 'opening', 'closing'].map(
    (name) => [name, null] as const,
  ),
  ['multicolumn', [2]] as const,
]);

/** Commands that end a run of words. */
const VERTICAL = setOf(`par newpage clearpage cleardoublepage pagebreak bigskip medskip smallskip noindent centering
  raggedright raggedleft maketitle makecvtitle tableofcontents listoffigures listoftables bibliography bibliographystyle
  printbibliography addbibresource include input appendix hline toprule midrule bottomrule cmidrule cline vspace vfill hfill
  includegraphics usepackage documentclass newcommand renewcommand def setlength setcounter pagestyle thispagestyle
  frontmatter mainmatter backmatter pause signature address
  addlinespace specialrule rowcolor cellcolor endhead endfirsthead endfoot endlastfoot column columnbreak printindex
  tag notag nonumber intertext shortintertext`);

const LITERAL = new RegExp(
  `^(?:label|index|(?!href$)[A-Za-z@]*ref|[A-Za-z]*cite[A-Za-z]*|bibitem|bibliography|bibliographystyle|addbibresource|input|include|includeonly|includegraphics|graphicspath|usepackage|RequirePackage|documentclass|url|path|newcommand|renewcommand|providecommand|newenvironment|newtheorem|def|let|setlength|addtolength|setcounter|addtocounter|hspace|vspace|rule|color|definecolor|pagestyle|thispagestyle|pagenumbering|hypersetup|geometry|usetheme|usecolortheme|moderncvstyle|moderncvcolor|setmainfont|setsansfont|gls|SI|si|num|lstinputlisting|inputminted|verbatiminput|hypertarget|hyperlink|email|phone|homepage|social)$`,
);

/** Commands whose argument is a name, a file or a length: not words of the document. */
export function isLiteral(name: string): boolean {
  return LITERAL.test(name);
}

/** Commands that put nothing on the page where they stand. */
const INVISIBLE = setOf('label index');

/** Environments whose text is a program or a list of its own, entered only from inside. */
const NOT_PROSE = setOf('tikzpicture axis picture forest circuitikz thebibliography filecontents');

/** Deeper than anyone writes: past it a group is taken whole, so that no reader recurses without end. */
const DEPTH = 100;

/** `formula` reads the inside of a formula, where `_x` and `^x` are one thing with what they follow. */
export function tree(text: string, formula = false): Node[] {
  const list = tokens(text);
  let k = 0;

  const node = (type: NodeType, from: number, to: number, extra: Partial<Node> = {}): Node => ({
    type,
    from,
    to,
    wordTo: to,
    headTo: to,
    parts: [],
    open: false,
    alone: false,
    ...extra,
  });

  const alone = (from: number, to: number): boolean => {
    let i = from - 1;
    while (text[i] === ' ' || text[i] === '\t') i--;
    if (i >= 0 && text[i] !== '\n') return false;
    i = to;
    while (text[i] === ' ' || text[i] === '\t') i++;
    return i >= text.length || text[i] === '\n' || text[i] === '%';
  };

  /** What the `{` at `list[k]` encloses, and past its `}`. */
  const group = (depth: number): { part: Part; to: number; open: boolean } => {
    const opening = list[k]!;
    k++;
    if (depth >= DEPTH) {
      for (let level = 1; k < list.length && level > 0; k++) {
        if (list[k]!.kind === 'open') level++;
        else if (list[k]!.kind === 'close') level--;
      }
      const to = list[k - 1]!.to;
      return { part: { from: opening.to, to, nodes: [] }, to, open: true };
    }
    const nodes = parse(depth + 1);
    const closing = list[k];
    if (closing) k++;
    const to = closing ? closing.from : text.length;
    return { part: { from: opening.to, to, nodes }, to: closing ? closing.to : text.length, open: !closing };
  };

  const command = (depth: number): Node => {
    const word = list[k++]!;
    const name = word.name!;
    const made = node('command', word.from, word.to, { name, star: word.star ?? false });
    for (;;) {
      const next = list[k];
      if (!next || (ONE.has(name) && made.parts.length === 1)) break;
      if (next.kind === 'text' && next.from === made.to && (text[next.from] === '[' || text[next.from] === '<')) {
        const past = text[next.from] === '['
          ? pastPartner(text, next.from, '[', ']')
          : next.from + (/^<[^<>\n{}]*>(?=\{)/.exec(text.slice(next.from, next.from + 60))?.[0].length ?? 0);
        // A bracket that closes outside the group it opened in is not an argument.
        if (past <= next.from || closesOutside(next.from, past)) break;
        while (k < list.length && list[k]!.from < past) {
          if (list[k]!.to > past) {
            list[k] = { ...list[k]!, from: past };
            break;
          }
          k++;
        }
        made.to = past;
        if (made.parts.length === 0) made.headTo = past;
        continue;
      }
      const spaced = next.kind === 'space' && next.from === made.to && made.parts.length === 0
        && list[k + 1]?.kind === 'open' && (ONE.has(name) || isLiteral(name));
      const opening = spaced ? list[k + 1]! : next;
      if (opening.kind !== 'open' || opening.from !== (spaced ? next.to : made.to)) break;
      if (spaced) k++;
      const { part, to, open } = group(depth);
      made.parts.push(part);
      made.to = to;
      if (open) {
        made.open = true;
        break;
      }
    }
    made.alone = alone(made.from, made.to);
    return made;
  };

  const closesOutside = (from: number, to: number): boolean => {
    let depth = 0;
    for (let i = from; i < to; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth < 0) return true;
    }
    return depth !== 0;
  };

  /** A text token, parted at the `_` and `^` that own what follows. */
  const words = (depth: number, out: Node[]): void => {
    const token = list[k]!;
    const at = scriptIn(token);
    if (at < 0) {
      out.push(node('text', token.from, token.to));
      k++;
      return;
    }
    if (at > token.from) out.push(node('text', token.from, at));
    if (at + 1 < token.to) {
      // `_x`: one character, in a formula only. A surrogate pair is one.
      const to = at + 1 + String.fromCodePoint(text.codePointAt(at + 1)!).length;
      out.push(node('script', at, to));
      if (to < token.to) list[k] = { ...token, from: to };
      else k++;
      return;
    }
    k++;
    const next = list[k];
    if (next?.kind === 'open' && next.from === token.to) {
      const { part, to, open } = group(depth);
      out.push(node('script', at, to, { parts: open ? [] : [part], open }));
    } else if (next?.kind === 'command' && next.from === token.to) {
      out.push(node('script', at, command(depth).to));
    } else if (next?.kind === 'char' && next.from === token.to) {
      k++;
      out.push(node('script', at, next.to));
    } else out.push(node('script', at, token.to));
  };

  const scriptIn = (token: Token): number => {
    if (formula) {
      for (let i = token.from; i < token.to; i++) if (text[i] === '_' || text[i] === '^') return i;
      return -1;
    }
    const last = token.to - 1;
    const next = list[k + 1];
    return (text[last] === '_' || text[last] === '^') && next?.kind === 'open' && next.from === token.to ? last : -1;
  };

  /** Nodes up to the `}` that closes this level, or to the end. */
  const parse = (depth: number): Node[] => {
    const out: Node[] = [];
    while (k < list.length) {
      const token = list[k]!;
      if (token.kind === 'close') {
        if (depth > 0) break;
        out.push(node('stray', token.from, token.to));
        k++;
      } else if (token.kind === 'open') {
        const { part, to, open } = group(depth);
        out.push(node('group', token.from, to, { parts: [part], open }));
      } else if (token.kind === 'command') out.push(command(depth));
      else if (token.kind === 'text') words(depth, out);
      else {
        k++;
        const { kind, from, to, name, star, inner } = token;
        out.push({ ...node(kind === 'begin' || kind === 'end' ? 'edge' : kind, from, to), name, star, inner, begins: kind === 'begin' } as Node & Begins);
      }
    }
    return nest(out);
  };

  return parse(0);
}

interface Begins {
  begins?: boolean;
}

/** Puts what stands between a `\begin` and its `\end` inside one node. */
function nest(nodes: (Node & Begins)[]): Node[] {
  const root: Node[] = [];
  const stack: { env: Node; nodes: Node[] }[] = [];
  const here = (): Node[] => (stack.length ? stack[stack.length - 1]!.nodes : root);
  const close = (at: number, to: number, open: boolean): void => {
    const { env } = stack.pop()!;
    env.parts[0]!.to = at;
    env.to = to;
    env.open = open;
  };
  for (const n of nodes) {
    if (n.type !== 'edge') here().push(n);
    else if (n.begins) {
      if (stack.length >= DEPTH) {
        here().push(n);
        continue;
      }
      const env: Node = { ...n, type: 'env', wordTo: n.to, headTo: n.to, parts: [{ from: n.to, to: n.to, nodes: [] }] };
      here().push(env);
      stack.push({ env, nodes: env.parts[0]!.nodes });
    } else {
      let at = stack.length - 1;
      while (at >= 0 && !(stack[at]!.env.name === n.name && stack[at]!.env.star === n.star)) at--;
      if (at < 0) here().push(n);
      else while (stack.length > at) close(n.from, stack.length - 1 === at ? n.to : n.from, stack.length - 1 !== at);
    }
  }
  const end = nodes[nodes.length - 1]?.to ?? 0;
  while (stack.length) close(end, end, true);
  return root;
}

// ---------------------------------------------------------------------------
// The runs one command may hold
// ---------------------------------------------------------------------------

/** Why a press changed nothing. `words.format.reasons` has the sentence for each. */
export type Reason =
  | 'selectWords'
  | 'noWords'
  | 'formula'
  | 'comment'
  | 'verbatim'
  | 'name'
  | 'settings'
  | 'after'
  | 'nothingToClear'
  | 'noteInHeading'
  | 'notHere'
  | 'insideSlide'
  | 'paragraph'
  | 'noHeading'
  | 'noHeadings'
  | 'noSuchHeading'
  | 'noContents'
  | 'hasContents'
  | 'inSlides'
  | 'noFootnotes'
  | 'noReferences'
  | 'byHand'
  | 'biblatex'
  | 'noEnd'
  | 'citedHere'
  | 'noDocument'
  | 'onlyTex'
  | 'conflict'
  | 'inFloat'
  | 'inBox'
  | 'noPicture'
  | 'noTable'
  | 'mergedCells'
  | 'tableByHand'
  | 'lastOne'
  | 'columnsDiffer';

export interface Piece {
  from: number;
  to: number;
  /** All of it stands in the kind's own command already. */
  formatted: boolean;
}

class Declined extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

function commandsOf(kind: Inline, formula: boolean): readonly string[] {
  const { reads, inFormula } = INLINE[kind];
  return formula ? (inFormula ? [inFormula] : []) : reads;
}

/** A command of this kind, as the buttons write it: one argument and nothing else. */
function isKind(n: Node, names: readonly string[]): boolean {
  return n.type === 'command' && n.parts.length === 1 && n.headTo === n.wordTo && names.includes(n.name!);
}

const anyIn = (n: Node, test: (inner: Node) => boolean): boolean =>
  n.parts.some((part) => part.nodes.some((inner) => test(inner) || anyIn(inner, test)));

function isVisible(n: Node): boolean {
  switch (n.type) {
    case 'text':
    case 'char':
    case 'math':
    case 'atom':
    case 'script':
      return true;
    case 'command':
      return !INVISIBLE.has(n.name!);
    case 'group':
      return n.parts[0]!.nodes.some(isVisible);
    default:
      return false;
  }
}

const ENDS_A_RUN: ReadonlySet<NodeType> = new Set<NodeType>([
  'verb', 'verbatim', 'blank', 'display', 'break', 'fence', 'amp', 'item', 'env', 'edge', 'stray', 'broken',
]);

function endsARun(n: Node): boolean {
  return ENDS_A_RUN.has(n.type) || (n.type === 'command' && (OWN.has(n.name!) || VERTICAL.has(n.name!)));
}

/**
 * Cuts a range into the longest runs that one command of this kind may hold, or says why it cannot.
 * The kind's own commands are seen through, so a run may cross them.
 */
export function pieces(nodes: Node[], from: number, to: number, kind: Inline, formula = false): Piece[] | Reason {
  const names = commandsOf(kind, formula);
  const noNote = INLINE[kind].noNote ?? false;
  const out: Piece[] = [];
  let run: { node: Node; from: number; to: number; under: boolean }[] = [];
  let under = 0;

  const isNote = (n: Node): boolean => noNote && n.type === 'command' && n.name === 'footnote';
  const cannotHold = (n: Node): boolean => anyIn(n, (c) => endsARun(c) || isNote(c) || isKind(c, names));
  const trimmed = (n: Node): boolean =>
    n.type === 'space' || n.type === 'comment' || (n.type === 'command' && INVISIBLE.has(n.name!));
  const flush = (): void => {
    while (run.length && trimmed(run[0]!.node)) run.shift();
    while (run.length && trimmed(run[run.length - 1]!.node)) run.pop();
    const seen = run.filter((r) => isVisible(r.node));
    if (seen.length) {
      out.push({ from: run[0]!.from, to: run[run.length - 1]!.to, formatted: seen.every((r) => r.under) });
    }
    run = [];
  };
  const hold = (n: Node): void => {
    run.push({ node: n, from: Math.max(n.from, from), to: Math.min(n.to, to), under: under > 0 });
  };
  const enter = (parts: readonly Part[]): void => {
    flush();
    for (const part of parts) {
      walk(part.nodes);
      flush();
    }
  };
  const decline = (reason: Reason): never => {
    throw new Declined(reason);
  };
  const within = (n: Node): boolean => n.from < from && n.to > to;

  const walk = (list: readonly Node[]): void => {
    for (const n of list) {
      if (n.to <= from || n.from >= to) continue;
      const whole = n.from >= from && n.to <= to;
      switch (n.type) {
        case 'text':
        case 'space':
          hold(n);
          break;
        case 'comment':
          if (!whole) decline('comment');
          hold(n);
          break;
        case 'blank':
        case 'break':
        case 'amp':
        case 'item':
        case 'edge':
          flush();
          break;
        case 'fence':
          // Half of one is none of it: the run ends on either side.
          flush();
          break;
        case 'stray':
        case 'broken':
          decline('selectWords');
          break;
        case 'char':
        case 'math':
        case 'atom':
          if (!whole) decline('selectWords');
          hold(n);
          break;
        case 'display':
          if (!whole) decline('selectWords');
          flush();
          break;
        case 'verb':
        case 'verbatim':
          if (!whole) decline(within(n) ? 'verbatim' : 'selectWords');
          flush();
          break;
        case 'script': {
          const inside = n.parts.find((part) => from >= part.from && to <= part.to);
          if (whole) hold(n);
          else if (inside) enter([inside]);
          else decline('selectWords');
          break;
        }
        case 'env': {
          const body = n.parts[0]!;
          if (NOT_PROSE.has(n.name!) && !(from >= body.from && to <= body.to)) flush();
          else enter(n.parts);
          break;
        }
        case 'group':
          if (n.open && from < n.parts[0]!.from) decline('selectWords');
          if (whole && !cannotHold(n)) hold(n);
          else enter(n.parts);
          break;
        case 'command':
          walkCommand(n, whole);
      }
    }
  };

  const walkCommand = (n: Node, whole: boolean): void => {
    const name = n.name!;
    if (n.open) {
      // Its end is not in the window, or not written yet. Its inside may be formatted, it may not be held.
      const last = n.parts[n.parts.length - 1]!;
      if (from < last.from || names.includes(name) || isLiteral(name)) decline('selectWords');
      return enter([last]);
    }
    if (isKind(n, names)) {
      under++;
      walk(n.parts[0]!.nodes);
      under--;
      return;
    }
    const own = OWN.get(name);
    if (own !== undefined) return enter(own ? own.flatMap((i) => n.parts[i] ?? []) : n.parts);
    if (VERTICAL.has(name)) {
      if (!whole) decline('selectWords');
      return flush();
    }
    if (isNote(n)) return whole ? flush() : enter(n.parts);
    const prose = formula ? undefined : PROSE_ARGUMENTS[name];
    // Alone on its line and not known: a command that does something, not words.
    if (whole && !prose && n.parts.length && n.alone && !INVISIBLE.has(name)) return flush();
    if (whole && !cannotHold(n)) return hold(n);
    if (prose) return enter(prose.flatMap((i) => n.parts[i] ?? []));
    if (whole) return flush();
    if (formula && PROSE_ARGUMENTS[name]) decline('formula');
    const inside = n.parts.find((part) => from >= part.from && to <= part.to);
    if (!inside || isLiteral(name)) decline('selectWords');
    enter([inside!]);
  };

  try {
    walk(nodes);
    flush();
  } catch (error) {
    if (error instanceof Declined) return error.reason;
    throw error;
  }
  if (formula && out.some((piece) => beforeLimits(nodes, piece.to))) return 'selectWords';
  return out;
}

/** Whether `\limits` comes next: it must follow the operator itself, not a command round it. */
function beforeLimits(nodes: readonly Node[], at: number): boolean {
  for (const n of nodes) {
    if (n.to < at) continue;
    if (n.from >= at && n.type !== 'space') return n.type === 'command' && (n.name === 'limits' || n.name === 'nolimits');
    for (const part of n.parts) if (at >= part.from && at <= part.to) return beforeLimits(part.nodes, at);
  }
  return false;
}

/** The commands of this kind that a range is in, or touches: for a cursor, those whose inside holds it. */
export function groupsOf(nodes: readonly Node[], from: number, to: number, kind: Inline, formula = false): Node[] {
  const names = commandsOf(kind, formula);
  const out: Node[] = [];
  const walk = (list: readonly Node[]): void => {
    for (const n of list) {
      if (n.to < from || n.from > to) continue;
      if (isKind(n, names)) {
        const { from: start, to: end } = n.parts[0]!;
        if (from === to ? start <= from && end >= to : start < to && end > from) out.push(n);
      }
      for (const part of n.parts) walk(part.nodes);
    }
  };
  walk(nodes);
  return out;
}

// ---------------------------------------------------------------------------
// Paragraphs
// ---------------------------------------------------------------------------

/**
 * The paragraphs a range touches. One ends at a blank line, a comment line, a heading, `\begin`, `\end`,
 * `\item`, a command that stands between paragraphs, and a label alone on its line.
 */
export function blocksIn(text: string, from: number, to: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let block: Node[] = [];
  const isFiller = (n: Node): boolean => n.type === 'space' || n.type === 'comment';
  const flush = (): void => {
    while (block.length && isFiller(block[0]!)) block.shift();
    while (block.length && isFiller(block[block.length - 1]!)) block.pop();
    const first = block[0];
    const last = block[block.length - 1];
    if (first && last) {
      const touched = from === to ? first.from <= from && last.to >= to : first.from < to && last.to > from;
      if (touched) out.push({ from: first.from, to: last.to });
    }
    block = [];
  };
  const ends = (n: Node): boolean => {
    switch (n.type) {
      case 'blank':
      case 'item':
      case 'edge':
      case 'stray':
      case 'verbatim':
        return true;
      case 'comment':
        return startsItsLine(text, n.from);
      case 'command':
        return OWN.has(n.name!) || VERTICAL.has(n.name!) || (n.name === 'label' && n.alone);
      default:
        return false;
    }
  };
  const walk = (list: readonly Node[]): void => {
    for (const n of list) {
      if (n.type === 'env' || (n.type === 'group' && anyIn(n, (c) => c.type === 'env' || ends(c)))) {
        flush();
        walk(n.parts[0]!.nodes);
        flush();
      } else if (ends(n)) flush();
      else block.push(n);
    }
  };
  walk(tree(text));
  flush();
  return out;
}

function startsItsLine(text: string, at: number): boolean {
  let i = at - 1;
  while (text[i] === ' ' || text[i] === '\t') i--;
  return i < 0 || text[i] === '\n';
}

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

export type Place = 'text' | 'formula' | 'comment' | 'verbatim' | 'name' | 'settings' | 'after';
export type Size = 'small' | 'large' | 'Large' | 'LARGE';
export type Align = 'left' | 'centre' | 'right';

export interface Facts {
  place: Place;
  inline: Record<Inline, boolean>;
  heading: string | null;
  /** That heading has no number (`\section*`). */
  unnumbered: boolean;
  list: 'itemize' | 'enumerate' | null;
  quotation: boolean;
  align: Align | null;
  size: Size | null;
  /** The picture at the cursor and its size (S19.6); `null` with none, absent while it is not known. */
  picture?: { size: PictureSize | null } | null;
  /** The table at the cursor (S19.9): how many columns it has, and the cursor's row (-1 between rows); `null`
   * outside one, absent while it is not known. */
  table?: { columns: number; row: number } | null;
}

const KINDS = Object.keys(INLINE) as Inline[];

const inlineFacts = (is: (kind: Inline) => boolean): Record<Inline, boolean> =>
  Object.fromEntries(KINDS.map((kind) => [kind, is(kind)])) as Record<Inline, boolean>;

export const NO_FACTS: Facts = Object.freeze({
  place: 'text',
  inline: Object.freeze(inlineFacts(() => false)),
  heading: null,
  unnumbered: false,
  list: null,
  quotation: false,
  align: null,
  size: null,
} satisfies Facts);

export function factsAt(text: string, from: number, to: number): Facts {
  const nodes = tree(text);
  const found = placeIn(nodes, from, to);
  const formula = found.formula ? tree(text.slice(...found.formula), true) : null;
  const [list, start, end] = formula
    ? [formula, from - found.formula![0], to - found.formula![0]]
    : [nodes, from, to];
  const isOn = (kind: Inline): boolean => {
    if (from === to) return groupsOf(list, start, end, kind, formula !== null).length > 0;
    const runs = pieces(list, start, end, kind, formula !== null);
    return typeof runs !== 'string' && runs.length > 0 && runs.every((run) => run.formatted);
  };
  const heading = headingAt(text, nodes, from, to);
  return {
    ...around(nodes, from, to),
    place: (found.place === 'text' ? offThePage(text, nodes, to) : null) ?? found.place,
    inline: inlineFacts(isOn),
    heading: heading?.name ?? null,
    unnumbered: heading?.star ?? false,
  };
}

/** Where a range stands; of a formula, also what it encloses. */
export function placeIn(
  nodes: readonly Node[],
  from: number,
  to: number,
): { place: Exclude<Place, 'settings' | 'after'>; formula?: readonly [number, number] } {
  const caret = from === to;
  for (const n of nodes) {
    if (n.type === 'comment') {
      // A cursor at a comment's end is in it: the line break is what ends it.
      if (caret ? n.from < from && n.to >= to : n.from <= from && n.to >= to) return { place: 'comment' };
      continue;
    }
    if (!(n.from < from && n.to > to)) continue;
    const part = n.parts.find((p) => p.from <= from && p.to >= to);
    const { inner } = n;
    const enclosed = inner !== undefined && inner[0] <= from && inner[1] >= to;
    switch (n.type) {
      case 'text':
      case 'space':
      case 'blank':
        return { place: 'text' };
      case 'math':
      case 'display':
        return enclosed ? { place: 'formula', formula: inner } : { place: 'name' };
      case 'verb':
      case 'verbatim':
        return { place: enclosed ? 'verbatim' : 'name' };
      case 'script':
        return { place: 'formula' };
      case 'command':
        if (!part || isLiteral(n.name!) || (n.name === 'href' && part === n.parts[0])) return { place: 'name' };
        return placeIn(part.nodes, from, to);
      case 'group':
      case 'env':
        return part ? placeIn(part.nodes, from, to) : { place: caret ? 'name' : 'text' };
      default:
        return { place: 'name' };
    }
  }
  return { place: 'text' };
}

/** Above `\begin{document}`, or after `\documentclass` in a window that has not reached it. */
export function inSettings(text: string, nodes: readonly Node[], at: number): boolean {
  const body = nodes.find((n) => n.type === 'env' && n.name === 'document');
  if (body) return at < body.parts[0]!.from;
  // A `\begin{document}` the tree did not close up is still in the text as a token.
  const begins = /\\begin\{document\}/.exec(text);
  if (begins) return false;
  return nodes.some((n) => n.type === 'command' && n.name === 'documentclass' && n.to <= at);
}

/** Why what stands at `at` is not on the page: it is above `\begin{document}`, or after `\end{document}`. */
export function offThePage(text: string, nodes: readonly Node[], at: number): 'settings' | 'after' | null {
  if (inSettings(text, nodes, at)) return 'settings';
  const body = nodes.find((n) => n.type === 'env' && n.name === 'document');
  return body && at > body.parts[0]!.to ? 'after' : null;
}

const ALIGNED: Readonly<Record<string, Align>> = { flushleft: 'left', center: 'centre', flushright: 'right' };
const SIZES: readonly string[] = ['small', 'large', 'Large', 'LARGE'] satisfies Size[];
const RESETS_SIZE = setOf('normalsize tiny scriptsize footnotesize huge Huge');

/** What the range stands inside, from the outermost to the innermost. */
function around(nodes: readonly Node[], from: number, to: number): Pick<Facts, 'list' | 'quotation' | 'align' | 'size'> {
  const facts: Pick<Facts, 'list' | 'quotation' | 'align' | 'size'> = {
    list: null,
    quotation: false,
    align: null,
    size: null,
  };
  const walk = (list: readonly Node[]): void => {
    for (const n of list) {
      const part = n.parts.find((p) => p.from <= from && p.to >= to);
      if (!part) continue;
      if (n.type === 'env') {
        const name = n.name!;
        if (name === 'itemize' || name === 'enumerate') facts.list = name;
        else if (name === 'description') facts.list = null;
        if (name === 'quote' || name === 'quotation') facts.quotation = true;
        facts.align = ALIGNED[name] ?? facts.align;
      }
      if (n.type === 'group') {
        for (const inner of part.nodes) {
          if (inner.type !== 'command' || inner.to > from) continue;
          if (SIZES.includes(inner.name!)) facts.size = inner.name as Size;
          else if (RESETS_SIZE.has(inner.name!)) facts.size = null;
        }
      }
      walk(part.nodes);
      return;
    }
  };
  walk(nodes);
  return facts;
}

/** What a range stands inside, from the outermost: environments, groups, and commands by their arguments. */
export function enclosing(nodes: readonly Node[], from: number, to: number): Node[] {
  const out: Node[] = [];
  for (let list = nodes; ; ) {
    const found = list.find((n) => n.parts.some((part) => part.from <= from && part.to >= to));
    if (!found) return out;
    out.push(found);
    list = found.parts.find((part) => part.from <= from && part.to >= to)!.nodes;
  }
}

/** The heading on the range's line: round it, or with nothing but its label between. */
export function headingAt(text: string, nodes: readonly Node[], from: number, to: number): Node | null {
  for (const n of nodes) {
    if (n.to < from && text.slice(n.to, from).includes('\n')) continue;
    if (n.from > to && text.slice(to, n.from).includes('\n')) break;
    if (n.type === 'command' && HEADINGS.has(n.name!)) {
      const holds = n.from <= from && n.to >= to;
      const before = n.to <= from && /^(?:[ \t]|\\label\{[^{}\n]*\})*$/.test(text.slice(n.to, from));
      const after = n.from >= to && /^[ \t]*$/.test(text.slice(to, n.from));
      if (holds || before || after) return n;
    }
    const part = n.parts.find((p) => p.from <= from && p.to >= to);
    if (part) {
      const inner = headingAt(text, part.nodes, from, to);
      if (inner) return inner;
    }
  }
  return null;
}
