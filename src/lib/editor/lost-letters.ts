// Where a letter that TeX left out of the PDF is written in a file's text (S20.8). TeX names no line
// for a lost letter, only the letter and the file, so its places are found by the letter itself.
// Pure: no CodeMirror, no DOM.

/** Every place `letter` is written in `text`, outside comments, as UTF-16 offsets (CodeMirror's). A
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
