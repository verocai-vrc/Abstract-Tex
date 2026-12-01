// Where a letter that TeX left out of the PDF is written in a file's text (S20.8). TeX names no line
// for a lost letter, only the letter and the file, so its places are found by the letter itself.
// Pure: no CodeMirror, no DOM.

/** Commands whose braces hold a key or a file name, which TeX reads and does not set. */
const NAME_COMMANDS = new Set([
  'label', 'ref', 'eqref', 'pageref', 'autoref', 'cref', 'Cref', 'nameref', 'cite', 'citep', 'citet', 'citeauthor',
  'citeyear', 'parencite', 'textcite', 'input', 'include', 'subfile', 'includegraphics', 'usepackage',
  'bibliography', 'bibliographystyle', 'addbibresource', 'documentclass',
]);

/** Where the braces that follow `at` end, when `at` is just after the name of a command in `NAME_COMMANDS`:
 * its optional `[…]` and its `{…}`, with no nesting. `at` itself when there is nothing to skip. */
function afterNameArguments(text: string, at: number): number {
  let end = at;
  if (text[end] === '*') end++;
  while (text[end] === '[') {
    const close = text.indexOf(']', end);
    if (close === -1) return at;
    end = close + 1;
  }
  if (text[end] !== '{') return at;
  const close = text.indexOf('}', end);
  return close === -1 ? at : close + 1;
}

/** Every place `letter` is written in `text`, outside comments, command names, keys and `\verb`, as UTF-16
 * offsets (CodeMirror's). A
 * `%` starts a comment to the end of its line unless an odd number of backslashes stand right before
 * it: `\%` is a percent sign, `\\%` is a line break and then a comment. */
export function lostLetterRanges(text: string, letter: string): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  if (letter === '') return found;
  let inComment = false;
  let backslashes = 0;
  let at = 0;
  while (at < text.length) {
    const character = text[at];
    if (inComment) {
      if (character === '\n') inComment = false;
      at++;
      continue;
    }
    if (character === '%' && backslashes % 2 === 0) {
      inComment = true;
      backslashes = 0;
      at++;
      continue;
    }
    if (character === '\\') {
      // A command: its name is not set as text. `\verb|…|` is code; some commands' braces are names.
      const name = /^[A-Za-z]+/.exec(text.slice(at + 1, at + 40))?.[0];
      if (name !== undefined) {
        let after = at + 1 + name.length;
        if (name === 'verb') {
          const delimiter = text[after + (text[after] === '*' ? 1 : 0)];
          const start = after + (text[after] === '*' ? 2 : 1);
          const close = delimiter === undefined ? -1 : text.indexOf(delimiter, start);
          if (close !== -1 && !text.slice(start, close).includes('\n')) after = close + 1;
        } else if (NAME_COMMANDS.has(name)) {
          after = afterNameArguments(text, after);
        }
        backslashes = 0;
        at = after;
        continue;
      }
    }
    if (text.startsWith(letter, at)) {
      found.push({ from: at, to: at + letter.length });
      backslashes = 0;
      at += letter.length;
      continue;
    }
    backslashes = character === '\\' ? backslashes + 1 : 0;
    at++;
  }
  return found;
}

/** The 1-based line `offset` is on. */
export function lineAtOffset(text: string, offset: number): number {
  let line = 1;
  for (let at = 0; at < offset && at < text.length; at++) if (text[at] === '\n') line++;
  return line;
}
