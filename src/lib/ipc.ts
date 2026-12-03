// The only file that talks to Tauri. Components import `ipc`, never `@tauri-apps/*`.
//
// Every type here mirrors a Rust struct in src-tauri/src (serde renames fields to camelCase),
// so if a shape changes on one side, change it here in the same commit.

import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import type { LineEdit } from './document';
import type { PageChange } from './page';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ask, open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';

export interface TreeNode {
  name: string;
  /** Project-relative, forward slashes. Stable key for the tree. */
  path: string;
  isDir: boolean;
  children: TreeNode[];
}

export interface ProjectInfo {
  rootDir: string;
  /** What the document is called on screen (S17.3). */
  title: string;
  rootFile: string | null;
  buildDir: string;
  tree: TreeNode[];
  /** The \input/\include/\subfile graph's nodes, root first, project-relative (S4.1). Empty
   * when there is no root file. */
  documentFiles: string[];
  /** False when at least one directive in the document could not be resolved. `shouldCompileFor`
   * (paths.ts) then treats every `.tex` file as part of the document rather than risk ignoring
   * one that actually is. */
  documentFilesComplete: boolean;
  /** Set when the project's `engine` setting could not be honoured (S9.4), as a sentence. */
  engineNotice: string | null;
  /** Set when some folders of the project could not be watched for changes other programs make (R8.7). */
  watchNotice: string | null;
  /** Whether a good build has ever kept a PDF of this document (S17.7). */
  hasPdf: boolean;
}

export interface EngineInfo {
  name: string;
  version: string;
  path: string;
}

/** One explained problem from `texlog::Diagnostic` (S2.6): sentences, never a log line. */
export interface Diagnostic {
  /** A short noun phrase naming the mistake: "Underscore used outside maths". */
  title: string;
  /** Complete sentences saying what happened and what to do. */
  explanation: string;
  /** TeX's `l.NN` claim — often approximate, sometimes absent. */
  line: number | null;
  /** The file open when this was printed (S5.6), resolved from the log's own `(`/`)` trail —
   * `null` only when nothing was open at that point. Project-relative in spelling only when the
   * log itself reported it that way; nothing here re-resolves it against the file tree yet. */
  file: string | null;
  /** Every file that was open when this was printed, outermost first; `file` is the last entry
   * (E1). Needed because a package that raises the error is the innermost file — `babel.sty` is
   * not a tab — while the author's own file sits just beneath it. `drawer.ts` picks the innermost
   * entry the project has. Empty when `file` is `null`. */
  openFiles: string[];
  severity: 'error' | 'warning';
  /** The rule that matched, or `null` when the catalog has no explanation and `explanation`
   * is a fallback that quotes TeX. */
  rule: string | null;
  /** TeX's own words, kept for the raw view and for support reports. */
  rawMessage: string;
  /** A safe, unambiguous edit (S5.5), or `null` — most rules have none. *Applying* it is
   * S6.2's job; nothing reads this field yet. */
  fix: Fix | null;
  /** The letter a `lost-letter` warning is about (S20.7): TeX names no line for it, so the editor finds
   * where it is written by the letter itself. Absent on every other diagnostic. */
  letter?: string;
}

/** One unambiguous edit from `texlog::Fix` (S5.5): a literal find/replace on the diagnosed
 * line, not a byte offset — `texlog` never reads the `.tex` source, only the log. */
export interface Fix {
  /** Shown on the button, e.g. "Escape as \_". */
  description: string;
  find: string;
  replace: string;
}

export type CompileEvent =
  | { status: 'started'; generation: number; rootFile: string }
  | { status: 'progress'; generation: number; message: string }
  | {
      status: 'finished';
      generation: number;
      success: boolean;
      pdfPath: string | null;
      logPath: string | null;
      diagnostics: Diagnostic[];
      durationMs: number;
      stderr: string;
    }
  /** S9.9: a one-chapter draft of this generation, to show until its `finished` replaces it.
   * Rust never sends one after that generation's `finished`, nor for a draft that failed. */
  | { status: 'draft'; generation: number; chapter: string; pdfPath: string; durationMs: number }
  | { status: 'failed'; generation: number; message: string; reason: FailedReason | null };

/** What the window has words of its own for (S17.14): nothing has been fetched, and there is no internet. */
export type FailedReason = 'needsInternetOnce';

/** S11.4c: what `compare_revisions` answers with at once (`src-tauri/src/latexdiff.rs`). The
 * compile itself then reports as `compile-diff` events in `CompileEvent`'s shape — only those
 * carrying the `generation` given here belong to this comparison; ignore every other one. `older`
 * and `newer` are full commit ids, always in that order, whatever order the rows were clicked. */
export type ComparisonStarted =
  /** The same pair was compared last time and its PDF is still there. */
  | { status: 'ready'; older: string; newer: string; pdfPath: string }
  | { status: 'building'; older: string; newer: string; generation: number }
  /** A newer comparison was asked for while this one was exporting: say nothing. */
  | { status: 'superseded' };

/** S12.1b: a model provider, as `abstract-tex-assistant` serialises it. */
export type AssistantProvider =
  | { kind: 'anthropic'; model: string; address: string }
  | { kind: 'openAiCompatible'; model: string; address: string };

/** S12.3b: which rewrite to ask for. */
export type AssistantAction =
  | { kind: 'tighten' }
  | { kind: 'clarify' }
  | { kind: 'matchVoice' }
  | { kind: 'translate'; language: string };

/** One change in a proposal, in UTF-16 units of the selection (what `String.slice` counts in). */
export interface AssistantHunk {
  start: number;
  end: number;
  replacement: string;
  /** Sentences saying why this change may not be accepted, or `null` if it may. */
  refusal: string[] | null;
}

export interface AssistantProposal {
  id: number;
  /** The selection as it was sent. */
  original: string;
  hunks: AssistantHunk[];
  /** Citation keys the guard held back, each once. */
  unknownKeys: string[];
}

/** What the window may know about the assistant: never the key, only whether one is saved. */
export interface AssistantStatus {
  provider: AssistantProvider | null;
  hasKey: boolean;
  /** Switched on for the open project, on this machine. */
  enabled: boolean;
  /** Each request is shown, exactly as it will be sent, and waits for a click (S13.3). */
  inspectFirst: boolean;
}

/** S13.3: one piece of text in an outgoing request, in the order the model reads it. */
export interface AssistantPayloadPart {
  role: 'system' | 'user' | 'assistant';
  text: string;
  /** A name for this block when it has one: "Your whole document". */
  label: string | null;
  /** The provider is asked to remember everything up to and including this part. */
  cached: boolean;
}

/** S13.3: everything an outgoing request carries. A credential header is named with its value
 * replaced by a phrase; the key is never here. */
export interface AssistantPayload {
  /** Host (and port) the request goes to. */
  destination: string;
  url: string;
  model: string;
  parts: AssistantPayloadPart[];
  headers: { name: string; value: string }[];
  /** The request body, byte for byte. */
  body: string;
  characters: number;
  /** A guess: a third of the characters. */
  approximateTokens: number;
  staysOnThisComputer: boolean;
}

/** S13.2: the answer to "explain this error": a remembered answer (nothing to send), or a request. */
export interface AssistantExplainPrepared {
  cachedAnswer: string | null;
  prepared: AssistantPrepared | null;
}

/** A request built and not yet sent: what `assistantPrepare` answers. */
export interface AssistantPrepared {
  id: number;
  payload: AssistantPayload;
  /** The window stops and shows it: the person asked to look first, or the whole document is in it. */
  inspectFirst: boolean;
  /** Shown although looking was switched off, because the whole document is in the request. */
  forced: boolean;
}

/** Anything the language server says without being asked (`src-tauri/src/lsp.rs`).
 *
 * `method` and `params` are LSP's own, passed through untouched: Rust owns the process and the
 * JSON-RPC correlation, TypeScript owns what a method *means* for the editor (DESIGN.md §4.1). */
export type LspEvent =
  | { kind: 'notification'; method: string; params: unknown }
  | { kind: 'request'; id: unknown; method: string; params: unknown }
  /** The server died and came back. It remembers nothing, so open documents must be re-sent. */
  | { kind: 'restarted'; restarts: number }
  | { kind: 'stopped'; message: string };

export interface FsEvent {
  /** Absolute path as the watcher saw it. */
  path: string;
  exists: boolean;
}

/** One CRDT edit from abstract-tex-reconcile: at `index` (UTF-16 units) delete, then insert. */
export interface TextOp {
  index: number;
  delete: number;
  insert: string;
}

/** Where a source line lands in the compiled PDF (S3.4), in PDF points from the page's top-left
 * corner — the same coordinate system pdf.js's viewport uses at scale 1. */
export interface SyncTexForwardResult {
  page: number;
  x: number;
  y: number;
}

/** Where a click in the PDF came from in the source (S3.5). `file` is `null` when the click
 * resolved to something outside the project (a package's own file) that has no tab to open. */
export interface SyncTexInverseResult {
  file: string | null;
  line: number;
}

/** A line of one of the document's files: 1-based, and as a buffer has it (S18.6). */
export interface Place {
  file: string;
  line: number;
  text: string;
}

/** What the part before `\begin{document}` says. `files` are those read there, the root first. */
/** A picture in the document (S19.2): what goes in `\includegraphics{…}`, whether it became a PNG, and
 * whether a file was written (`false` when one already there was used). */
/** Files over the window (S19.5): `over` while they are dragged, `drop` when let go, `leave` when taken away. */
export type FileDrop =
  | { type: 'over'; x: number; y: number }
  | { type: 'drop'; paths: string[]; x: number; y: number }
  | { type: 'leave' };

/** Where an `\includegraphics` line's file is (S19.7), and whether pdf.js draws it. */
export interface FoundPicture {
  file: string;
  kind: 'image' | 'pdf';
}

export interface PlacedPicture {
  written: string;
  converted: boolean;
  copied: boolean;
}

/** Why a picture did not come in (`figures.rs`). */
export type PictureFailure =
  | { kind: 'noDocument' | 'read' | 'write' }
  | { kind: 'kind'; extension: string }
  | { kind: 'tooLarge'; bytes: number }
  | { kind: 'other'; message: string };

export interface Settings {
  class: { name: string; options: string[]; place: Place } | null;
  usesChapters: boolean;
  files: string[];
  /** What the document itself asks for, in order. */
  packages: { name: string; options: string[]; place: Place }[];
  /** The names of those, and of what its class and its own `.sty` files load. */
  loaded: string[];
  /** Where a line goes, or `null` if no place is safe. `hyperref` has a place of its own. */
  addAt: AddAt | null;
  addHyperrefAt: AddAt | null;
  /** The main language, as `babel` or `polyglossia` call it. */
  language: string | null;
  /** The folders `\graphicspath` names, in order, as written (S19.3). */
  graphicsPaths: string[];
}

/** How one of the five things of the Page window is read (S18.17): said by a line the app understands, the
 * class's default, said by something it does not (then left alone), or not a thing the class has. */
export type Reading<T> =
  | { how: 'set'; value: T; place: Place }
  | { how: 'default'; value: T }
  | { how: 'own'; place: Place }
  | { how: 'notOffered' };

export type Letters = 'times' | 'palatino' | 'helvetica';
export type Spacing = 'single' | 'oneAndAHalf' | 'double';
export type Paper = 'a4' | 'letter';
/** In centimetres. */
export interface Margins {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The whole document's page. `null` in letters and margins: as the class has them. */
export interface Page {
  letters: Reading<Letters | null>;
  size: Reading<number>;
  spacing: Reading<Spacing>;
  paper: Reading<Paper>;
  margins: Reading<Margins | null>;
  /** Whether the app knows the class; of one it does not, all five are its own. */
  knownClass: boolean;
}

/** Why the Page window writes nothing: a line that would win over what it writes, a file it could not
 * read, or no safe place for a line. */
export type PageRefusal = { why: 'setIn'; what: Place } | { why: 'unreadable'; what: string } | { why: 'noPlace' };

export interface PagePlan {
  edits: LineEdit[];
  refused: PageRefusal | null;
}

export interface AddAt {
  place: Place;
  side: 'after' | 'before';
}

/** The project-wide bibliography index (S7.2, `src-tauri/src/bibliography.rs`): which `.bib`
 * files the document names, every entry in them, and every `\cite` key in the document's `.tex`
 * files. Rebuilt from disk whenever a `.bib` or `.tex` changes and sent whole as the
 * `bibliography:changed` event; the `.bib` files themselves stay the truth (DESIGN.md §2). */
export interface BibliographyIndex {
  /** In the order the document names them, each once. */
  files: BibFile[];
  /** File order. A key defined twice appears twice — that is a health-check finding (S8.3),
   * not something to hide here. */
  entries: BibEntrySummary[];
  /** Include-graph order, then line order. */
  citations: Citation[];
  /** Whether any `.tex` file has `\nocite{*}` — "treat every entry as cited". S8.3's never-cited
   * check reads this on the Rust side; the frontend has no reason to read it itself today, but it
   * rides along since `BibliographyIndex` is sent whole. */
  hasNociteStar: boolean;
  /** Every citation command as written, in the order a reader meets them (S21.3). */
  uses: CitationUse[];
  /** Every entry as CSL data (S21.3, `texbib::csl`), in file order: what the formatter reads. */
  csl: CslItem[];
}

/** One citation command as written: `\citep[p.~12]{silva2019}` (`bibliography::CitationUse`). */
export interface CitationUse {
  /** Without its backslash: `cite`, `citep`, `citet`, `nocite`, … */
  command: string;
  keys: string[];
  /** natbib's first of two optional texts: "see". */
  prefix: string | null;
  /** The optional text after the citation, most often a page: "p.~12". */
  suffix: string | null;
  file: string;
  /** 1-based. */
  line: number;
  /** 0-based, in UTF-16 units, as CodeMirror counts. */
  column: number;
}

/** A reference in CSL-JSON, as `texbib::csl::CslItem` writes it; read only by `src/lib/references/`. */
export interface CslItem {
  id: string;
  type: string;
  [variable: string]: unknown;
}

export interface BibFile {
  /** Project-relative, forward slashes; or the argument as written when it points outside
   * the project. */
  path: string;
  /** False when the document names a file that is not on disk (or is outside the project). */
  exists: boolean;
  entryCount: number;
  /** One sentence per item `texbib` could not parse, with the byte offset it gave up at. */
  problems: Array<{ message: string; at: number }>;
  /** Why the index lists it (S8.6): a `\bibliography`-style command inside or outside the
   * project, at that `.tex` file and line, or a linked Zotero export from `abstract-tex.toml`. */
  origin: BibOrigin;
}

export type BibOrigin =
  | { kind: 'named'; file: string; line: number }
  | { kind: 'outside'; file: string; line: number }
  | { kind: 'linked' };

/** What `\cite` completion (S7.3) shows: resolved field text, names not yet split. */
export interface BibEntrySummary {
  key: string;
  /** As written (`article`, `Article`); compare ignoring case. */
  entryType: string;
  /** `author`, else `editor`, else the same from a `crossref` parent; `null` when none. */
  author: string | null;
  /** `year`, else the year of a BibLaTeX `date`, else inherited; `null` when none. */
  year: string | null;
  title: string | null;
  /** Project-relative path of the `.bib` the entry is in. */
  file: string;
  /** The whole entry's span in that file, in *bytes* — not UTF-16 units. Convert before
   * handing it to CodeMirror. */
  span: { start: number; end: number };
}

/** One key inside one `\cite{...}`. */
export interface Citation {
  key: string;
  /** Project-relative path of the `.tex` file. */
  file: string;
  /** 1-based line of the `\cite` command. */
  line: number;
}

/** How much the author should care about a health `Finding` — the same two words
 * `Diagnostic['severity']` uses, kept as its own type because a bibliography finding is not a
 * compile diagnostic. */
export type HealthSeverity = 'error' | 'warning';

/** Where a `Finding` points: a line in a `.tex` file, a `.bib` entry's byte span, or a file that
 * is not on disk (S8.6: a linked export not yet written) — nothing to open, but still a path the
 * panel can group by. */
export type Jump =
  | { kind: 'texLine'; file: string; line: number }
  | { kind: 'bibEntry'; file: string; span: { start: number; end: number } }
  | { kind: 'missingFile'; file: string };

/** One bibliography health-check result (S8.3, DESIGN.md §5.4): a sentence, a severity, and a
 * place to click, never a raw anything (DESIGN.md §2 rule 3). `rule` is one of
 * `'missing-bib-file' | 'linked-not-named' | 'undefined-citation' | 'citation-case' | 'never-cited' |
 * 'duplicate-doi' | 'missing-field' | 'page-range-dash'`,
 * left as `string` here since nothing on this side branches on it beyond display. */
export interface Finding {
  rule: string;
  severity: HealthSeverity;
  message: string;
  jump: Jump;
  /** S8.8: a one-click edit to the `texLine` the jump names, the same shape a compile
   * diagnostic's fix has. Only the linked-but-not-named finding offers one today. */
  fix: Fix | null;
}

/** Which acquisition source (S7.4/S7.5) a pasted string was recognised as. */
export type PasteKind = 'doi' | 'arxiv' | 'isbn';

/** What paste-to-cite (S7.6) resolved a paste to. */
export interface PasteCiteResult {
  /** The citation key to insert as `\cite{key}` — either reused or freshly generated. */
  key: string;
  /** `false` when `key` already named an entry in the bibliography (nothing was written);
   * `true` when a new entry was appended. */
  created: boolean;
  /** The `.bib` made for a document that had none (S18.13): the document does not name it yet. */
  bibMade: string | null;
}

/** Whether Zotero, with the Better BibTeX plugin, answers on `127.0.0.1:23119` (S8.1,
 * `crates/texbib/src/acquire/zotero.rs`). `'not_running'` also covers "Zotero is not
 * installed" — this app cannot and does not try to tell the two apart. */
export type ZoteroStatus = 'not_running' | 'no_better_bibtex' | 'ready';

/** One Zotero library ("group" — the personal library is one too), with its collection tree
 * (S8.2). Mirrors `texbib::acquire::zotero::Library`. */
export interface ZoteroLibrary {
  id: number;
  name: string;
  collections: ZoteroCollection[];
}

/** One collection inside a library. `path` is what `linkZoteroCollection`'s `collectionPath`
 * argument wants, verbatim. */
export interface ZoteroCollection {
  name: string;
  path: string;
  children: ZoteroCollection[];
}

/** S10.2a's row letters, as `abstract_tex_git::ChangeKind` serialises them. */
export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

/** One row of the Changes, Staged Changes or Merge Changes list (`abstract_tex_git::FileChange`). */
export interface FileChange {
  /** Project-relative, forward slashes. */
  path: string;
  /** Where Git thinks it came from, when it detected a rename. `null` otherwise. */
  renamedFrom: string | null;
  kind: ChangeKind;
}

/** One candidate for the "track with Git LFS" banner (`abstract_tex_git::LargeFile`, S11.3c). */
export interface LargeFile {
  path: string;
  sizeBytes: number;
}

/** What has changed, in the three lists the Source Control view draws (`abstract_tex_git::Status`).
 *
 * Three lists and not one with a flag per row: a file staged and then edited again is in `staged`
 * **and** in `unstaged`, with a different letter in each. */
export interface GitStatus {
  staged: FileChange[];
  unstaged: FileChange[];
  conflicted: FileChange[];
}

/** One row of the Graph section (`abstract_tex_git::CommitRow`). */
export interface CommitRow {
  id: string;
  /** The first seven characters, the length `git log --oneline` shows. */
  shortId: string;
  /** The message's first line, which is all a one-line row can show. */
  summary: string;
  author: string;
  /** Seconds since the Unix epoch, UTC. Rust deliberately does not format it: a library that
   * guessed at a locale would be guessing for every caller. */
  time: number;
  /** The branch, remote and tag names pointing at exactly this commit. Never S10.1's snapshot
   * ref — a hidden ref that showed up as a tag would not be hidden. */
  tags: string[];
  /** Words of prose this commit added against its first parent, negative when it cut more than
   * it wrote (S10.3c). `.tex` files only, counted by `texwords`. */
  wordDelta: number;
}

/** Which branch the project is on and how far it has drifted (`abstract_tex_git::BranchState`). */
export interface BranchState {
  /** `null` on a detached `HEAD`. */
  name: string | null;
  /** `[ahead, behind]` against the upstream, or `null` when there is no upstream at all —
   * which is *not* `[0, 0]`: "no remote yet" and "nothing to sync" are different sentences. */
  aheadBehind: [number, number] | null;
  /** True before the first commit, when `HEAD` names a branch no commit has created yet. */
  unborn: boolean;
  /** The commit `HEAD` points at, `null` on an unborn branch. The frontend compares it with the
   * id the graph was built from: a page of the graph carries a word count per row and costs
   * ~100 ms to build, so it is re-read when the *history* moved and not when a file changed. */
  head: string | null;
}

/** One local branch, for the picker (`abstract_tex_git::BranchRow`, B4). */
export interface BranchRow {
  name: string;
  /** Whether this is the branch the project is on. */
  current: boolean;
}

/** What making a folder a repository did (`abstract_tex_git::Initialised`). */
export interface Initialised {
  /** The first commit's id, or `null` when Git does not know who the author is yet. */
  firstCommit: string | null;
  /** True when there is no commit *because* of that — the repository, the `.gitignore` and a
   * fully staged tree all exist, and the author's own first commit is one `git config` away. */
  needsIdentity: boolean;
}

/** What to make on GitHub (`abstract_tex_github::NewRepository`'s visibility half).
 *
 * `public` cannot be asked for without `confirmed`, which is the answer to `confirmPublicRemote`
 * below — the Rust side refuses a `public` with `confirmed: false`, so "private by default" is a
 * property of the code rather than of this panel. */
export type Visibility = { kind: 'private' } | { kind: 'public'; confirmed: boolean };

/** The two texts a Changes row's side-by-side view compares (`abstract_tex_git::DiffSides`), S11.7. */
export interface DiffSides {
  before: string;
  after: string;
}

/** A crash report from an earlier run (`crate::crash::PendingReport`), S16.3. */
export interface CrashReport {
  id: string;
  /** The whole report, exactly what would go into the issue. */
  text: string;
  /** A new-issue address with the report filled in; opening it submits nothing. */
  issueUrl: string;
}

/** One comment (`crate::comments::CommentRow`), S14.3b. Positions are UTF-16 units, as CodeMirror counts. */
export interface CommentRow {
  id: string;
  file: string;
  author: string;
  body: string;
  /** The words the comment was attached to, kept so an orphaned comment can still say what it was about. */
  quote: string;
  /** Seconds since the Unix epoch. */
  created: number;
  resolved: boolean;
  state: 'anchored' | 'orphaned' | 'fileMissing';
  /** Offsets into the file on disk; null unless `state` is `anchored`. */
  from: number | null;
  to: number | null;
}

/** One snapshot of the project (`abstract_tex_snapshot::SnapshotRow`), S11.6. */
export interface SnapshotRow {
  id: string;
  /** The first seven characters of the id. */
  shortId: string;
  /** Seconds since the Unix epoch, UTC. */
  time: number;
  /** Words of prose in that version's `.tex` files. */
  words: number;
}

/** A repository as GitHub made it (`abstract_tex_github::Repository`). */
export interface GitHubRepository {
  /** `ada/thesis` — what the panel shows. */
  fullName: string;
  /** The `https://` URL now set as the local repository's `origin`. */
  cloneUrl: string;
  htmlUrl: string;
  /** Read back from GitHub's answer rather than assumed from the request. */
  private: boolean;
}

/** What was chosen on the Open page (`abstract_tex::start::Choice`). */
export type Choice =
  | { kind: 'document'; folder: string; file: string | null }
  | { kind: 'crowdedFolder'; place: string[] }
  | { kind: 'strayFile'; file: string; place: string[]; others: number }
  | { kind: 'noTex'; folder: string }
  | { kind: 'zip'; file: string }
  | { kind: 'word' | 'pdf' | 'otherArchive' | 'otherFile' | 'gone' };

/** What became of a zip (`abstract_tex::start::Unpacked`). `name` is the file it is about, if any. */
export type Unpacked =
  | { kind: 'unpacked'; folder: string }
  | { kind: 'refused'; why: UnpackRefusal; name: string }
  | { kind: 'stopped' };

/** Why a zip was refused (`abstract_tex::start::WhyRefused`). */
export type UnpackRefusal =
  | 'notAZip' | 'locked' | 'unsupported' | 'tooMany' | 'tooBig' | 'unsafeName' | 'sameName' | 'noTex' | 'io';

/** A PDF that was saved (`abstract_tex::finished_pdf::SavedPdf`). */
export interface SavedPdf {
  name: string;
  place: string[];
  /** Whether it has the newest text, or is the last one that could be made. */
  isNewest: boolean;
}

/** What became of saving the PDF (`abstract_tex::finished_pdf::PdfSaving`). */
export type PdfSaving =
  | ({ kind: 'saved' } & SavedPdf)
  /** The document builds, but the PDF that is kept of it is gone: another build makes it. */
  | { kind: 'notKept' }
  | { kind: 'noPdf' };

/** The text sizes on offer, in percent (`abstract_tex::preferences::TEXT_SIZES`). */
export type TextSize = 100 | 115 | 130 | 150 | 175 | 200;
export type Colours = 'match' | 'light' | 'dark' | 'contrast-light' | 'contrast-dark';

/** What the person chose for the app on this computer (S17.6, `abstract_tex::start::PreferencesView`). */
/** The letters prose is written in (S18.9). */
export type Writing = 'reading' | 'typewriter';

export interface Preferences {
  /** Where new documents are kept: its address, and the names a person reads. */
  place: { path: string; parts: string[] };
  author: string;
  textSize: TextSize;
  colours: Colours;
  toolbar: boolean;
  /** The small pictures under each `\includegraphics` line (S19.8). */
  pictures: boolean;
  writing: Writing;
}

/** One starter template as the New page draws it (`abstract_tex::templates::TemplateInfo`). */
export interface TemplateInfo {
  id: string;
  name: string;
  /** `essay`, `cv`, … — the filter's vocabulary. */
  category: string;
  description: string;
  /** A `data:image/png` URL, so showing it needs no file path. */
  previewUrl: string;
  /** What the form asks, in order. */
  fields: Array<{ id: string; label: string; example: string }>;
}

/** Whose GitHub account this machine is signed in to (`abstract_tex_github::Account`). */
export interface GitHubAccount {
  /** The `@handle`. The only field of `GET /user` this app has any use for. */
  login: string;
}

/** The `github:sign-in` event (S10.4b, `src-tauri/src/github.rs`'s `SignInEvent`).
 *
 * Note what is not in here: a token. The webview is told the code to type, where to type it,
 * and afterwards a name — a token in a webview is a token in every devtools log. */
export type SignInEvent =
  | { stage: 'code'; userCode: string; verificationUri: string; expiresInSeconds: number }
  | { stage: 'signedIn'; login: string }
  /** `cancelled` when the person stopped it themselves, which the panel puts away quietly
   * rather than showing as a failure. */
  | { stage: 'failed'; message: string; cancelled: boolean };

/** What a suggested commit message is built from (`abstract_tex_git::ProseSummary`) — numbers and
 * section names, never the sentence: phrasing belongs where the person reads it (`git.svelte.ts`). */
export interface ProseSummary {
  /** Words of prose in the changed `.tex` files, as `HEAD` has them. */
  wordsBefore: number;
  /** The same files, as the working tree has them. */
  wordsAfter: number;
  /** Titles of the sections a changed line falls in, in the order met, without repeats. */
  sections: string[];
  /** The `.tex` files involved. */
  paths: string[];
  /** Those of them Git has never seen, so the message can say *Added* rather than *Revised*. */
  addedPaths: string[];
}

/** Which of the two things a discard did (`abstract_tex_git::Discarded`) — what the notice
 * afterwards reports, since an untracked file is *deleted* and a tracked one is restored. */
export type Discarded = 'restored' | 'deleted';

/** What `git_sync` decided (`abstract_tex_git::SyncOutcome`), S11.1b — the one-verb path's own
 * answer, which `git.svelte.ts`'s `syncOutcomeSentence` turns into the words under the button. */
/** A document's comments, and whether they are kept on this computer only (S18.15). */
export interface CommentList {
  rows: CommentRow[];
  keptHere: boolean;
}

/** What `comments_sync` did: `received` means the list should be read again. */
export interface CommentsSync {
  received: boolean;
  sent: boolean;
}

export type SyncOutcome =
  | { kind: 'upToDate' }
  | { kind: 'pushed'; ahead: number }
  | { kind: 'fastForwarded'; behind: number }
  /** S11.2a: both sides had moved; the two were combined cleanly and pushed. */
  | { kind: 'merged' }
  /** S11.2a: both sides had moved and some file could not be combined; its markers are in the
   * working tree and Source Control lists it as conflicted. */
  | { kind: 'conflicted' };

/** One document of the start screen's list (S17.3). */
export interface RecentDocument {
  folder: string;
  rootFile: string;
  title: string;
  /** Where it is kept, from the home folder down. Empty: in the home folder itself. */
  place: string[];
  /** Seconds since 1970. */
  usedAt: number;
  /** The address of a picture of its first page, if there is one. */
  picture: string | null;
}

/** Words and characters of prose (S20.5c). A run of spaces between words is one space. */
export interface TextCount {
  words: number;
  charactersWithSpaces: number;
  charactersWithoutSpaces: number;
}

/** One line of the word count's list: a chapter, or a part or section, whichever is the document's
 * highest level. `title` is `null` for the words before the first heading. */
export interface ChapterCount {
  title: string | null;
  words: number;
}

export interface DocumentCount {
  total: TextCount;
  chapters: ChapterCount[];
  /** Files an `\input` or `\include` names that could not be read. */
  notRead: string[];
  /** Lines that bring in a file the count could not follow (`\import{…}{…}`), as written. */
  notFollowed: string[];
  /** `false` when there is no main file and only the open file was counted. */
  wholeDocument: boolean;
}

export const ipc = {
  /** What the window is called, in its title bar and in the list of windows (S17.5). */
  setWindowTitle: (title: string) => getCurrentWindow().setTitle(title),

  initialProject: () => invoke<string | null>('initial_project'),
  engineInfo: () => invoke<EngineInfo | null>('engine_info'),
  openProject: (path: string) => invoke<ProjectInfo>('open_project', { path }),
  /** S17.2: stop the opening that is being read. `false` when it is too late, or there is none. */
  stopOpening: () => invoke<boolean>('stop_opening'),
  /** S17.3: the documents used last, newest first. */
  recentDocuments: async () => {
    const rows = await invoke<RecentDocument[]>('recent_documents');
    // A picture is replaced under the same name, and the webview remembers what it has shown.
    const asked = Date.now();
    return rows.map((row) => ({ ...row, picture: row.picture && `${convertFileSrc(row.picture)}?v=${asked}` }));
  },
  /** Keep a picture of the first page of a document on the list; `pngBase64` is the PNG itself. */
  savePagePicture: (folder: string, pngBase64: string) => invoke<void>('save_page_picture', { folder, pngBase64 }),
  /** Answers within 2 seconds, whatever the drive does. */
  recentIsHere: (folder: string) => invoke<boolean>('recent_is_here', { folder }),
  recentMoved: (from: string, to: string) => invoke<void>('recent_moved', { from, to }),
  forgetRecent: (folder: string) => invoke<void>('forget_recent', { folder }),
  clearRecents: () => invoke<void>('clear_recents'),
  showRecentInFolder: (folder: string) => invoke<void>('show_recent_in_folder', { folder }),
  /** The open document's title as its main file has it now; also records it. */
  documentTitle: () => invoke<string>('document_title'),
  refreshTree: () => invoke<ProjectInfo>('refresh_tree'),
  readFile: (path: string) => invoke<string>('read_file', { path }),
  writeFile: (path: string, contents: string) => invoke<void>('write_file', { path, contents }),
  createFile: (path: string) => invoke<ProjectInfo>('create_file', { path }),
  setRootFile: (path: string) => invoke<ProjectInfo>('set_root_file', { path }),
  /** `file` is the one being edited: when it belongs to a chapter, that chapter is drafted too. */
  compile: (file: string | null) => invoke<number>('compile', { file }),
  cancelCompile: () => invoke<void>('cancel_compile'),
  /** S9.8: whether this machine lets the open project's builds run programs (shell escape). */
  shellEscapeAllowed: () => invoke<boolean>('shell_escape_allowed'),
  /** Record the person's yes, for the open project's folder, on this machine only. Only ever
   * called after `confirmShellEscape` came back `true`. */
  allowShellEscape: () => invoke<void>('allow_shell_escape'),
  disallowShellEscape: () => invoke<void>('disallow_shell_escape'),
  readLog: () => invoke<string>('read_log'),
  diffOps: (oldText: string, newText: string) => invoke<TextOp[]>('diff_ops', { old: oldText, new: newText }),

  /** Forward search: a source line to a spot in the last build's PDF (S3.4). Rejects with a
   * sentence — no build yet, or nothing typeset for that line — rather than an engine detail.
   * `draft`: search the draft's SyncTeX, because the PDF on screen is the draft (S9.9). */
  synctexForward: (file: string, line: number, draft: boolean) =>
    invoke<SyncTexForwardResult>('synctex_forward', { query: { file, line, draft } }),
  /** Every printed line each source line lands on, in their order (S21.11): where the purple marks are looked for.
   * A line that prints nothing has none. */
  synctexPlaces: (lines: { file: string; line: number }[], draft: boolean) =>
    invoke<SyncTexForwardResult[][]>('synctex_places', { lines, draft }),
  /** Inverse search: a click in the PDF to a source line (S3.5). */
  synctexInverse: (page: number, x: number, y: number, draft: boolean) =>
    invoke<SyncTexInverseResult>('synctex_inverse', { query: { page, x, y, draft } }),

  /** Start TexLab for the open project; resolves to its capabilities. Rejects with a sentence
   * if the binary is missing — the editor keeps working without it. */
  lspStart: () => invoke<Record<string, unknown>>('lsp_start'),
  /** Ask the server something and wait for its answer. */
  lspRequest: <T = unknown>(method: string, params: unknown) => invoke<T>('lsp_request', { method, params }),
  /** Tell the server something. Returns once handed to the bridge, not once the server read it. */
  lspNotify: (method: string, params: unknown) => invoke<void>('lsp_notify', { method, params }),
  /** Answer a request the server made of us, quoting the id from its `lsp` event. */
  lspRespond: (id: unknown, result: unknown) => invoke<void>('lsp_respond', { id, result }),

  /** S19.2: a chosen or dropped picture, copied into the document (or used where it is, when it is there
   * already). Rejects with a `PictureFailure`. */
  placePictureFile: (path: string) => invoke<PlacedPicture>('place_picture_file', { path }),
  /** S19.2: a pasted picture's bytes, sent raw; its name, if any, percent-encoded in a header. */
  placePictureBytes: (bytes: Uint8Array, name: string | null) =>
    invoke<PlacedPicture>('place_picture_bytes', bytes, { headers: { 'x-picture-name': name ? encodeURIComponent(name) : '' } }),

  /** S19.4: the clipboard's picture, read by Rust (WebKitGTK gives the page none); `null` when the clipboard
   * holds text or no picture. */
  placeClipboardPicture: () => invoke<PlacedPicture | null>('place_clipboard_picture'),

  /** S19.7: the file `\includegraphics{written}` shows, found as the engine finds it; `null` when it is not there. */
  findPicture: (written: string) => invoke<FoundPicture | null>('find_picture', { written }),
  /** S19.7: a found picture made at most 200 pixels tall, as raw PNG bytes. Rejects with a `PictureFailure`. */
  pictureThumbnail: (file: string) => invoke<ArrayBuffer>('picture_thumbnail', { file }),
  /** S19.7: a found PDF picture's bytes, for pdf.js; rejects with `tooLarge` over 20 MB. */
  picturePdf: (file: string) => invoke<ArrayBuffer>('picture_pdf', { file }),

  /** As they are on disk; `null` with no main file. */
  documentSettings: () => invoke<Settings | null>('document_settings'),
  /** The page the settings on disk say (S18.17), or `null` when the folder has no main file. */
  documentPage: () => invoke<Page | null>('document_page'),
  /** The edits that make the page what was chosen, tried on a copy first; or why none can be (S18.18). */
  planPage: (change: PageChange) => invoke<PagePlan | null>('page_plan', { change }),
  /** The bibliography index, built fresh from disk (S7.2). Empty when there is no root file. */
  bibliographyIndex: () => invoke<BibliographyIndex>('bibliography_index'),
  /** The five bibliography health checks (S8.3), built fresh from disk. Empty when there is no
   * root file. A second read of the same files `bibliographyIndex` reads, not derived from its
   * result — call after a `bibliography:changed` event, not instead of listening for one. */
  bibliographyHealth: () => invoke<Finding[]>('bibliography_health'),
  /** Write the generated references file (S21.6), `abstract-references.tex` beside the main file, when `text`
   * is not what it already holds. True when it wrote, which is when a build should follow. */
  writeReferencesFile: (text: string) => invoke<boolean>('write_references_file', { text }),
  /** The document's reference style from `abstract-tex.toml` (S21.7); `null` when the author has not been asked. */
  referencesStyle: () => invoke<'abnt' | 'apa' | 'ieee' | 'own' | null>('references_style'),
  /** Keep the document's reference style in `abstract-tex.toml` (S21.7). */
  setReferencesStyle: (style: 'abnt' | 'apa' | 'ieee' | 'own') => invoke<void>('set_references_style', { style }),

  /** The document's words and characters, and its words under each chapter, from the files on disk
   * (S20.5c). With no main file, `openFile` (project-relative) is counted alone. */
  documentWordCount: (openFile: string | null) => invoke<DocumentCount>('document_word_count', { openFile }),
  /** A selection's words and characters, counted as the document's are. */
  countWords: (text: string) => invoke<TextCount>('count_words', { text }),

  /** Which of `doi` / `arxiv` / `isbn` a pasted string looks like, or `null` for plain text —
   * S7.6's paste-to-cite, checked before offering "Cite" so a normal paste is never delayed by a
   * network round trip. */
  identifyPaste: (pasted: string) => invoke<PasteKind | null>('identify_paste', { pasted }),
  /** Fetch the identified entry, deduplicate against the project's bibliography, and — on a
   * miss — append a new entry to the first `.bib` file the document names. Rejects with a
   * sentence: no network, nothing found for the identifier, or no `.bib` file to append to. */
  pasteCite: (pasted: string, createBib = false) => invoke<PasteCiteResult>('paste_cite', { pasted, createBib }),
  /** *Find by DOI…* (S21.10): look `identifier` up and add what is found under `key`, the key a citation names
   * already. `existing` is the key of a reference the document has for it already, which was not added again. */
  addReferenceWithKey: (identifier: string, key: string) =>
    invoke<{ existing: string | null; bibMade: string | null }>('add_reference_with_key', { identifier, key }),

  /** Probe once for a running Zotero + Better BibTeX (S8.1). Not polled automatically — call
   * this when the author opens whatever UI offers linking a collection (S8.2). */
  detectZotero: () => invoke<ZoteroStatus>('detect_zotero'),

  /** Every library and collection Zotero currently has (S8.2), for the "pick a collection" UI.
   * Rejects with a sentence if Zotero/Better BibTeX is not reachable. */
  listZoteroLibraries: () => invoke<ZoteroLibrary[]>('list_zotero_libraries'),
  /** Link a collection (S8.2): `outputPath` is project-relative, where the auto-exported `.bib`
   * should live; Better BibTeX keeps it current from then on, and this app only ever reads it. */
  linkZoteroCollection: (collectionPath: string, outputPath: string) =>
    invoke<void>('link_zotero_collection', { collectionPath, outputPath }),
  /** Unlink (S8.7): drop `path` from `abstract-tex.toml`'s linked `.bib` files. Leaves the file on
   * disk and Zotero untouched, so it works with Zotero closed. */
  unlinkBibFile: (path: string) => invoke<void>('unlink_bib_file', { path }),

  /** Native folder picker. Resolves to null if the user cancels. */
  pickFolder: async (title: string): Promise<string | null> => {
    const chosen = await openDialog({ directory: true, multiple: false, title });
    return typeof chosen === 'string' ? chosen : null;
  },

  /** S17.8: a document's file. Every file can be shown, so that someone who picks a Word file hears why
   * it cannot be opened instead of not finding it. `null` if cancelled. */
  pickFile: async (title: string, documents: string, everyFile: string): Promise<string | null> => {
    const filters = [
      { name: documents, extensions: ['tex', 'zip'] },
      { name: everyFile, extensions: ['*'] },
    ];
    const chosen = await openDialog({ multiple: false, title, filters });
    return typeof chosen === 'string' ? chosen : null;
  },

  /** S19.3: pictures to put in, several at once. The kinds the engines read, and those made PNG on the way
   * in; every file can be shown too, so that one of another kind is said, not unfindable. `null` if cancelled. */
  pickPictures: async (title: string, pictures: string, everyFile: string): Promise<string[] | null> => {
    const filters = [
      { name: pictures, extensions: ['png', 'jpg', 'jpeg', 'pdf', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'PNG', 'JPG', 'JPEG', 'PDF'] },
      { name: everyFile, extensions: ['*'] },
    ];
    const chosen = await openDialog({ multiple: true, title, filters });
    if (chosen === null) return null;
    const paths = Array.isArray(chosen) ? chosen : [chosen];
    return paths.length > 0 ? paths : null;
  },

  /** S11.5b: the folder a clone goes *into*; the clone makes its own folder inside it. Resolves to
   * null if the author cancels. */
  pickParentFolder: async (title = 'Choose where to put the document'): Promise<string | null> => {
    const chosen = await openDialog({ directory: true, multiple: false, title });
    return typeof chosen === 'string' ? chosen : null;
  },

  /** S11.4d: native *Save as…* for a PDF (design interview A9). Resolves to null if the author
   * cancels. */
  pickSavePath: async (title: string, suggestedPath: string): Promise<string | null> => {
    const chosen = await saveDialog({
      title,
      defaultPath: suggestedPath,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    return typeof chosen === 'string' ? chosen : null;
  },

  /** S9.8: ask, in a native dialog, before letting a folder's documents run programs. Says
   * plainly what is being allowed; the default button is the safe one. */
  confirmShellEscape: (folder: string): Promise<boolean> =>
    ask(
      `Documents in this folder will be able to run any program on this computer while the PDF is made. ` +
        `That is what minted needs to colour code, and it is also how a document could do harm.\n\n` +
        `Allow it only for documents you trust. It is remembered for this folder on this computer, ` +
        `and never stored with the document.\n\n${folder}`,
      { title: 'Allow shell escape for this folder?', kind: 'warning', okLabel: 'Allow', cancelLabel: 'Not now' },
    ),

  /** S10.3a: what has changed in the project's repository. `null` — not an error — when the
   * project is not inside a Git repository at all, which the view says in one sentence. */
  gitStatus: () => invoke<GitStatus | null>('git_status'),
  /** Add one path to the index, or record its deletion there. */
  gitStage: (path: string) => invoke<void>('git_stage', { path }),
  /** Put the index entry back to what `HEAD` has, leaving the file on disk alone. */
  gitUnstage: (path: string) => invoke<void>('git_unstage', { path }),
  /** Throw away the working-tree changes to one path. Only ever called after `confirmDiscard`
   * came back `true`; the answer says which of the two things actually happened. */
  gitDiscard: (path: string) => invoke<Discarded>('git_discard', { path }),

  /** S10.3b: which branch, and how far ahead of or behind its upstream. `null` when the project
   * is not inside a Git repository, like `gitStatus`. */
  gitBranch: () => invoke<BranchState | null>('git_branch'),
  /** B4: every local branch, the current one first. */
  gitBranches: () => invoke<BranchRow[]>('git_branches'),
  /** B4: start a branch at the current commit and switch to it. Refusals are sentences. */
  gitCreateBranch: (name: string) => invoke<void>('git_create_branch', { name }),
  /** B4: switch to a local branch, rewriting the files on disk. Refuses while tracked files have
   * uncommitted changes. */
  gitSwitchBranch: (name: string) => invoke<void>('git_switch_branch', { name }),
  /** A11: give a commit a name the Graph shows beside it. Local only: `sync` does not carry tags. */
  gitCreateTag: (commit: string, name: string) => invoke<void>('git_create_tag', { commit, name }),
  /** One page of the history for the Graph section. Empty on a repository with no commits. */
  gitLog: (skip: number, limit: number) => invoke<CommitRow[]>('git_log', { skip, limit }),
  /** Commit whatever is staged; resolves to the new commit's id. Rejects with the sentence for
   * whichever of the three refusals applies — no message, nothing staged, no Git identity. */
  gitCommit: (message: string) => invoke<string>('git_commit', { message }),
  /** S15.2: stage one file and commit it alone; refuses if other files are staged. */
  gitCommitFile: (path: string, message: string) => invoke<string>('git_commit_file', { path, message }),
  /** S11.1c: replace `HEAD` with a new commit carrying `message` and whatever is staged — the
   * Commit dropdown's *Amend*. Rejects with the same sentence a plain commit would for an empty
   * message; unlike a plain commit, nothing staged is not itself a refusal. */
  gitAmend: (message: string) => invoke<string>('git_amend', { message }),

  /** S10.3c: what changed since the last commit, in words and section names. `null` when the
   * project is not inside a Git repository. */
  gitProseSummary: () => invoke<ProseSummary | null>('git_prose_summary'),

  /** S10.5a: make the open project a Git repository — `init`, a `.gitignore`, a first commit.
   * Rejects with a sentence naming the repository when the folder is already inside one. */
  gitInitialise: () => invoke<Initialised>('git_initialise'),
  /** Whether `.abstract-tex/` is already ignored here. `null` when there is no repository. */
  gitOurFolderIsIgnored: () => invoke<boolean | null>('git_our_folder_is_ignored'),
  /** Add our lines to the repository's `.gitignore`. Only called after the author said yes. */
  gitIgnoreOurFolder: () => invoke<void>('git_ignore_our_folder'),

  /** S10.4b: whose GitHub account this machine is signed in to, or `null`. A token GitHub no
   * longer accepts is forgotten rather than reported, so this answers `null` for it too. */
  /** S12.1b: the assistant's settings for this machine and the open project. Never the key. */
  /** `includeKey`: whether to ask the OS keychain if a key is saved even for a project the assistant is
   * off for. Only the settings view needs that; opening a project must not (it can prompt for a password). */
  assistantStatus: (includeKey: boolean) => invoke<AssistantStatus>('assistant_status', { includeKey }),
  /** Choose a provider and, if `key` is given, keep it in the OS keychain. Rejects with a sentence
   * for an address the assistant cannot use. The key goes in and never comes back out. */
  assistantSaveProvider: (provider: AssistantProvider, key: string | null) =>
    invoke<void>('assistant_save_provider', { provider, key }),
  assistantClearKey: () => invoke<void>('assistant_clear_key'),
  /** Switch the assistant on or off for the open project, on this machine only. */
  assistantSetEnabled: (enabled: boolean) => invoke<void>('assistant_set_enabled', { enabled }),
  /** S13.3: show or stop showing each request before it is sent. Per machine. */
  assistantSetInspectFirst: (inspectFirst: boolean) =>
    invoke<void>('assistant_set_inspect_first', { inspectFirst }),
  /** S13.3: build the request for rewriting `selection` and answer with exactly what it carries.
   * Sends nothing; rejects with a sentence if the assistant is not set up and on for this project. */
  assistantPrepare: (action: AssistantAction, selection: string) =>
    invoke<AssistantPrepared>('assistant_prepare', { action, selection }),
  /** S13.2: build the request that would explain a compile error no rule recognised, from that
   * error's own log lines. Sends nothing; answers from memory when it has met the problem before. */
  assistantPrepareExplain: (rawMessage: string) =>
    invoke<AssistantExplainPrepared>('assistant_prepare_explain', { rawMessage }),
  /** S13.2: send the prepared explanation request, once; answers with the model's words. */
  assistantSendExplain: (id: number) => invoke<string>('assistant_send_explain', { id }),
  /** S12.3b: send the prepared request, once. The one call that sends text out of the machine. */
  assistantSend: (id: number) => invoke<AssistantProposal>('assistant_send', { id }),
  /** Forget a prepared request that was looked at and not sent. */
  assistantCancelPrepared: (id: number) => invoke<void>('assistant_cancel_prepared', { id }),
  /** The selection's new text for exactly the hunks in `accepted`, produced and guard-checked in
   * Rust. Rejects with the guard's sentences if the text would hold a citation the .bib lacks. */
  assistantApply: (id: number, accepted: boolean[]) => invoke<string>('assistant_apply', { id, accepted }),
  assistantDiscard: (id: number) => invoke<void>('assistant_discard', { id }),
  /** The only request the assistant's settings make: a few tokens to the chosen provider, on a click. */
  assistantTest: () => invoke<string>('assistant_test'),
  githubAccount: () => invoke<GitHubAccount | null>('github_account'),
  /** Start the device flow. Resolves once GitHub has issued a code — everything after that
   * arrives as `github:sign-in` events, because the middle of it happens in a browser. */
  githubSignIn: () => invoke<void>('github_sign_in'),
  /** Stop waiting. Not an error when nothing is waiting. */
  githubCancelSignIn: () => invoke<void>('github_cancel_sign_in'),
  /** Forget the token, so the next start is signed out. */
  githubSignOut: () => invoke<void>('github_sign_out'),

  /** S10.5b: create a repository on GitHub for this project and set it as `origin`. Nothing is
   * pushed — `Sync` is a later loop. Rejects with a sentence: signed out, a name GitHub will not
   * take, or a public repository whose confirmation was not answered. */
  githubCreateRepository: (name: string, visibility: Visibility, description: string | null) =>
    invoke<GitHubRepository>('github_create_repository', { name, visibility, description }),
  /** S11.5b: the repositories the signed-in account can clone, most recently pushed first. Rejects
   * with a sentence when nobody is signed in or GitHub no longer accepts the sign-in. */
  githubListRepositories: () => invoke<GitHubRepository[]>('github_list_repositories'),
  /** S11.5b: clone `url` into a new folder inside `parentDir` — named `folderName`, or after the
   * repository when that is `null` — and answer with the folder to open. Rejects with a sentence
   * and leaves nothing on disk. */
  gitClone: (url: string, parentDir: string, folderName: string | null) =>
    invoke<string>('git_clone', { url, parentDir, folderName }),
  /** S17.7: where the dialog that saves the PDF starts. */
  suggestedPdfPath: () => invoke<string>('suggested_pdf_path'),
  /** Save the open document's newest PDF, once build `generation` has ended. */
  savePdf: (destination: string, generation: number, isRetry: boolean) =>
    invoke<PdfSaving>('save_pdf', { destination, generation, isRetry }),
  openSavedPdf: () => invoke<void>('open_saved_pdf'),
  showSavedPdf: () => invoke<void>('show_saved_pdf'),
  /** S17.8: what a chosen file or folder is, and what it needs. */
  inspectChoice: (path: string) => invoke<Choice>('inspect_choice', { path }),
  copyStray: (file: string) => invoke<string>('copy_stray', { file }),
  unpackZip: (path: string) => invoke<Unpacked>('unpack_zip', { path }),
  applyTextSize: (size: TextSize) => invoke<void>('apply_text_size', { size }),
  preferences: () => invoke<Preferences>('preferences'),
  /** Change what is given and leave the rest; answers with all of them. */
  setPreferences: (change: Partial<Omit<Preferences, 'place'> & { place: string }>) =>
    invoke<Preferences>('set_preferences', { change }),
  /** S11.11: the starter templates, for the New page. */
  templateList: () => invoke<TemplateInfo[]>('template_list'),
  /** S11.11: make a project from template `templateId` inside `parentDir`, in a folder named after
   * `fields.title`, and answer with that folder. Rejects with a sentence — a taken name included —
   * and writes nothing. */
  templateCreate: (templateId: string, parentDir: string, fields: Record<string, string>) =>
    invoke<string>('template_create', { templateId, parentDir, fields }),
  /** S11.7: the two sides of a row's diff. `staged` false: the index against the working tree (what
   * *Stage* would add); true: `HEAD` against the index (what the next commit would hold). */
  gitDiffSides: (path: string, staged: boolean) => invoke<DiffSides>('git_diff_sides', { path, staged }),
  /** S16.3: the newest crash report not yet dealt with, or null. Local files only. */
  crashPending: () => invoke<CrashReport | null>('crash_pending'),
  /** S16.3: stop offering a report (it is kept on disk). */
  crashDismiss: (id: string) => invoke<void>('crash_dismiss', { id }),
  /** S14.3b: every comment in the project, reanchored against the files on disk. Rejects with a sentence when the folder is not a Git repository. */
  commentsList: () => invoke<CommentList>('comments_list'),
  /** S14.3d: exchange comments with the remote, after a successful Sync. */
  commentsSync: () => invoke<CommentsSync>('comments_sync'),
  /** S14.3b: comment on `from..to` (UTF-16 units) of `text`, the editor's buffer. Resolves to the comment's id. */
  commentAdd: (file: string, text: string, from: number, to: number, body: string) =>
    invoke<string>('comment_add', { file, text, from, to, body }),
  /** S14.3b: resolve a comment, or reopen it. */
  commentSetResolved: (id: string, resolved: boolean) => invoke<void>('comment_set_resolved', { id, resolved }),
  /** S11.6: the newest snapshots, newest first. Works for a folder that is not a Git repository. */
  snapshotList: (limit: number) => invoke<SnapshotRow[]>('snapshot_list', { limit }),
  /** S11.6: the `.tex` and `.bib` files one snapshot holds. */
  snapshotFiles: (id: string) => invoke<string[]>('snapshot_files', { id }),
  /** S11.6: one file as it was in one snapshot. Read-only: nothing in the project is touched. */
  snapshotRead: (id: string, path: string) => invoke<string>('snapshot_read', { id, path }),
  /** S11.6: put one file back as it was, keeping the version it replaces as a snapshot first. */
  snapshotRestore: (id: string, path: string) => invoke<void>('snapshot_restore', { id, path }),
  /** The URL of this project's `origin`, or `null` when it has no remote (or no repository). */
  gitOriginUrl: () => invoke<string | null>('git_origin_url'),

  /** S11.1b: push the current branch to `origin` — the Commit dropdown's *Commit & Push*. Rejects
   * with a sentence either way a push can be refused: a stale local branch, or a server-side
   * policy such as a protected branch. */
  gitPush: () => invoke<void>('git_push'),
  /** S11.1b: the one-verb path (DESIGN.md §5.7) — fetch, then push, fast-forward, or refuse a
   * genuine divergence, which this rejects for rather than guessing at a merge. */
  gitSync: () => invoke<SyncOutcome>('git_sync'),

  /** S11.3c: large-file candidates for the Source Control view's Git LFS banner, over the
   * panel's own 5 MB threshold. `null` when the project is not inside a Git repository. */
  gitLargeFiles: () => invoke<LargeFile[] | null>('git_large_files'),
  /** S11.3c: track every path with Git LFS and stage the result. Rejects with a sentence — most
   * often that Git LFS is not installed on this machine — through the same refusal slot every
   * other verb uses. */
  gitTrackWithLfs: (paths: string[]) => invoke<void>('git_track_with_lfs', { paths }),

  /** S11.4c: compare two commits as a marked-up PDF, in a build lane of its own that never
   * cancels, or is cancelled by, a live build. Rejects with a sentence — `latexdiff` missing, or
   * a commit without the root file — before anything is written. */
  /** `simpler` asks for `latexdiff`'s simpler markup: the retry after a comparison failed (A7). */
  compareRevisions: (a: string, b: string, simpler?: boolean) =>
    invoke<ComparisonStarted>('compare_revisions', { a, b, simpler }),
  /** Stop the comparison in progress — one still exporting as well as one compiling — because
   * the author left it. Never touches the live build; safe with nothing running. */
  cancelComparison: () => invoke<void>('cancel_comparison'),
  /** The comparison's full TeX transcript, for the drawer's "Raw output". Empty when it has none.
   * Takes no path: the folder holds only the latest comparison. */
  readComparisonLog: () => invoke<string>('read_comparison_log'),
  /** S11.4c: copy that pair's PDF to a path the author picked in the save dialog. */
  saveComparisonPdf: (older: string, newer: string, destination: string, simpler?: boolean) =>
    invoke<void>('save_comparison_pdf', { older, newer, destination, simpler }),

  /** Open a URL in the person's own browser (`tauri-plugin-opener`). A webview link cannot do
   * this by itself, which is why sign-in needs it — and why every caller also shows the URL as
   * text, so a machine where this fails is not a machine where the task is impossible (rule 6). */
  openInBrowser: (url: string) => openUrl(url),

  /** A URL the webview may fetch for a file inside the allowed scope: the project's
   * `.abstract-tex/` folder, where the live build, S9.9's draft and S11.4c's comparison all are. */
  assetUrl: (absolutePath: string) => convertFileSrc(absolutePath),

  /** S19.5: files dragged over the window, dropped on it, or taken away; where, in the page's own pixels. */
  onFileDrop: (handler: (event: FileDrop) => void): Promise<UnlistenFn> =>
    getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'leave') return handler({ type: 'leave' });
      const ratio = window.devicePixelRatio || 1;
      const [x, y] = [payload.position.x / ratio, payload.position.y / ratio];
      handler(payload.type === 'drop' ? { type: 'drop', paths: payload.paths, x, y } : { type: 'over', x, y });
    }),

  onCompile: (handler: (event: CompileEvent) => void): Promise<UnlistenFn> =>
    listen<CompileEvent>('compile', (e) => handler(e.payload)),
  /** S11.4c: a comparison's compile, in the live build's own event shape but a lane of its own. */
  onCompileDiff: (handler: (event: CompileEvent) => void): Promise<UnlistenFn> =>
    listen<CompileEvent>('compile-diff', (e) => handler(e.payload)),
  onFsChanged: (handler: (event: FsEvent) => void): Promise<UnlistenFn> =>
    listen<FsEvent>('fs:changed', (e) => handler(e.payload)),
  onLsp: (handler: (event: LspEvent) => void): Promise<UnlistenFn> =>
    listen<LspEvent>('lsp', (e) => handler(e.payload)),
  /** S10.5b: the confirmation DESIGN.md §5.7 requires before a project can become public.
   *
   * In words about *manuscripts*, not about repositories: the person reading it is about to
   * publish an unpublished paper, and "make this repository public?" is not the question they
   * need answered. The default button is the safe one, and the answer is passed to Rust as data
   * — a `public` visibility with `confirmed: false` is refused there. */
  confirmPublicRemote: (name: string): Promise<boolean> =>
    ask(
      `Everyone on the internet will be able to read every file of this document, and every ` +
        `version of it you have ever committed — including drafts, review responses, and any ` +
        `data you have kept here.\n\n` +
        `If this paper is unpublished, under embargo, or contains anything you have not yet ` +
        `chosen to share, make it private. A private repository can be made public later; a ` +
        `public one cannot be unseen.`,
      {
        title: `Publish ${name} publicly?`,
        kind: 'warning',
        okLabel: 'Make it public',
        cancelLabel: 'Keep it private',
      },
    ),

  /** S10.3a: ask before throwing away work. Two sentences, because a discard is two different
   * operations: a tracked file is restored from Git, an untracked one is deleted outright and
   * Git has never seen it. `alsoStaged` is a third wording (review finding R6.12): a restore comes
   * from the index, so a file that is staged goes back to the staged version and not to the last
   * commit, and the staged work is kept. The default button is the safe one. */
  confirmDiscard: (path: string, untracked: boolean, alsoStaged = false): Promise<boolean> =>
    ask(
      untracked
        ? `${path} has never been committed, so there is no version to put back. Discarding it deletes the file.`
        : alsoStaged
          ? `${path} will go back to the version you staged. Edits to it since you staged it are lost; the staged version stays.`
          : `${path} will go back to the last committed version. Changes to it since then are lost.`,
      {
        title: untracked ? `Delete ${path}?` : `Discard changes to ${path}?`,
        kind: 'warning',
        okLabel: untracked ? 'Delete' : 'Discard',
        cancelLabel: 'Keep',
      },
    ),

  /** S10.3a: something changed what the Source Control view would show — a file the author (or
   * anyone else) wrote, or Git's own index, `HEAD` or a branch. No payload: the view asks again
   * for whichever of its three questions it is currently showing. Never polled. */
  onGitStatusChanged: (handler: () => void): Promise<UnlistenFn> =>
    listen<null>('git:status-changed', () => handler()),

  /** S10.4b: how a sign-in reports itself. One event, one `stage` to switch on. */
  onGitHubSignIn: (handler: (event: SignInEvent) => void): Promise<UnlistenFn> =>
    listen<SignInEvent>('github:sign-in', (e) => handler(e.payload)),

  /** A `.bib` or `.tex` changed — on disk or through our own `writeFile` — and the index was
   * rebuilt. The payload is the whole new index, so there is nothing to fetch afterwards. */
  onBibliographyChanged: (handler: (index: BibliographyIndex) => void): Promise<UnlistenFn> =>
    listen<BibliographyIndex>('bibliography:changed', (e) => handler(e.payload)),
};

export type Ipc = typeof ipc;
