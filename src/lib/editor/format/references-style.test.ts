import { describe, expect, it } from 'vitest';
import type { Settings } from '../../ipc';
import type { LineEdit } from '../../document';
import { detectOwnStyle, INPUT_LINE, planStyleEdits } from './references-style';

const place = (file: string, line: number, text: string) => ({ file, line, text });

const settings = (over: Partial<Settings> = {}): Settings => ({
  class: { name: 'article', options: [], place: place('main.tex', 1, '\\documentclass{article}') },
  usesChapters: false,
  files: ['main.tex'],
  packages: [],
  loaded: [],
  addAt: null,
  addHyperrefAt: null,
  language: null,
  graphicsPaths: [],
  ...over,
});

/** The texts after the edits, applied as `Document.applyLine` applies them, in the order given. */
function applied(texts: Record<string, string>, edits: readonly LineEdit[]): Record<string, string> {
  const out = { ...texts };
  for (const { file, line, expected, text, how } of edits) {
    const lines = out[file]!.split('\n');
    expect(lines[line - 1], `${file}:${line}`).toBe(expected);
    if (how === 'before') lines.splice(line - 1, 0, text);
    else if (how === 'after') lines.splice(line, 0, text);
    else lines[line - 1] = text;
    out[file] = lines.join('\n');
  }
  return out;
}

describe('detectOwnStyle', () => {
  it('tells biblatex, natbib or cite, and a .bst other than plain', () => {
    expect(detectOwnStyle(settings({ loaded: ['biblatex'] }), [])).toBe('biblatex');
    expect(detectOwnStyle(settings({ loaded: ['natbib'] }), [])).toBe('own');
    expect(detectOwnStyle(settings({ loaded: ['cite'] }), [])).toBe('own');
    expect(detectOwnStyle(settings(), ['\\bibliographystyle{abntex2-alf}'])).toBe('own');
  });

  it('asks a document of the app\'s own templates, which wrote plain', () => {
    expect(detectOwnStyle(settings({ loaded: ['hyperref'] }), ['\\bibliographystyle{plain}\n\\bibliography{references}'])).toBeNull();
    expect(detectOwnStyle(settings(), ['% \\bibliographystyle{apalike}'])).toBeNull();
    expect(detectOwnStyle(null, [])).toBeNull();
  });
});

describe('planStyleEdits', () => {
  it("gives the thesis template the file before hyperref, and takes its plain style out", () => {
    const preamble = '\\usepackage{graphicx}\n\\usepackage[hidelinks,pageanchor=false]{hyperref}\n';
    const main = '\\documentclass{report}\n\\input{preamble}\n\\begin{document}\nText.\n\\bibliographystyle{plain}\n\\bibliography{references}\n\n\\end{document}\n';
    const texts = { 'main.tex': main, 'preamble.tex': preamble };
    const read = settings({
      files: ['main.tex', 'preamble.tex'],
      packages: [
        { name: 'graphicx', options: [], place: place('preamble.tex', 1, '\\usepackage{graphicx}') },
        { name: 'hyperref', options: [], place: place('preamble.tex', 2, '\\usepackage[hidelinks,pageanchor=false]{hyperref}') },
      ],
      loaded: ['graphicx', 'hyperref'],
      addAt: { place: place('preamble.tex', 1, '\\usepackage{graphicx}'), side: 'after' },
    });
    const edits = planStyleEdits(read, texts, 'main.tex', 'report')!;
    const after = applied(texts, edits);
    expect(after['preamble.tex']).toBe(`\\usepackage{graphicx}\n${INPUT_LINE}\n\\usepackage[hidelinks,pageanchor=false]{hyperref}\n`);
    expect(after['main.tex']).toBe(main.replace('\\bibliographystyle{plain}', ''));
  });

  it('gives the paper template, with no packages, the file where a package would go', () => {
    const main = '\\documentclass[11pt]{article}\n\\title{T}\n\\begin{document}\nA.\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}\n';
    const read = settings({ addAt: { place: place('main.tex', 1, '\\documentclass[11pt]{article}'), side: 'after' } });
    const after = applied({ 'main.tex': main }, planStyleEdits(read, { 'main.tex': main }, 'main.tex', 'article')!);
    expect(after['main.tex']).toBe(
      `\\documentclass[11pt]{article}\n${INPUT_LINE}\n\\title{T}\n\\begin{document}\nA.\n\n\\bibliography{references}\n\\end{document}\n`,
    );
  });

  it("takes natbib and cite out of a package list, keeps what else it loads, and adds a list that is missing", () => {
    const main = '\\documentclass{article}\n\\usepackage[numbers]{natbib}\n\\usepackage{amsmath,cite} % maths\n\\begin{document}\nA.\n\\end{document}';
    const read = settings({
      packages: [
        { name: 'natbib', options: ['numbers'], place: place('main.tex', 2, '\\usepackage[numbers]{natbib}') },
        { name: 'amsmath', options: [], place: place('main.tex', 3, '\\usepackage{amsmath,cite} % maths') },
        { name: 'cite', options: [], place: place('main.tex', 3, '\\usepackage{amsmath,cite} % maths') },
      ],
      loaded: ['natbib', 'amsmath', 'cite'],
      addAt: { place: place('main.tex', 3, '\\usepackage{amsmath,cite} % maths'), side: 'after' },
    });
    const after = applied({ 'main.tex': main }, planStyleEdits(read, { 'main.tex': main }, 'main.tex', 'article')!);
    expect(after['main.tex']).toBe(
      `\\documentclass{article}\n\n\\usepackage{amsmath} % maths\n${INPUT_LINE}\n\\begin{document}\nA.\n\\bibliography{references}\n\\end{document}`,
    );
  });

  it('changes nothing twice, and refuses when no line can be added safely', () => {
    const main = `\\documentclass{article}\n${INPUT_LINE}\n\\begin{document}\n\\bibliography{references}\n\\end{document}`;
    expect(planStyleEdits(settings(), { 'main.tex': main }, 'main.tex', 'article')).toEqual([]);
    const bare = '\\documentclass{article}\n\\begin{document}\n\\end{document}';
    expect(planStyleEdits(settings(), { 'main.tex': bare }, 'main.tex', 'article')).toBeNull();
  });

  it('puts the list of slides in a frame of its own', () => {
    const main = '\\documentclass{beamer}\n\\begin{document}\n\\end{document}';
    const read = settings({ addAt: { place: place('main.tex', 1, '\\documentclass{beamer}'), side: 'after' } });
    const after = applied({ 'main.tex': main }, planStyleEdits(read, { 'main.tex': main }, 'main.tex', 'beamer')!);
    expect(after['main.tex']).toContain('\\begin{frame}[allowframebreaks]{References}\n\\bibliography{references}\n\\end{frame}');
    expect(after['main.tex']).not.toContain('bibliographystyle');
  });
});
