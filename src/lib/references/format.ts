// Citations and reference lists formatted by citeproc-js, Zotero's own formatter (S21.4), from the CSL
// style files in `styles/`. The app's three styles are made here: what `\citep`, `\citet` and `\cite`
// print, and the finished list, for the generated references file (LaTeX) and for the windows (HTML).
//
// What this module adds to citeproc-js:
//   - an output format that writes LaTeX (`\emph`, `\textbf`, escapes, breakable addresses);
//   - the name-in-the-sentence form, "Kalnay and Cai (2003)", which CSL cannot say: the style's author
//     part with its last separator turned into the language's word, then the citation without the author;
//   - natbib's optional texts: one that reads "p. 12" is the page, formatted by the style; anything else is
//     printed as typed, kept out of the formatter's escaping;
//   - what CSL has no variable for: a subtitle and a thesis's degree, put in per style and language.
//
// Pure, no DOM: it runs in the Worker (`worker.ts`) and in Vitest's node environment alike. It never
// reads a file or knows about the editor; the caller hands it the items and the citations.

import CSL from 'citeproc';
import apaStyle from './styles/apa.csl?raw';
import ieeeStyle from './styles/ieee.csl?raw';
import abntStyle from './styles/abnt.csl?raw';
import localeEnUs from './styles/locales-en-US.xml?raw';
import localePtBr from './styles/locales-pt-BR.xml?raw';
import type { CslItem } from '../ipc';
import { breakableAddress, escapeLatex } from './latex';

export type StyleId = 'abnt' | 'apa' | 'ieee';
/** In parentheses, "(Silva, 2019)", or with the name in the sentence, "Silva (2019)". */
export type Form = 'parens' | 'name';
export type Output = 'latex' | 'html' | 'text';

/** A citation as written in the text: its form, its keys, and natbib's optional texts. */
export interface Written {
  form: Form;
  keys: string[];
  prefix?: string | null;
  suffix?: string | null;
}

/** What `formatDocument` makes. */
export interface Formatted {
  /** The text of each citation as written, keyed by `writtenId`. A citation with a key that has no
   * reference is not here: the generated file prints its keys in bold with a question mark. */
  citations: Map<string, string>;
  /** The list of references, in the style's order: each cited reference once. */
  list: Array<{ id: string; text: string }>;
  /** Cited keys that have no reference, in the order first cited. */
  missing: string[];
}

interface Style {
  csl: string;
  lang: 'en-US' | 'pt-BR';
  /** The word joining the last two names: "Kalnay and Cai", "Marconi e Lakatos". */
  and: string;
  /** What a thesis with only a degree is called in this language. */
  degree: { doctoral: string; masters: string };
  /** APA's rule (7th ed., 9.29): a publisher that is also the author is not printed twice. */
  publisherNotAuthor?: boolean;
  /** ABNT prints a title bold and its subtitle plain after it: "**Metodologia científica**: a construção…". */
  plainSubtitle?: boolean;
}

export const STYLES: Record<StyleId, Style> = {
  apa: {
    csl: apaStyle,
    lang: 'en-US',
    and: 'and',
    degree: { doctoral: 'Doctoral dissertation', masters: "Master's thesis" },
    publisherNotAuthor: true,
  },
  ieee: { csl: ieeeStyle, lang: 'en-US', and: 'and', degree: { doctoral: 'Ph.D. dissertation', masters: "M.S. thesis" } },
  abnt: {
    csl: abntStyle,
    lang: 'pt-BR',
    and: 'e',
    degree: { doctoral: 'Tese (Doutorado)', masters: 'Dissertação (Mestrado)' },
    plainSubtitle: true,
  },
};

const LOCALES: Record<string, string> = { 'en-US': localeEnUs, 'pt-BR': localePtBr };

/** The key a citation as written is found by in `Formatted.citations` and in the generated file. */
export function writtenId(written: Written): string {
  return [written.form, written.prefix ?? '', written.suffix ?? '', written.keys.join(',')].join('|');
}

// --- The LaTeX output format -----------------------------------------------------------------------

// citeproc-js finds an output format by name on `CSL.Output.Formats`; ours starts from its plain-text one.
// A decoration is either a template with `%%STRING%%` or a function of the engine's state and the text.
const latexFormat = {
  ...CSL.Output.Formats.text,
  text_escape: (text: string | undefined) => escapeLatex(text ?? ''),
  '@font-style/italic': '\\emph{%%STRING%%}',
  '@font-style/oblique': '\\textsl{%%STRING%%}',
  '@font-style/normal': '\\textup{%%STRING%%}',
  '@font-variant/small-caps': '\\textsc{%%STRING%%}',
  '@font-variant/normal': '\\textnormal{%%STRING%%}',
  '@font-weight/bold': '\\textbf{%%STRING%%}',
  '@font-weight/normal': '\\textmd{%%STRING%%}',
  '@vertical-align/sup': '\\textsuperscript{%%STRING%%}',
  '@vertical-align/sub': '\\textsubscript{%%STRING%%}',
  '@bibliography/entry': (_state: unknown, text: string) => text,
  '@display/block': (_state: unknown, text: string) => text,
  // IEEE's "[1]" before each entry: the generated file sets it in its own column.
  '@display/left-margin': (_state: unknown, text: string) => `\\abxlabel{${text}}`,
  '@display/right-inline': (_state: unknown, text: string) => text,
  '@display/indent': (_state: unknown, text: string) => text,
  '@URL/true': (_state: unknown, text: string) => breakableAddress(text),
  '@DOI/true': (_state: unknown, text: string) => breakableAddress(text),
};
CSL.Output.Formats.abstractLatex = latexFormat;

const MODE: Record<Output, string> = { latex: 'abstractLatex', html: 'html', text: 'text' };

// --- Items: what CSL has no variable for -------------------------------------------------------------

/** The items as this style reads them: subtitles joined to their titles, a degree said in words. */
function prepare(items: readonly CslItem[], style: Style): Map<string, CslItem> {
  const byId = new Map<string, CslItem>();
  for (const item of items) {
    if (byId.has(item.id)) continue; // a key defined twice: the first wins, as BibTeX's does
    const ready: CslItem = { ...item };
    joinSubtitle(ready, 'title', 'subtitle', style.plainSubtitle);
    joinSubtitle(ready, 'container-title', 'container-subtitle', style.plainSubtitle);
    // CSL 1.0.2 calls a conference `event-title`; a style written for 1.0.1, like ABNT's, reads `event`.
    if (typeof ready['event-title'] === 'string' && ready.event === undefined) ready.event = ready['event-title'];
    if (ready.type === 'thesis' && !ready.genre && (ready.degree === 'doctoral' || ready.degree === 'masters')) {
      ready.genre = style.degree[ready.degree];
    }
    delete ready.degree;
    if (style.publisherNotAuthor && isAnAuthor(ready, ready.publisher)) delete ready.publisher;
    byId.set(ready.id, ready);
  }
  return byId;
}

function isAnAuthor(item: CslItem, name: unknown): boolean {
  if (typeof name !== 'string' || !Array.isArray(item.author)) return false;
  return (item.author as Array<{ literal?: string }>).some((author) => author.literal === name);
}

/** The subtitle after the title and a colon; `plain`, inside citeproc's "no decoration" span, so that a
 * bold or italic title leaves it in plain type. */
function joinSubtitle(item: CslItem, title: string, subtitle: string, plain = false): void {
  const main = item[title];
  const sub = item[subtitle];
  if (typeof sub === 'string' && sub !== '') {
    const after = plain ? `<span class="nodecor">: ${sub}</span>` : `: ${sub}`;
    item[title] = typeof main === 'string' && main !== '' ? `${main}${after}` : sub;
  }
  delete item[subtitle];
}

// --- The engine ---------------------------------------------------------------------------------------

interface Engine {
  updateItems(ids: string[]): void;
  setOutputFormat(mode: string): void;
  makeCitationCluster(items: CitationItem[]): string;
  makeBibliography(): [{ entry_ids: string[][] }, string[]] | false;
}

interface CitationItem {
  id: string;
  prefix?: string;
  suffix?: string;
  locator?: string;
  label?: string;
  'author-only'?: boolean;
  'suppress-author'?: boolean;
}

// Building an engine compiles the style, about half a second for APA's, whatever the document; formatting
// with a built one is a fraction of a millisecond per citation. So each style's engine is built once and
// kept, for a document and for the *References* window apart (their lists hold different references),
// and what it made is kept until the references or the order they are first cited in change: most saves
// change neither, and then only a citation not seen before is formatted.
interface Session {
  engine: Engine;
  items: Map<string, CslItem>;
  /** The items as given, to tell whether they changed. */
  fingerprint: string | null;
  /** The ids registered with the engine, in order, to tell whether that changed. */
  order: string | null;
  /** What was made, keyed by output and `writtenId`, or by output alone for the list. */
  made: Map<string, string>;
  lists: Map<Output, Array<{ id: string; text: string }>>;
}

const sessions = new Map<string, Session>();

function sessionFor(styleId: StyleId, purpose: 'document' | 'all'): Session {
  const name = `${styleId}|${purpose}`;
  const existing = sessions.get(name);
  if (existing) return existing;
  const style = STYLES[styleId];
  const session: Session = {
    engine: undefined as unknown as Engine,
    items: new Map(),
    fingerprint: null,
    order: null,
    made: new Map(),
    lists: new Map(),
  };
  const sys = {
    retrieveLocale: (lang: string) => LOCALES[lang] ?? false,
    // Read through the session, so the same engine sees the references as they are now.
    retrieveItem: (id: string) => session.items.get(id),
  };
  // The fourth argument makes the style's own language win over the locale its file names as default.
  session.engine = new CSL.Engine(sys, style.csl, style.lang, true) as Engine;
  sessions.set(name, session);
  return session;
}

/** The session with these items and this order registered; what it made before is kept if neither changed. */
function ready(session: Session, style: Style, items: readonly CslItem[], order: (prepared: Map<string, CslItem>) => string[]): Session {
  const fingerprint = JSON.stringify(items);
  if (fingerprint !== session.fingerprint) {
    session.items = prepare(items, style);
    session.fingerprint = fingerprint;
    session.order = null;
  }
  const ids = order(session.items);
  const orderKey = ids.join('\n');
  if (orderKey !== session.order) {
    session.engine.updateItems(ids);
    session.order = orderKey;
    session.made.clear();
    session.lists.clear();
  }
  return session;
}

/** The engine set to write `output`. Only LaTeX marks addresses, to let them break; HTML would make links. */
function writing(session: Session, output: Output): Engine {
  const engine = session.engine as Engine & { opt: { development_extensions: { wrap_url_and_doi: boolean } } };
  engine.opt.development_extensions.wrap_url_and_doi = output === 'latex';
  engine.setOutputFormat(MODE[output]);
  return engine;
}

// --- Optional texts -------------------------------------------------------------------------------------

/** "p. 12", "p.~12", "pp. 12--15", "p. xiv": the page, as the style should print it. */
const PAGE = /^(?:pp?\.)\s*(?:~|\\,|\s)*([0-9ivxlcdm]+(?:\s*(?:-{1,3}|–|—)\s*[0-9ivxlcdm]+)?)$/i;

// Optional texts are the author's own LaTeX (`chap.~2`): they go into the formatter as two marks it does
// not escape, and come back out as written. Private-use characters, which no reference holds.
const PREFIX_MARK = '';
const SUFFIX_MARK = '';

/** The citation items for keys `keys` with the written optional texts on the first and last item. */
function citationItems(keys: string[], written: Written): { items: CitationItem[]; prefix: string | null; suffix: string | null } {
  const items: CitationItem[] = keys.map((id) => ({ id }));
  const prefix = written.prefix?.trim() || null;
  let suffix = written.suffix?.trim() || null;
  if (prefix) items[0]!.prefix = `${PREFIX_MARK} `;
  const page = suffix ? PAGE.exec(suffix) : null;
  if (page) {
    items[items.length - 1]!.locator = page[1]!.replace(/\s*(?:-{1,3}|–|—)\s*/, '-');
    items[items.length - 1]!.label = 'page';
    suffix = null;
  } else if (suffix) {
    items[items.length - 1]!.suffix = `, ${SUFFIX_MARK}`;
  }
  return { items, prefix, suffix };
}

/** The author's optional text in the output: LaTeX as typed, or for the screen, its plain reading. */
function putBack(text: string, prefix: string | null, suffix: string | null, output: Output): string {
  const shown = (written: string) =>
    output === 'latex' ? written : escapeForScreen(written.replace(/~/g, ' ').replace(/\\,/g, ' '), output);
  return text.replace(PREFIX_MARK, prefix ? shown(prefix) : '').replace(SUFFIX_MARK, suffix ? shown(suffix) : '');
}

function escapeForScreen(text: string, output: Output): string {
  if (output !== 'html') return text;
  return text.replace(/&/g, '&#38;').replace(/</g, '&#60;').replace(/>/g, '&#62;');
}

function escapeFor(text: string, output: Output): string {
  return output === 'latex' ? escapeLatex(text) : escapeForScreen(text, output);
}

// --- One citation ---------------------------------------------------------------------------------------

function formatWritten(engine: Engine, style: Style, items: Map<string, CslItem>, written: Written, output: Output): string {
  if (written.form === 'parens') {
    const { items: cited, prefix, suffix } = citationItems(written.keys, written);
    return putBack(engine.makeCitationCluster(cited), prefix, suffix, output);
  }
  // Name in the sentence: the names, then the rest in parentheses. Consecutive works by the same authors share
  // one name, "Passos (2010, 2014, 2017)"; others are joined, "Silva (2019) and Souza (2020)".
  const groups: Array<{ author: string; keys: string[] }> = [];
  for (const key of written.keys) {
    const author = authorPart(engine, style, items.get(key)!, output);
    const last = groups[groups.length - 1];
    if (last && last.author === author) last.keys.push(key);
    else groups.push({ author, keys: [key] });
  }
  const parts = groups.map((group, index) => {
    const own: Written = {
      form: 'name',
      keys: group.keys,
      prefix: index === 0 ? written.prefix : null,
      suffix: index === groups.length - 1 ? written.suffix : null,
    };
    const { items: cited, prefix, suffix } = citationItems(group.keys, own);
    const rest = engine.makeCitationCluster(cited.map((item) => ({ ...item, 'suppress-author': true })));
    return `${escapeFor(group.author, output)} ${putBack(rest, prefix, suffix, output)}`;
  });
  return joinWithAnd(parts, style.and);
}

/** The citation's author part as plain text, "Kalnay and Cai", "Marconi e Lakatos", "Grady et al.". */
function authorPart(engine: Engine, style: Style, item: CslItem, output: Output): string {
  engine.setOutputFormat('text');
  const fromStyle = engine.makeCitationCluster([{ id: item.id, 'author-only': true }]);
  engine.setOutputFormat(MODE[output]);
  // ABNT's author part ends in the comma that would come before the year.
  const trimmed = fromStyle.replace(/[\s,;:]+$/, '').trim();
  if (trimmed !== '' && !trimmed.includes('NO_PRINTED_FORM')) {
    const names = trimmed.split(/\s*;\s*|,?\s+&\s+/);
    return joinWithAnd(names, style.and);
  }
  // A numbered style's citation has no author part (IEEE's is "[2]"): the names are made from the item.
  return namesOf(item, style);
}

function namesOf(item: CslItem, style: Style): string {
  const people = (Array.isArray(item.author) && item.author.length > 0 ? item.author : item.editor) as
    | Array<{ family?: string; literal?: string; 'non-dropping-particle'?: string }>
    | undefined;
  const surname = (name: { family?: string; literal?: string; 'non-dropping-particle'?: string }) =>
    name.literal ?? [name['non-dropping-particle'], name.family].filter(Boolean).join(' ');
  if (!people || people.length === 0) return typeof item.title === 'string' ? item.title : item.id;
  if (people.length === 1) return surname(people[0]!);
  if (people.length === 2) return `${surname(people[0]!)} ${style.and} ${surname(people[1]!)}`;
  return `${surname(people[0]!)} et al.`;
}

function joinWithAnd(parts: string[], and: string): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} ${and} ${parts[parts.length - 1]}`;
}

// --- A whole document ---------------------------------------------------------------------------------------

/**
 * Every citation as written, and the list, for one document. `cited` is in reading order, which is the
 * order a numbered style numbers references in; `all` is `\nocite{*}` (every reference in the list).
 */
export function formatDocument(
  input: { style: StyleId; items: readonly CslItem[]; cited: readonly Written[]; all?: boolean },
  output: Output,
): Formatted {
  const style = STYLES[input.style];
  const missing: string[] = [];
  const session = ready(sessionFor(input.style, 'document'), style, input.items, (items) => {
    const order: string[] = [];
    for (const written of input.cited) {
      for (const key of written.keys) {
        if (items.has(key)) {
          if (!order.includes(key)) order.push(key);
        } else if (!missing.includes(key)) {
          missing.push(key);
        }
      }
    }
    if (input.all) for (const id of items.keys()) if (!order.includes(id)) order.push(id);
    return order;
  });
  const engine = writing(session, output);

  const citations = new Map<string, string>();
  for (const written of input.cited) {
    const id = writtenId(written);
    if (citations.has(id) || written.keys.some((key) => !session.items.has(key))) continue;
    const cacheKey = `${output}|${id}`;
    let text = session.made.get(cacheKey);
    if (text === undefined) {
      text = formatWritten(engine, style, session.items, written, output);
      session.made.set(cacheKey, text);
    }
    citations.set(id, text);
  }
  let list = session.lists.get(output);
  if (!list) {
    list = bibliography(engine, output);
    session.lists.set(output, list);
  }
  return { citations, list, missing };
}

/** Every reference, cited or not, as the list would print it, sorted as the list sorts (the
 * *References* window). A numbered style keeps the order given. */
export function formatReferences(styleId: StyleId, items: readonly CslItem[], output: Output): Array<{ id: string; text: string }> {
  const session = ready(sessionFor(styleId, 'all'), STYLES[styleId], items, (prepared) => [...prepared.keys()]);
  let list = session.lists.get(output);
  if (!list) {
    list = bibliography(writing(session, output), output);
    session.lists.set(output, list);
  }
  return list;
}

/** One citation, for *Cite*'s examples, made beside the *References* window's list so the document's own
 * numbering is never disturbed. `null` when a key has no reference. */
export function formatOne(styleId: StyleId, items: readonly CslItem[], written: Written, output: Output): string | null {
  const style = STYLES[styleId];
  const session = ready(sessionFor(styleId, 'all'), style, items, (prepared) => [...prepared.keys()]);
  if (written.keys.some((key) => !session.items.has(key))) return null;
  return formatWritten(writing(session, output), style, session.items, written, output);
}

function bibliography(engine: Engine, output: Output): Array<{ id: string; text: string }> {
  const made = engine.makeBibliography();
  if (!made) return [];
  const [meta, entries] = made;
  return entries.map((text, index) => ({ id: meta.entry_ids[index]![0]!, text: tidy(text.trim(), output) }));
}

/** A plain subtitle comes out of the formatter inside its bold or italic title, `\textbf{Title\textmd{: sub}}`,
 * which prints right but reads badly in the generated file: written as `\textbf{Title}: sub`. */
function tidy(text: string, output: Output): string {
  if (output !== 'latex') return text;
  return text
    .replace(/\\textbf\{([^{}]*)\\textmd\{([^{}]*)\}\}/g, '\\textbf{$1}$2')
    .replace(/\\emph\{([^{}]*)\\textup\{([^{}]*)\}\}/g, '\\emph{$1}$2');
}
