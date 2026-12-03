// The text of `abstract-references.tex` (S21.6): the file a document with one of the app's styles reads with
// `\input{abstract-references}`. It holds every citation's finished text, keyed by how the citation is written, and
// the finished list of references, both made by the formatter; the LaTeX in it only looks them up and prints them.
// So the document builds with no BibTeX run and no package, and prints exactly what the app shows.
//
// Pure, no DOM: the controller hands the text to Rust (`writeReferencesFile`), the tests hand it to Tectonic.

import type { CitationUse } from '../ipc';
import { writtenId, type Formatted, type StyleId, type Written } from './written';

/** The name the document reads the file by, and the file's name beside the main file. */
export const REFERENCES_FILE = 'abstract-references.tex';

/** The commands the file defines, and how each one is formatted. `\cite` is read as in parentheses, which is what
 * every existing document meant by it. Any other citation command is the document's own and is left alone. */
const FORM_OF_COMMAND: Record<string, Written['form']> = { cite: 'parens', citep: 'parens', citet: 'name' };

/** Every citation the file has to know, as written in the document, in reading order. */
export function writtenFrom(uses: readonly CitationUse[]): Written[] {
  const written: Written[] = [];
  for (const use of uses) {
    const form = FORM_OF_COMMAND[use.command];
    if (form === undefined) continue;
    written.push({ form, keys: use.keys, prefix: use.prefix ?? null, suffix: use.suffix ?? null });
  }
  return written;
}

/** What the formatter is to list: every citation the file defines, and the keys of each `\nocite`, which cites
 * nothing at its place but puts the reference in the list (and, in a numbered style, gives it its number there). */
export function citedFrom(uses: readonly CitationUse[]): Written[] {
  const cited: Written[] = [];
  for (const use of uses) {
    const form = use.command === 'nocite' ? 'parens' : FORM_OF_COMMAND[use.command];
    if (form === undefined) continue;
    const printed = use.command !== 'nocite';
    cited.push({ form, keys: use.keys, prefix: printed ? (use.prefix ?? null) : null, suffix: printed ? (use.suffix ?? null) : null });
  }
  return cited;
}

/** The citation commands the document uses that the file does not define (`\citeauthor`, `\citealp`…), each once, as
 * written. A document that uses one cannot be given an app style: with `natbib` gone, that command stops the build. */
export function commandsTheFileLacks(uses: readonly CitationUse[]): string[] {
  const lacking = new Set<string>();
  for (const use of uses) if (use.command !== 'nocite' && FORM_OF_COMMAND[use.command] === undefined) lacking.add(`\\${use.command}`);
  return [...lacking];
}

const STYLE_NAME: Record<StyleId, string> = { abnt: 'ABNT', apa: 'APA 7', ieee: 'IEEE' };
const HEADING: Record<StyleId, string> = { abnt: 'Referências', apa: 'References', ieee: 'References' };

/** How one entry of the list is set, per style. `\abx@key` is the entry's key, for IEEE's label to link to. */
const ENTRY: Record<StyleId, string> = {
  // ABNT (NBR 6023:2025, 6.3): flush left, single-spaced, one blank line between entries.
  abnt: '\\def\\abx@entry#1#2{\\noindent\\abx@target{#1}#2\\par\\vspace{\\baselineskip}}',
  // APA 7 (9.43): a hanging indent of 0.5 in.
  apa: '\\def\\abx@entry#1#2{\\noindent\\hangindent=0.5in\\hangafter=1 \\abx@target{#1}#2\\par}',
  // IEEE: a list with the number in its own column; the formatter wrote the number as `\abxlabel{[1]}`.
  ieee: '\\def\\abx@entry#1#2{\\def\\abx@key{#1}#2}\n\\def\\abxlabel#1{\\item[{#1}]\\abx@target{\\abx@key}}',
};

/** The file's first comment, word for word as the design gives it, one sentence per line. */
function firstComment(style: StyleId, bibNames: readonly string[]): string {
  const from = bibNames.length > 0 ? bibNames.join(' and ') : 'references.bib';
  const window = bibNames.length > 0 ? bibNames.join(' or ') : 'references.bib';
  return [
    `% Made by Abstract from ${from} in the ${STYLE_NAME[style]} style.`,
    '% Abstract makes this file again whenever the citations or the references change, so a change made here is lost.',
    `% Change the references in Abstract's References window, or in ${window}.`,
  ].join('\n');
}

/** The lookup machinery: the same in every style. */
const MACHINERY = String.raw`\makeatletter
% \abx@def{form}{text before}{text after}{keys}{what to print}: one citation as written, and its text.
% The table's names are made with \detokenize, so a citation is found by the very characters it was written with.
\def\abx@def#1#2#3#4#5{\expandafter\def\csname abx@#1@\detokenize{#2}@\detokenize{#3}@\detokenize{#4}\endcsname{#5}}
\def\abx@first#1,#2\@nil{#1}
\def\abx@link#1#2{\@ifundefined{hyperlink}{#2}{\hyperlink{abx:#1}{#2}}}
\def\abx@target#1{\@ifundefined{hypertarget}{}{\hypertarget{abx:#1}{}}}
% One citation: its keys with the spaces taken out, looked up; a citation the table lacks prints its keys in bold
% with a question mark and gives LaTeX's own warning.
\def\abx@cite#1#2#3#4{%
  \edef\abx@keys{\zap@space#4 \@empty}%
  \edef\abx@name{abx@#1@\detokenize{#2}@\detokenize{#3}@\detokenize\expandafter{\abx@keys}}%
  \@ifundefined{\abx@name}{%
    \textbf{\detokenize\expandafter{\abx@keys}?}%
    \@latex@warning{Citation ${'`'}\abx@keys' on page \thepage\space undefined}%
  }{%
    \edef\abx@firstkey{\expandafter\abx@first\abx@keys,\@nil}%
    \abx@link{\abx@firstkey}{\csname\abx@name\endcsname}%
  }}
% natbib's optional texts: one is what follows the citation, two are what comes before and after it.
\def\abx@written#1#2#3#4{%
  \IfNoValueTF{#2}{\abx@cite{#1}{}{}{#4}}{%
    \IfNoValueTF{#3}{\abx@cite{#1}{}{#2}{#4}}{\abx@cite{#1}{#2}{#3}{#4}}}}
\DeclareDocumentCommand\citep{s >{\TrimSpaces}o >{\TrimSpaces}o m}{\abx@written{parens}{#2}{#3}{#4}}
\DeclareDocumentCommand\citet{s >{\TrimSpaces}o >{\TrimSpaces}o m}{\abx@written{name}{#2}{#3}{#4}}
\DeclareDocumentCommand\cite{s >{\TrimSpaces}o >{\TrimSpaces}o m}{\abx@written{parens}{#2}{#3}{#4}}
\renewcommand\bibliographystyle[1]{}
\renewcommand\bibliography[1]{%
  \@ifundefined{chapter}%
    {\section*{\abx@heading}\addcontentsline{toc}{section}{\abx@heading}}%
    {\chapter*{\abx@heading}\addcontentsline{toc}{chapter}{\abx@heading}}%
  \abx@list}`;

/** A citation's optional text as the table names it: empty when there is none. */
function optional(text: string | null | undefined): string {
  return text ?? '';
}

/** The whole file. `written` is every citation in the document as `writtenFrom` gives them; `formatted` is what
 * `formatDocument` made of them in LaTeX. */
export function referencesFile(input: {
  style: StyleId;
  bibNames: readonly string[];
  formatted: Formatted;
  written: readonly Written[];
}): string {
  const { style, formatted } = input;
  const lines: string[] = [firstComment(style, input.bibNames), MACHINERY];

  lines.push(`\\def\\abx@heading{${HEADING[style]}}`);
  lines.push(ENTRY[style]);

  lines.push('% Every citation as it is written in the document.');
  const done = new Set<string>();
  for (const written of input.written) {
    const id = writtenId(written);
    const text = formatted.citations.get(id);
    if (text === undefined || done.has(id)) continue;
    done.add(id);
    const keys = written.keys.join(',');
    lines.push(`\\abx@def{${written.form}}{${optional(written.prefix)}}{${optional(written.suffix)}}{${keys}}{${text}}`);
  }

  lines.push('% The list of references, in the style\'s order.');
  const entries = formatted.list.map((entry) => `\\abx@entry{${entry.id}}{${entry.text}}`);
  if (style === 'ieee') {
    // An empty `list` is a LaTeX error, so a document that cites nothing gets the heading alone.
    const widest = `[${formatted.list.length}]`;
    const open = `\\begin{list}{}{\\settowidth\\labelwidth{${widest}}\\setlength\\leftmargin{\\labelwidth}\\addtolength\\leftmargin{\\labelsep}}`;
    const body = entries.length > 0 ? [open, ...entries, '\\end{list}'] : [];
    lines.push(`\\def\\abx@list{%\n${body.join('\n')}}`);
  } else {
    lines.push(`\\def\\abx@list{{\\raggedright\\parindent=0pt\n${entries.join('\n')}\n}}`);
  }
  lines.push('\\makeatother', '');
  return lines.join('\n');
}
