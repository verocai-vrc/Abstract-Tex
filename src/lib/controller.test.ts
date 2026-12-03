// S2.1 end to end: a file changes on disk, the watcher event reaches the controller, and the
// change lands in the CRDT — or stops at a question. The IPC layer is faked, so this exercises
// every line of the reaction except the Rust on the far side of `invoke`.

import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AssistantAction,
  AssistantProposal,
  AssistantProvider,
  AssistantStatus,
  BibliographyIndex,
  BranchRow,
  BranchState,
  CommitRow,
  Diagnostic,
  CompileEvent,
  ComparisonStarted,
  GitHubRepository,
  SnapshotRow,
  DiffSides,
  Discarded,
  Finding,
  ProseSummary,
  SignInEvent,
  FsEvent,
  GitStatus,
  LargeFile,
  LspEvent,
  ProjectInfo,
  PdfSaving,
  SavedPdf,
  SyncOutcome,
  CommentRow,
  CommentsSync,
  TextOp,
} from './ipc';

/** The fake disk and the calls made against it. Declared before the mock factory uses it. */
const disk = new Map<string, string>();
const calls = {
  compiles: 0,
  /** The `file` each compile was asked to draft a chapter of (S9.9). */
  compileFiles: [] as Array<string | null>,
  /** The `draft` flag of each SyncTeX query, forward or inverse (S9.9). */
  synctexDraft: [] as boolean[],
  /** How often the shell-escape question was put to the person (S9.8). */
  shellEscapeQuestions: 0,
  writes: [] as Array<{ path: string; contents: string }>,
  /** S17.2: every folder `openProject` was asked for, and how often it was asked to stop. */
  opened: [] as string[],
  openingsStopped: 0,
  parentsPicked: 0,
  reads: [] as string[],
  /** How often the document's settings were asked for (S18.6). */
  settingsReads: 0,
  /** Every `textDocument/*` message the controller sent the language server. */
  lsp: [] as Array<{ method: string; params: any }>,
  lspStarts: 0,
  /** How often the raw view asked for `main.log` (S6.3). */
  logReads: 0,
  /** How often the Source Control view asked Rust what changed (S10.3a). */
  gitStatusReads: 0,
  /** Every Git verb called, as `'<verb> <path>'`, and every discard the author was asked about. */
  gitVerbs: [] as string[],
  discardQuestions: [] as string[],
  /** Every page of history asked for, as `'<skip>+<limit>'` (S10.3b). */
  gitLogPages: [] as string[],
  /** Every GitHub call made, as its verb (S10.4b), and every URL handed to the browser. */
  githubCalls: [] as string[],
  openedUrls: [] as string[],
  /** Every repository creation asked for, as `'<name> <private|public>'` (S10.5b), and every
   * time the public confirmation was put to the person. */
  created: [] as string[],
  windowTitles: [] as string[],
  /** S17.15: every picture that was to be kept. */
  pictures: [] as Array<[string, string]>,
  /** S17.7: the dialogs, builds and saves asked for, in the order they were. */
  order: [] as string[],
  publicQuestions: [] as string[],
  /** R7.2: every comment the author saved, and every resolve or reopen, against whatever project was open. */
  commentsAdded: [] as Array<{ file: string; text: string; from: number; to: number; body: string }>,
  commentsResolved: [] as string[],
};
/** S17.2: what `openProject` answers with. A test that holds an opening back gives it `deferred()`. */
let openProjectAnswer: Promise<ProjectInfo> | null = null;
/** S17.4: the folder on the command line, and whether the engine probe hangs. */
let initialProjectAnswer: string | null = null;
let engineNeverAnswers = false;
/** S17.3: what `documentTitle` answers with. */
let documentTitleAnswer: string | Promise<string> = 'proj';
/** Told when the window asks to stop, so a test can refuse the held opening as Rust does. */
let whenStopped: () => void = () => {};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
  return { promise, resolve, reject };
}

let commentRowsOnDisk: CommentRow[] = [];
let commentsKeptHere = false;
/** This machine's shell-escape consent for `/proj` (S9.8), and what the person answers when asked. */
let shellEscapeOnDisk = false;
let shellEscapeAnswer = false;
/** Set to a message to make `lsp_start` fail, as a machine with no TexLab would. */
let lspStartError: string | null = null;
/** S17.8: when set, `lspStart` waits for it, as one that is slow to start would. */
let lspStartGate: Promise<void> | null = null;
/** What `synctexForward`/`synctexInverse` answer with, or throw, for the S3.4/S3.5 tests below. */
let synctexForwardAnswer: { page: number; x: number; y: number } | Error = { page: 1, x: 10, y: 20 };
let synctexInverseAnswer: { file: string | null; line: number } | Error = { file: 'main.tex', line: 3 };
/** What `lspRequest` answers with next, for the hover/definition/documentSymbol tests below.
 * `unknown` because that is genuinely what crosses the Tauri event boundary; each test narrows
 * it to whatever shape it is pretending TexLab sent. */
let lspRequestAnswer: unknown = null;
/** When set, the *next* `lspRequest` waits for it before answering, then the gate is spent: a test
 * holds one reply back while later requests pass (R6.6). */
let lspRequestGate: Promise<void> | null = null;
/** What `readLog` returns — the `main.log` on the fake disk, for the raw-view tests (S6.3). */
let logOnDisk = '';
/** What `bibliographyIndex` answers with — the index Rust would have built from the fake disk. */
const emptyBibliography: BibliographyIndex = { files: [], entries: [], citations: [], hasNociteStar: false, uses: [], csl: [] };
let bibliographyOnDisk: BibliographyIndex = emptyBibliography;
let bibliographyHandler: (index: BibliographyIndex) => void = () => {};
/** The fake repository the Source Control tests (S10.3a) read and act on. `null` stands for a
 * folder that is not inside a Git repository at all, which is a sentence in the view. */
let gitOnDisk: GitStatus | null = { staged: [], unstaged: [], conflicted: [] };
/** What the author answers when asked to confirm a discard. */
let discardAnswer = false;
/** Set to a message to make the next Git verb fail, as Rust would for a path outside the
 * project or a repository it cannot write. */
let gitVerbError: string | null = null;
/** The fake history, newest first, and the branch it is on (S10.3b). */
let commitsOnDisk: CommitRow[] = [];
let branchOnDisk: BranchState = { name: 'main', aheadBehind: null, unborn: false, head: 'head0' };
/** B4: the local branches, and what `main.tex` held on disk at the moment of the last switch. */
let branchesOnDisk: BranchRow[] = [{ name: 'main', current: true }];
let branchVerbError: string | null = null;
let diskAtLastSwitch: string | undefined;
let tagVerbError: string | null = null;
/** What `gitProseSummary` answers with (S10.3c). */
let proseOnDisk: ProseSummary = { wordsBefore: 0, wordsAfter: 0, sections: [], paths: [], addedPaths: [] };
/** Set to a message to make the next commit be refused, as the crate refuses an empty message,
 * an empty stage or a repository with no `user.name`. */
let commitError: string | null = null;
/** What the next `git_sync` answers with (S11.1b), and a message to make `git_push`/`git_sync`
 * fail — the server-side refusal or the stale-branch one, `abstract-tex-git`'s own tests tell
 * apart; this layer only has to carry whichever sentence Rust would have sent. */
let syncOutcome: SyncOutcome = { kind: 'upToDate' };
let syncError: string | null = null;
// S14.3d: what the comments exchange that follows a Sync does in this fake.
let commentsSyncResult: CommentsSync = { received: false, sent: false };
let commentsSyncError: string | null = null;
let commentsSyncCount = 0;
/** S11.3c: the LFS banner's own candidates, and a message to make `git_track_with_lfs` fail —
 * most often "Git LFS isn't installed", which is a sentence and not a thrown shape this fake
 * needs to distinguish from any other verb's refusal. */
let largeFilesOnDisk: LargeFile[] = [];
let lfsError: string | null = null;
/** The GitHub side (S10.4b): who the keychain says is signed in, what `github_sign_in` does, and
 * the handler the controller registered for `github:sign-in`. */
/** S10.5a: whether the fake project is a repository, and whether it ignores our folder. */
let initialiseError: string | null = null;
let initialiseNeedsIdentity = false;
let ourFolderIgnoredOnDisk: boolean | null = true;
let accountOnDisk: { login: string } | null = null;
// S12.1b: what the backend would say about the assistant, and what was asked of it.
let assistantStatusOnDisk: AssistantStatus = { provider: null, hasKey: false, enabled: false, inspectFirst: false };
let assistantError: string | null = null;
let explainAnswer: { cached: string | null } | Error = { cached: null };
let explainSendAnswer: string | Error = 'The data file is missing.';
let proposalAnswer: AssistantProposal | Error = { id: 1, original: '', hunks: [], unknownKeys: [] };
let applyAnswer: string | Error = '';
const reviewCalls = { explainPrepared: [] as string[], explainSent: [] as number[], prepared: [] as Array<[AssistantAction, string]>, proposed: [] as number[], dialogUpAtSend: [] as boolean[], cancelled: [] as number[], applied: [] as Array<[number, boolean[]]>, discarded: [] as number[] };
const assistantCalls = {
  saved: [] as Array<[AssistantProvider, string | null]>,
  enabled: [] as boolean[],
  tests: 0,
  clears: 0,
  /** The `includeKey` of every status request, in order. */
  statusRequests: [] as boolean[],
};
let signInError: string | null = null;
let signInHandler: (event: SignInEvent) => void = () => {};
/** S10.5b: what the author answers to the public-repository confirmation, what the fake project's
 * `origin` is, and what `github_create_repository` was asked for. */
let publicAnswer = false;
let originOnDisk: string | null = null;
let createError: string | null = null;
let gitStatusHandler: () => void = () => {};
let fsHandler: (event: FsEvent) => void = () => {};
let compileHandler: (event: CompileEvent) => void = () => {};
/** S11.4d: the comparison lane's own event handler, what `compare_revisions` answers with (a
 * function, so a test can hold an answer back and let a newer one overtake it), and every pair
 * it was asked for and every place a PDF was saved. */
let diffHandler: (event: CompileEvent) => void = () => {};
let compareAnswer: (older: string, newer: string) => Promise<ComparisonStarted> = async (a, b) => ({
  status: 'building',
  older: a,
  newer: b,
  generation: 1,
});
let savePathAnswer: string | null = '/out/diff.pdf';
/** S17.7: what saving the PDF answers, and whether a build is refused. */
type SavingAnswer = SavedPdf | Exclude<PdfSaving, { kind: 'saved' }>;
let setRootAnswer: ProjectInfo;
let savePdfAnswer: () => SavingAnswer | Promise<SavingAnswer>;
let compileRefused = false;
/** S11.5b: what the Clone window's calls answer with, and what they were asked. */
let listAnswer: GitHubRepository[] | Error = [];
let cloneAnswer: string | Error | Promise<string> = '/papers/thesis';
let parentFolderAnswer: string | null = '/papers';
/** S11.6: the fake snapshot ref's rows, each version's files and text, and every restore asked for. */
let snapshotRows: SnapshotRow[] = [];
let snapshotFilesOnDisk: Record<string, Record<string, string>> = {};
let snapshotError: string | null = null;
const restores: Array<[string, string]> = [];
/** S11.7: what `gitDiffSides` answers with, or throws, and every pair it was asked for. */
let diffAnswer: DiffSides | Error = { before: 'a', after: 'b' };
const diffsAsked: Array<[string, boolean]> = [];
const clones = { asked: [] as Array<[string, string, string | null]>, lists: 0 };
const comparisons = {
  asked: [] as Array<[string, string]>,
  /** Whether each request in `asked` was for the simpler markup (A7). */
  simpler: [] as boolean[],
  saved: [] as string[],
  /** Whether each save in `saved` was for the simpler comparison's folder. */
  savedSimpler: [] as boolean[],
  cancelled: 0,
  logReads: 0,
};
let comparisonLog: string | Error = '';
let lspHandler: (event: LspEvent) => void = () => {};

/** The main file as Rust sees it when the folder is read again. */
let rootOnDisk: string | null = 'main.tex';
const project: ProjectInfo = {
  rootDir: '/proj',
  title: 'proj',
  rootFile: 'main.tex',
  buildDir: '/proj/.abstract-tex/build',
  tree: [],
  // Every test that triggers a filesystem event uses main.tex (see `fileChanged` below), so a
  // complete graph that lists it is enough to keep `shouldCompileFor` compiling as these tests
  // expect, without every test needing to know about S4.1's include graph.
  documentFiles: ['main.tex'],
  documentFilesComplete: true,
  engineNotice: null,
  hasPdf: false,
  watchNotice: null,
};

// `vi.mock` with a factory means the real ./ipc — and with it @tauri-apps/api — is never
// imported, so these tests run under plain Node with no webview.
vi.mock('./ipc', () => ({
  ipc: {
    initialProject: async () => initialProjectAnswer,
    engineInfo: async () => {
      if (engineNeverAnswers) await new Promise(() => {});
      return { name: 'Tectonic', version: '0.17.0', path: '/bin/tectonic' };
    },
    openProject: async (path: string) => {
      calls.opened.push(path);
      return openProjectAnswer ?? project;
    },
    documentTitle: async () => documentTitleAnswer,
    savePagePicture: async (folder: string, png: string) => void calls.pictures.push([folder, png]),
    setWindowTitle: async (title: string) => void calls.windowTitles.push(title),
    stopOpening: async () => {
      calls.openingsStopped++;
      whenStopped();
      return true;
    },
    shellEscapeAllowed: async () => shellEscapeOnDisk,
    allowShellEscape: async () => {
      shellEscapeOnDisk = true;
    },
    disallowShellEscape: async () => {
      shellEscapeOnDisk = false;
    },
    confirmShellEscape: async () => {
      calls.shellEscapeQuestions++;
      return shellEscapeAnswer;
    },
    refreshTree: async () => ({ ...project, rootFile: rootOnDisk }),
    documentSettings: async () => {
      calls.settingsReads++;
      return { class: null, usesChapters: false, files: ['main.tex'] };
    },
    readFile: async (path: string) => {
      calls.reads.push(path);
      if (readGate?.path === path) await readGate.until; // a test holds one file's read open
      const refusal = readRefusals.get(path);
      if (refusal !== undefined) throw new Error(refusal); // a test makes one file unreadable as text
      const text = disk.get(path);
      if (text === undefined) throw new Error(`no such file: ${path}`);
      return text;
    },
    writeFile: async (path: string, contents: string) => ipcWriteFile(path, contents),
    setRootFile: async () => setRootAnswer,
    createFile: async (path: string) => {
      disk.set(path, '');
      return project;
    },
    compile: async (file: string | null) => {
      calls.compileFiles.push(file);
      calls.order.push('compile');
      if (compileRefused) throw new Error('No root .tex file found.');
      return ++calls.compiles;
    },
    pasteCite: async (_pasted: string) => pasteCiteAnswer(),
    diffOps: async (oldText: string, newText: string): Promise<TextOp[]> => {
      diffHook?.(); // a test's way of typing while Rust is still diffing
      // Prefix/suffix trimming, as the Rust reconciler does. Its own correctness is proved by
      // the proptests in abstract-tex-reconcile; here it only has to leave untouched text alone.
      let prefix = 0;
      while (prefix < oldText.length && prefix < newText.length && oldText[prefix] === newText[prefix]) prefix++;
      let suffix = 0;
      while (
        suffix < oldText.length - prefix &&
        suffix < newText.length - prefix &&
        oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
      )
        suffix++;
      return [
        { index: prefix, delete: oldText.length - prefix - suffix, insert: newText.slice(prefix, newText.length - suffix) },
      ];
    },
    readLog: async () => {
      calls.logReads++;
      return logOnDisk;
    },
    assetUrl: (p: string) => `asset://${p}`,
    synctexForward: async (_file: string, _line: number, draft: boolean) => {
      calls.synctexDraft.push(draft);
      if (synctexForwardAnswer instanceof Error) throw synctexForwardAnswer;
      return synctexForwardAnswer;
    },
    synctexInverse: async (_page: number, _x: number, _y: number, draft: boolean) => {
      calls.synctexDraft.push(draft);
      if (synctexInverseAnswer instanceof Error) throw synctexInverseAnswer;
      return synctexInverseAnswer;
    },
    onCompile: async (handler: (event: CompileEvent) => void) => {
      compileHandler = handler;
      return () => {};
    },
    onCompileDiff: async (handler: (event: CompileEvent) => void) => {
      diffHandler = handler;
      return () => {};
    },
    compareRevisions: async (a: string, b: string, simpler?: boolean) => {
      comparisons.asked.push([a, b]);
      comparisons.simpler.push(simpler === true);
      return compareAnswer(a, b);
    },
    pickSavePath: async (_title: string, path: string) => {
      calls.order.push(`pickSavePath ${path}`);
      return savePathAnswer;
    },
    suggestedPdfPath: async () => '/home/ana/Documents/Thesis draft.pdf',
    savePdf: async (destination: string, generation: number, isRetry: boolean) => {
      calls.order.push(`savePdf ${destination} ${generation}${isRetry ? ' again' : ''}`);
      const answer = await savePdfAnswer();
      return 'kind' in answer ? answer : { kind: 'saved', ...answer };
    },
    gitDiffSides: async (path: string, staged: boolean) => {
      diffsAsked.push([path, staged]);
      if (diffAnswer instanceof Error) throw diffAnswer;
      return diffAnswer;
    },
    snapshotList: async () => {
      if (snapshotError) throw new Error(snapshotError);
      return snapshotRows;
    },
    snapshotFiles: async (id: string) => Object.keys(snapshotFilesOnDisk[id] ?? {}),
    snapshotRead: async (id: string, path: string) => {
      const text = snapshotFilesOnDisk[id]?.[path];
      if (text === undefined) throw new Error(`That version of the project has no ${path}.`);
      return text;
    },
    snapshotRestore: async (id: string, path: string) => {
      if (snapshotError) throw new Error(snapshotError);
      restores.push([id, path]);
    },
    githubListRepositories: async () => {
      clones.lists++;
      if (listAnswer instanceof Error) throw listAnswer;
      return listAnswer;
    },
    pickParentFolder: async () => {
      calls.parentsPicked += 1;
      return parentFolderAnswer;
    },
    gitClone: async (url: string, parent: string, name: string | null) => {
      clones.asked.push([url, parent, name]);
      if (cloneAnswer instanceof Error) throw cloneAnswer;
      return cloneAnswer;
    },
    cancelComparison: async () => {
      comparisons.cancelled++;
    },
    readComparisonLog: async () => {
      comparisons.logReads++;
      if (comparisonLog instanceof Error) throw comparisonLog;
      return comparisonLog;
    },
    saveComparisonPdf: async (_older: string, _newer: string, destination: string, simpler?: boolean) => {
      comparisons.saved.push(destination);
      comparisons.savedSimpler.push(simpler === true);
    },
    onFsChanged: async (handler: (event: FsEvent) => void) => {
      fsHandler = handler;
      return () => {};
    },
    lspStart: async () => {
      calls.lspStarts++;
      if (lspStartGate) await lspStartGate;
      if (lspStartError) throw new Error(lspStartError);
      return {};
    },
    lspRequest: async () => {
      const gate = lspRequestGate;
      lspRequestGate = null;
      if (gate) await gate;
      return lspRequestAnswer;
    },
    lspNotify: async (method: string, params: unknown) => {
      calls.lsp.push({ method, params });
    },
    lspRespond: async () => {},
    onLsp: async (handler: (event: LspEvent) => void) => {
      lspHandler = handler;
      return () => {};
    },
    gitStatus: async (): Promise<GitStatus | null> => {
      calls.gitStatusReads++;
      return gitOnDisk;
    },
    gitStage: async (path: string) => {
      if (gitVerbError) throw new Error(gitVerbError);
      calls.gitVerbs.push(`stage ${path}`);
      const moving = gitOnDisk!.unstaged.filter((c) => c.path === path);
      // S11.2a: staging a conflicted path is what resolves it — the three index stages become
      // one, same as the real crate. A path that was conflicted lands in `staged` even with no
      // matching `unstaged` row, the same way an edited-and-fixed file would.
      const wasConflicted = gitOnDisk!.conflicted.some((c) => c.path === path);
      const resolved = wasConflicted && moving.length === 0 ? [{ path, kind: 'modified' as const, renamedFrom: null }] : [];
      gitOnDisk = {
        ...gitOnDisk!,
        staged: [...gitOnDisk!.staged, ...moving, ...resolved],
        unstaged: gitOnDisk!.unstaged.filter((c) => c.path !== path),
        conflicted: gitOnDisk!.conflicted.filter((c) => c.path !== path),
      };
      gitStatusHandler();
    },
    gitUnstage: async (path: string) => {
      calls.gitVerbs.push(`unstage ${path}`);
      gitStatusHandler();
    },
    gitDiscard: async (path: string): Promise<Discarded> => {
      calls.gitVerbs.push(`discard ${path}`);
      const untracked = gitOnDisk!.unstaged.some((c) => c.path === path && c.kind === 'untracked');
      gitOnDisk = { ...gitOnDisk!, unstaged: gitOnDisk!.unstaged.filter((c) => c.path !== path) };
      gitStatusHandler();
      return untracked ? 'deleted' : 'restored';
    },
    confirmDiscard: async (path: string, untracked: boolean, alsoStaged = false) => {
      calls.discardQuestions.push(`${path}${untracked ? ' (untracked)' : ''}${alsoStaged ? ' (also staged)' : ''}`);
      return discardAnswer;
    },
    gitInitialise: async () => {
      calls.gitVerbs.push('initialise');
      if (initialiseError) throw new Error(initialiseError);
      // A folder that was not a repository is one now, with its first commit.
      gitOnDisk = { staged: [], unstaged: [], conflicted: [] };
      ourFolderIgnoredOnDisk = true;
      return { firstCommit: initialiseNeedsIdentity ? null : 'commit1', needsIdentity: initialiseNeedsIdentity };
    },
    gitOurFolderIsIgnored: async (): Promise<boolean | null> => (gitOnDisk === null ? null : ourFolderIgnoredOnDisk),
    gitIgnoreOurFolder: async () => {
      calls.gitVerbs.push('ignoreOurFolder');
      ourFolderIgnoredOnDisk = true;
    },
    gitBranch: async (): Promise<BranchState | null> => (gitOnDisk === null ? null : branchOnDisk),
    gitBranches: async (): Promise<BranchRow[]> => branchesOnDisk,
    gitCreateBranch: async (name: string) => {
      if (branchVerbError) throw new Error(branchVerbError);
      calls.gitVerbs.push(`create ${name}`);
      branchesOnDisk = [{ name, current: true }, ...branchesOnDisk.map((row) => ({ ...row, current: false }))];
      branchOnDisk = { ...branchOnDisk, name };
      gitStatusHandler();
      // Tauri answers a command that returns `()` with `null`, not `undefined`. A mock that
      // returned `undefined` hid a bug the running app showed: success read as failure.
      return null as never;
    },
    gitCreateTag: async (commit: string, name: string) => {
      if (tagVerbError) throw new Error(tagVerbError);
      calls.gitVerbs.push(`tag ${commit} ${name}`);
      commitsOnDisk = commitsOnDisk.map((row) => (row.id === commit ? { ...row, tags: [...row.tags, name] } : row));
      return null as never; // what the real bridge answers for `()`
    },
    gitSwitchBranch: async (name: string) => {
      diskAtLastSwitch = disk.get('main.tex');
      if (branchVerbError) throw new Error(branchVerbError);
      calls.gitVerbs.push(`switch ${name}`);
      branchesOnDisk = branchesOnDisk.map((row) => ({ ...row, current: row.name === name }));
      branchOnDisk = { ...branchOnDisk, name };
      gitStatusHandler();
      return null as never; // as above: what the real bridge answers for `()`
    },
    gitProseSummary: async (): Promise<ProseSummary | null> => (gitOnDisk === null ? null : proseOnDisk),
    gitLog: async (skip: number, limit: number): Promise<CommitRow[]> => {
      calls.gitLogPages.push(`${skip}+${limit}`);
      return commitsOnDisk.slice(skip, skip + limit);
    },
    gitCommit: async (message: string): Promise<string> => {
      if (commitError) throw new Error(commitError);
      calls.gitVerbs.push(`commit ${message}`);
      const id = `commit${commitsOnDisk.length + 1}`;
      commitsOnDisk = [
        { id, shortId: id.slice(0, 7), summary: message.split('\n')[0]!, author: 'Ada', time: 1_760_000_000, tags: [], wordDelta: 7 },
        ...commitsOnDisk,
      ];
      gitOnDisk = { ...gitOnDisk!, staged: [] };
      // A commit moves HEAD, which is what tells the panel the history — and not just the
      // working tree — has changed (S10.3c).
      branchOnDisk = { ...branchOnDisk, head: id };
      gitStatusHandler();
      return id;
    },
    gitAmend: async (message: string): Promise<string> => {
      if (commitError) throw new Error(commitError);
      calls.gitVerbs.push(`amend ${message}`);
      // Rewrites the newest commit in place, the same way the crate keeps the same parent.
      const id = `${commitsOnDisk[0]?.id ?? 'commit1'}-amended`;
      commitsOnDisk = [{ ...commitsOnDisk[0]!, id, summary: message.split('\n')[0]! }, ...commitsOnDisk.slice(1)];
      gitOnDisk = { ...gitOnDisk!, staged: [] };
      branchOnDisk = { ...branchOnDisk, head: id };
      gitStatusHandler();
      return id;
    },
    gitPush: async (): Promise<void> => {
      if (syncError) throw new Error(syncError);
      calls.gitVerbs.push('push');
      // A push is always a plain fast-forward in this fake: whatever was ahead is not any more.
      branchOnDisk = { ...branchOnDisk, aheadBehind: branchOnDisk.aheadBehind ? [0, branchOnDisk.aheadBehind[1]] : null };
      gitStatusHandler();
    },
    gitSync: async (): Promise<SyncOutcome> => {
      if (syncError) throw new Error(syncError);
      calls.gitVerbs.push('sync');
      branchOnDisk = { ...branchOnDisk, aheadBehind: [0, 0] };
      gitStatusHandler();
      return syncOutcome;
    },
    // R7.1/R7.2: the comments of whichever project is open, and every comment saved or resolved.
    commentsList: async () => ({ rows: commentRowsOnDisk, keptHere: commentsKeptHere }),
    commentAdd: async (file: string, text: string, from: number, to: number, body: string) => {
      calls.commentsAdded.push({ file, text, from, to, body });
      return 'c-new';
    },
    commentSetResolved: async (id: string, resolved: boolean) => {
      calls.commentsResolved.push(`${id} ${resolved}`);
    },
    gitCommitFile: async (path: string, message: string) => {
      calls.gitVerbs.push(`commitFile ${path}: ${message}`);
      return 'abc1234';
    },
    commentsSync: async (): Promise<CommentsSync> => {
      if (commentsSyncError) throw new Error(commentsSyncError);
      commentsSyncCount += 1;
      return commentsSyncResult;
    },
    gitLargeFiles: async (): Promise<LargeFile[] | null> => (gitOnDisk === null ? null : largeFilesOnDisk),
    gitTrackWithLfs: async (paths: string[]): Promise<void> => {
      if (lfsError) throw new Error(lfsError);
      calls.gitVerbs.push(`trackWithLfs ${paths.join(',')}`);
      largeFilesOnDisk = largeFilesOnDisk.filter((file) => !paths.includes(file.path));
      gitStatusHandler();
    },
    assistantStatus: async (includeKey: boolean) => {
      assistantCalls.statusRequests.push(includeKey);
      if (assistantError) throw new Error(assistantError);
      return assistantStatusOnDisk;
    },
    assistantSaveProvider: async (provider: AssistantProvider, key: string | null) => {
      if (assistantError) throw new Error(assistantError);
      assistantCalls.saved.push([provider, key]);
      assistantStatusOnDisk = { ...assistantStatusOnDisk, provider, hasKey: assistantStatusOnDisk.hasKey || key !== null };
    },
    assistantClearKey: async () => {
      assistantCalls.clears++;
      assistantStatusOnDisk = { ...assistantStatusOnDisk, hasKey: false };
    },
    assistantSetEnabled: async (enabled: boolean) => {
      assistantCalls.enabled.push(enabled);
      assistantStatusOnDisk = { ...assistantStatusOnDisk, enabled };
    },
    assistantSetInspectFirst: async (inspectFirst: boolean) => {
      assistantStatusOnDisk = { ...assistantStatusOnDisk, inspectFirst };
    },
    // Building a request sends nothing; `reviewCalls.prepared` records it. What the real command
    // answers is exactly what is sent, so the fake carries the selection in the one user part.
    assistantPrepare: async (action: AssistantAction, selection: string) => {
      reviewCalls.prepared.push([action, selection]);
      const id = proposalAnswer instanceof Error ? 1 : proposalAnswer.id;
      return {
        id,
        inspectFirst: assistantStatusOnDisk.inspectFirst || action.kind === 'matchVoice',
        forced: !assistantStatusOnDisk.inspectFirst && action.kind === 'matchVoice',
        payload: {
          destination: 'api.anthropic.com',
          url: 'https://api.anthropic.com/v1/messages',
          model: 'claude-x',
          parts: [
            { role: 'system' as const, text: 'You are a careful copy editor.', label: null, cached: false },
            { role: 'user' as const, text: `<selection>\n${selection}\n</selection>`, label: null, cached: false },
          ],
          headers: [{ name: 'x-api-key', value: '(your key, sent, never shown)' }],
          body: '{}',
          characters: selection.length,
          approximateTokens: Math.ceil(selection.length / 3),
          staysOnThisComputer: false,
        },
      };
    },
    assistantSend: async (id: number) => {
      reviewCalls.proposed.push(id);
      reviewCalls.dialogUpAtSend.push(assistant.prepared !== null);
      if (proposalAnswer instanceof Error) throw proposalAnswer;
      return proposalAnswer;
    },
    assistantPrepareExplain: async (rawMessage: string) => {
      reviewCalls.explainPrepared.push(rawMessage);
      if (explainAnswer instanceof Error) throw explainAnswer;
      if (explainAnswer.cached !== null) return { cachedAnswer: explainAnswer.cached, prepared: null };
      return {
        cachedAnswer: null,
        prepared: {
          id: 9,
          inspectFirst: true,
          forced: false,
          payload: {
            destination: 'api.anthropic.com',
            url: 'https://api.anthropic.com/v1/messages',
            model: 'claude-x',
            parts: [
              { role: 'system' as const, text: 'You help a researcher who writes LaTeX.', label: null, cached: false },
              { role: 'user' as const, text: `<excerpt>\n! ${rawMessage}\n</excerpt>`, label: null, cached: false },
            ],
            headers: [],
            body: '{}',
            characters: 60,
            approximateTokens: 20,
            staysOnThisComputer: false,
          },
        },
      };
    },
    assistantSendExplain: async (id: number) => {
      reviewCalls.explainSent.push(id);
      if (explainSendAnswer instanceof Error) throw explainSendAnswer;
      return explainSendAnswer;
    },
    assistantCancelPrepared: async (id: number) => {
      reviewCalls.cancelled.push(id);
    },
    assistantApply: async (id: number, accepted: boolean[]) => {
      reviewCalls.applied.push([id, accepted]);
      if (applyAnswer instanceof Error) throw applyAnswer;
      return applyAnswer;
    },
    assistantDiscard: async (id: number) => {
      reviewCalls.discarded.push(id);
    },
    assistantTest: async () => {
      assistantCalls.tests++;
      if (assistantError) throw new Error(assistantError);
      return 'claude-x answered: “OK”.';
    },
    githubAccount: async () => {
      calls.githubCalls.push('account');
      return accountOnDisk;
    },
    githubSignIn: async () => {
      calls.githubCalls.push('signIn');
      if (signInError) throw new Error(signInError);
    },
    githubCancelSignIn: async () => {
      calls.githubCalls.push('cancel');
    },
    githubSignOut: async () => {
      calls.githubCalls.push('signOut');
      accountOnDisk = null;
    },
    githubCreateRepository: async (name: string, visibility: { kind: string }) => {
      calls.created.push(`${name} ${visibility.kind}`);
      if (createError) throw new Error(createError);
      const isPrivate = visibility.kind === 'private';
      originOnDisk = `https://github.com/ada/${name}.git`;
      return {
        fullName: `ada/${name}`,
        cloneUrl: originOnDisk,
        htmlUrl: `https://github.com/ada/${name}`,
        private: isPrivate,
      };
    },
    gitOriginUrl: async () => (gitOnDisk === null ? null : originOnDisk),
    confirmPublicRemote: async (name: string) => {
      calls.publicQuestions.push(name);
      return publicAnswer;
    },
    openInBrowser: async (url: string) => {
      calls.openedUrls.push(url);
    },
    onGitHubSignIn: async (handler: (event: SignInEvent) => void) => {
      signInHandler = handler;
      return () => {};
    },
    onGitStatusChanged: async (handler: () => void) => {
      gitStatusHandler = handler;
      return () => {};
    },
    bibliographyIndex: async (): Promise<BibliographyIndex> => bibliographyOnDisk,
    bibliographyHealth: async (): Promise<Finding[]> => [],
    onBibliographyChanged: async (handler: (index: BibliographyIndex) => void) => {
      bibliographyHandler = handler;
      return () => {};
    },
  },
}));

const {
  allowShellEscape,
  amendCommit,
  applyDiagnosticFix,
  claimCommitMessage,
  commitAndPush,
  commitAndSync,
  commitStaged,
  discardChange,
  dismissLargeFiles,
  syncChanges,
  loadMoreCommits,
  applyFindingFix,
  closeTab,
  disallowShellEscape,
  goToOutlineItem,
  jumpToDiagnostic,
  lspDiagnosticsFor,
  lspDocumentSymbols,
  lspGoToDefinition,
  lspHover,
  openBehind,
  openDocument,
  openFile,
  saveOpenFiles,
  pasteCite,
  toldOfWordPaste,
  openFolder,
  stopOpening,
  toggleCommandPalette,
  saveNow,
  savePdf,
  setRootFile,
  quickOpenPick,
  refreshOutline,
  resolveConflict,
  resolveMergeConflict,
  cancelGitHubSignIn,
  createGitHubRepository,
  ignoreOurFolder,
  initialiseRepository,
  openVerificationPage,
  openPdfLink,
  refreshGitStatus,
  setDrawerFilter,
  signInToGitHub,
  signOutOfGitHub,
  showActivityView,
  showRawLogFor,
  stageChange,
  start,
  unstageChange,
  syncTexForward,
  syncTexInverse,
  openPdfFind,
  showPane,
  jumpToLine,
  drawsFirstPage,
  toggleDrawer,
  toggleQuickOpen,
  toggleRawLog,
  trackLargeFilesWithLfs,
  triggerCompile,
  beginNamingVersion,
  cancelNamingVersion,
  clearComparison,
  nameVersion,
  startBranch,
  switchToBranch,
  startShare,
  joinSession,
  leaveLiveSession,
  toggleBranchMenu,
  comparisonTitle,
  retryComparisonWithSimplerMarkup,
  forgetAssistantKey,
  openAssistantSettings,
  refreshAssistant,
  saveAssistantSettings,
  setAssistantEnabled,
  testAssistant,
  askAssistant,
  applyReview,
  closeReview,
  cancelPrepared,
  explainWithAssistant,
  sendPrepared,
  setAssistantInspectFirst,
  toggleReviewHunk,
  assistantPaletteCommands,
  loadComparisonLog,
  compareWithPreviousCommit,
  markGraphRow,
  saveComparisonAs,
  chooseRepositoryToClone,
  cloneRepository,
  closeCloneWindow,
  goToNextPlaceholder,
  goToProblem,
  showProblems,
  refreshPlaceholders,
  loadCloneList,
  showCloneWindow,
  closeDiff,
  closeSnapshot,
  openChangeRow,
  openDiffedFile,
  openSnapshot,
  refreshSnapshots,
  restoreSnapshotFile,
  showSnapshotFile,
  reportSelection,
  startComment,
  saveComment,
  acceptCommitOffer,
  jumpToFinding,
  tell,
} = await import('./controller.svelte');
const { snapshots } = await import('./snapshots.svelte');
const { assistant, reviewFrom } = await import('./assistant.svelte');
const { comments } = await import('./comments.svelte');
const { diffView } = await import('./diffview.svelte');
const { compare, WORKING_COPY } = await import('./compare.svelte');
const { clone } = await import('./clone.svelte');
const { placeholders } = await import('./placeholders.svelte');
const { ipc } = await import('./ipc');
const { app } = await import('./state.svelte');
const { bibliography } = await import('./bibliography.svelte');
const { git } = await import('./git.svelte');
const { live } = await import('./live.svelte');
const { LiveSession } = await import('./relay/live-session');
const { github } = await import('./github.svelte');
const { allCommands, paletteCommands } = await import('./commands');
const { savedPdfSentence, startScreen } = await import('./start.svelte');
const { newProject } = await import('./templates.svelte');
const { words } = await import('./words');

/** Pretend the watcher saw `path` change, and let the controller finish reacting. */
async function fileChanged(relative: string): Promise<void> {
  fsHandler({ path: `/proj/${relative}`, exists: disk.has(relative) });
  await vi.advanceTimersByTimeAsync(0);
}

/** Files whose read is refused with this sentence, as Rust refuses one that is not UTF-8 (R7.8). */
const readRefusals = new Map<string, string>();

/** What the mocked `writeFile` does; a test swaps it to make a save fail. */
let ipcWriteFile: (path: string, contents: string) => Promise<void> = async (path, contents) => {
  calls.writes.push({ path, contents });
  disk.set(path, contents);
};

/** What `pasteCite` answers with, when it is asked: a test makes it wait to type while the answer is out. */
let pasteCiteAnswer: () => Promise<{ key: string; created: boolean }> = async () => ({ key: 'knuth1984', created: true });

/** While set, a `readFile` of that one path waits for `until`: the window in which a second request can arrive. */
let readGate: { path: string; until: Promise<void> } | null = null;

/** Called at the start of every `diffOps`, so a test can type while the diff is "running". */
let diffHook: (() => void) | null = null;

/** Type into the open buffer as the author would, without waiting for the 700 ms save. */
function type(text: string): void {
  const doc = app.activeDoc!;
  doc.ytext.insert(doc.ytext.length, text);
}

/** Same, but into a specific tab rather than whichever one is active. */
function typeInto(path: string, text: string): void {
  const doc = app.docs.get(path)!;
  doc.ytext.insert(doc.ytext.length, text);
}

const defaultWriteFile = ipcWriteFile;

beforeEach(async () => {
  vi.useFakeTimers();
  // Tabs left open by the last test still hold whatever it typed. Opening a folder now writes such
  // text out before it lets go of it (R6.2), so let that happen to the old fake disk, before the
  // disk is reset, rather than into the next test's.
  ipcWriteFile = defaultWriteFile;
  app.conflict = null;
  app.opening = null;
  openProjectAnswer = null;
  documentTitleAnswer = 'proj';
  initialProjectAnswer = null;
  engineNeverAnswers = false;
  whenStopped = () => {};
  readGate = null;
  for (const doc of app.docs.values()) {
    doc.releaseSaves();
    doc.releaseSaves('opening');
    await doc.save(false).catch(() => {});
  }
  disk.clear();
  disk.set('main.tex', 'hello');
  calls.compiles = 0;
  calls.compileFiles = [];
  calls.synctexDraft = [];
  calls.shellEscapeQuestions = 0;
  shellEscapeOnDisk = false;
  shellEscapeAnswer = false;
  calls.writes = [];
  calls.reads = [];
  calls.lsp = [];
  calls.lspStarts = 0;
  calls.logReads = 0;
  lspStartError = null;
  lspRequestAnswer = null;
  lspRequestGate = null;
  logOnDisk = '';
  synctexForwardAnswer = { page: 1, x: 10, y: 20 };
  synctexInverseAnswer = { file: 'main.tex', line: 3 };
  bibliographyOnDisk = emptyBibliography;
  gitOnDisk = { staged: [], unstaged: [], conflicted: [] };
  discardAnswer = false;
  gitVerbError = null;
  branchVerbError = null;
  tagVerbError = null;
  branchesOnDisk = [
    { name: 'main', current: true },
    { name: 'second-draft', current: false },
  ];
  branchOnDisk = { name: 'main', aheadBehind: null, unborn: false, head: 'head0' };
  diskAtLastSwitch = undefined;
  commitsOnDisk = [];
  branchOnDisk = { name: 'main', aheadBehind: null, unborn: false, head: 'head0' };
  proseOnDisk = { wordsBefore: 0, wordsAfter: 0, sections: [], paths: [], addedPaths: [] };
  commitError = null;
  syncOutcome = { kind: 'upToDate' };
  syncError = null;
  commentsSyncResult = { received: false, sent: false };
  commentsSyncError = null;
  commentsSyncCount = 0;
  largeFilesOnDisk = [];
  lfsError = null;
  initialiseError = null;
  initialiseNeedsIdentity = false;
  ourFolderIgnoredOnDisk = true;
  accountOnDisk = null;
  signInError = null;
  publicAnswer = false;
  originOnDisk = null;
  createError = null;
  calls.created = [];
  calls.publicQuestions = [];
  calls.githubCalls = [];
  calls.openedUrls = [];
  calls.gitLogPages = [];
  calls.gitStatusReads = 0;
  calls.gitVerbs = [];
  calls.discardQuestions = [];
  comparisons.asked = [];
  comparisons.simpler = [];
  comparisons.saved = [];
  comparisons.savedSimpler = [];
  comparisons.cancelled = 0;
  comparisons.logReads = 0;
  comparisonLog = '';
  assistantStatusOnDisk = { provider: null, hasKey: false, enabled: false, inspectFirst: false };
  assistantError = null;
  assistantCalls.saved = [];
  assistantCalls.enabled = [];
  assistantCalls.tests = 0;
  assistantCalls.clears = 0;
  assistant.status = null;
  assistant.selection = null;
  assistant.review = null;
  assistant.prepared = null;
  readRefusals.clear();
  calls.commentsAdded = [];
  calls.commentsResolved = [];
  commentRowsOnDisk = [];
  commentsKeptHere = false;
  assistant.asking = false;
  reviewCalls.prepared = [];
  reviewCalls.explainPrepared = [];
  reviewCalls.explainSent = [];
  explainAnswer = { cached: null };
  explainSendAnswer = 'The data file is missing.';
  assistant.answers = {};
  assistant.explaining = null;
  reviewCalls.proposed = [];
  reviewCalls.cancelled = [];
  reviewCalls.dialogUpAtSend = [];
  reviewCalls.applied = [];
  reviewCalls.discarded = [];
  proposalAnswer = { id: 1, original: '', hunks: [], unknownKeys: [] };
  applyAnswer = '';
  assistant.keyInput = '';
  assistant.message = null;
  assistant.busy = false;
  savePathAnswer = '/out/diff.pdf';
  savePdfAnswer = () => ({ name: 'a.pdf', place: ['Documents'], isNewest: true });
  compileRefused = false;
  snapshotRows = [];
  snapshotFilesOnDisk = {};
  snapshotError = null;
  restores.length = 0;
  diffAnswer = { before: 'a', after: 'b' };
  diffsAsked.length = 0;
  listAnswer = [];
  cloneAnswer = '/papers/thesis';
  parentFolderAnswer = '/papers';
  clones.asked = [];
  clones.lists = 0;
  compareAnswer = async (a, b) => ({ status: 'building', older: a, newer: b, generation: 1 });
  app.activityView = 'files';
  // The stores are module-level singletons, so a test that left a sign-in waiting would make the
  // next one start from there (S10.4b).
  github.stage = 'idle';
  github.code = null;
  github.error = null;
  github.account = undefined;
  github.created = null;
  github.createError = null;
  github.creating = false;
  app.conflict = null;
  app.notice = null;
  // Rust numbers builds from 1 in every fresh process, and these tests send 1 again and again.
  app.compile = { ...app.compile, generation: 0 };
  await start();
  await openFolder('/proj');
  calls.compiles = 0; // the open triggered one; the tests care about the ones after
  calls.reads = []; // ditto for the read the open performed
  calls.opened = ['/proj'];
  calls.openingsStopped = 0;
});

afterEach(() => vi.useRealTimers());

describe('a project whose engine setting could not be honoured (S9.4)', () => {
  afterEach(() => {
    project.engineNotice = null;
  });

  it('says so as a notice, and still opens and builds', async () => {
    project.engineNotice = 'This project asks for pdflatex, but no latexmk with pdflatex was found on this machine.';
    await openFolder('/proj');
    expect(app.notice).toBe(project.engineNotice);
    expect(app.activePath).toBe('main.tex');
    expect(calls.compiles).toBe(1);
  });

  it('shows no notice when the setting was honoured', async () => {
    await openFolder('/proj');
    expect(app.notice).toBeNull();
  });
});

describe('a project whose folders could not all be watched (R8.7)', () => {
  afterEach(() => {
    project.watchNotice = null;
    project.engineNotice = null;
  });
  const watchSentence = 'This project has more folders than your system lets programs watch, so changes that other programs make to files in some subfolders may not show up here.';

  it('still opens, and says what will be missed as a notice', async () => {
    project.watchNotice = watchSentence;
    await openFolder('/proj');
    expect(app.notice).toBe(watchSentence);
    expect(app.activePath).toBe('main.tex');
    expect(calls.compiles).toBe(1);
  });

  it('says both when the engine setting could not be honoured as well', async () => {
    project.watchNotice = watchSentence;
    project.engineNotice = 'This project asks for pdflatex, but no latexmk with pdflatex was found on this machine.';
    await openFolder('/proj');
    expect(app.notice).toContain(watchSentence);
    expect(app.notice).toContain('asks for pdflatex');
  });
});

describe('an external change to the open file', () => {
  it('lands in the CRDT and rebuilds when the buffer has nothing to lose', async () => {
    disk.set('main.tex', 'hello world');
    await fileChanged('main.tex');

    expect(app.activeDoc!.text()).toBe('hello world');
    expect(app.dirty).toBe(false);
    expect(app.conflict).toBeNull();
    expect(calls.compiles).toBe(1);
  });

  describe('which changed files rebuild the document (S4.1’s gate, at the controller)', () => {
    const originalComplete = project.documentFilesComplete;
    afterEach(() => {
      project.documentFilesComplete = originalComplete;
    });

    it('does not rebuild for a .tex file the include graph says nothing includes', async () => {
      disk.set('scratch.tex', 'notes to self');
      await fileChanged('scratch.tex');
      expect(calls.compiles).toBe(0);
    });

    it('rebuilds for a .tex file the document does include, and for a .bib', async () => {
      project.documentFiles = ['main.tex', 'sections/results.tex'];
      disk.set('sections/results.tex', 'changed elsewhere');
      await fileChanged('sections/results.tex');
      expect(calls.compiles).toBe(1);

      disk.set('refs.bib', '@book{a,}');
      await fileChanged('refs.bib');
      expect(calls.compiles).toBe(2);
      project.documentFiles = ['main.tex'];
    });

    it('rebuilds for any .tex file when the graph could not be fully resolved', async () => {
      project.documentFilesComplete = false;
      disk.set('scratch.tex', 'maybe included through a macro');
      await fileChanged('scratch.tex');
      expect(calls.compiles).toBe(1);
    });
  });

  it('is ignored when the disk already matches the buffer', async () => {
    await fileChanged('main.tex');
    expect(app.conflict).toBeNull();
    expect(calls.writes).toHaveLength(0);
  });

  it('asks instead of merging when the buffer is dirty, and writes nothing while it asks', async () => {
    type(' there');
    disk.set('main.tex', 'hello world');
    await fileChanged('main.tex');

    expect(app.conflict).toEqual({ path: 'main.tex', diskText: 'hello world' });
    // The buffer is untouched: no merge happened.
    expect(app.activeDoc!.text()).toBe('hello there');

    // The heart of the loop. The 700 ms debounce was armed by the keystrokes above; if it
    // fires while the bar is up it overwrites the disk and answers for the author.
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.writes).toHaveLength(0);
    expect(disk.get('main.tex')).toBe('hello world');
    expect(calls.compiles).toBe(0);
  });

  // Review finding R4.6: typing while the diff ran, three times over, used to leave the buffer
  // clean-looking and let the next autosave overwrite what the other program had written.
  it('asks, and never overwrites the disk, when the author kept typing while the change was being applied', async () => {
    diffHook = () => type('!');
    disk.set('main.tex', 'hello world');
    await fileChanged('main.tex');
    diffHook = null;

    expect(app.conflict).toEqual({ path: 'main.tex', diskText: 'hello world' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.writes).toHaveLength(0);
    expect(disk.get('main.tex')).toBe('hello world');
  });

  // Review finding R4.5, through the controller: the notice appears, and goes when the disk works.
  it('says so when a save fails and takes the message back once it works', async () => {
    const working = ipcWriteFile;
    let failing = true;
    ipcWriteFile = async (path, contents) => {
      if (failing) throw new Error('No space left on device');
      return working(path, contents);
    };
    type(' there');
    await vi.advanceTimersByTimeAsync(700);
    expect(app.notice).toContain('Could not save main.tex');
    expect(app.notice).toContain('No space left on device');
    expect(app.dirty).toBe(true);

    failing = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(app.notice).toBeNull();
    expect(app.dirty).toBe(false);
    expect(disk.get('main.tex')).toBe('hello there');
    ipcWriteFile = working;
  });

  it('does not lose the buffer when the file is deleted underneath it', async () => {
    type(' there');
    disk.delete('main.tex');
    await fileChanged('main.tex');

    expect(app.activeDoc!.text()).toBe('hello there');
    expect(app.notice).toContain('no longer on disk');
    expect(app.conflict).toBeNull();
    // Unsaved edits to a file that no longer exists get written back rather than dropped.
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('main.tex')).toBe('hello there');
  });
});

describe('multi-document tabs (S2.3)', () => {
  beforeEach(() => {
    disk.set('sections/results.tex', 'Results.');
  });

  it('opening a second file adds a tab without touching the first', async () => {
    type(' there'); // dirty main.tex, unsaved

    await openFile('sections/results.tex');

    expect(app.openTabs).toEqual(['main.tex', 'sections/results.tex']);
    expect(app.activePath).toBe('sections/results.tex');
    // The first tab's buffer is untouched — opening a second file must not save, reload, or
    // otherwise disturb what the author was in the middle of typing.
    expect(app.docs.get('main.tex')!.text()).toBe('hello there');
    expect(app.dirtyPaths.has('main.tex')).toBe(true);
    expect(calls.writes).toHaveLength(0);
  });

  it('switching back to an already-open tab does not re-read the file from disk', async () => {
    await openFile('sections/results.tex');
    calls.reads = [];

    await openFile('main.tex');
    expect(app.activePath).toBe('main.tex');
    expect(calls.reads).toEqual([]);

    await openFile('sections/results.tex');
    expect(app.activePath).toBe('sections/results.tex');
    expect(calls.reads).toEqual([]);
  });

  it('closing a tab flushes its unsaved edit, then activates a neighbour', async () => {
    await openFile('sections/results.tex');
    type(' two'); // dirty the now-active results.tex

    await closeTab('sections/results.tex');

    expect(disk.get('sections/results.tex')).toBe('Results. two');
    expect(app.openTabs).toEqual(['main.tex']);
    expect(app.activePath).toBe('main.tex');
    expect(app.dirtyPaths.has('sections/results.tex')).toBe(false);
  });

  it('compiling saves every open tab, not only the active one', async () => {
    await openFile('sections/results.tex');
    // main.tex is a background tab now; dirty it without switching back to it.
    typeInto('main.tex', ' there');
    type(' too'); // and the active tab, results.tex

    await triggerCompile();

    expect(disk.get('main.tex')).toBe('hello there');
    expect(disk.get('sections/results.tex')).toBe('Results. too');
    expect(app.dirtyPaths.size).toBe(0);
    expect(calls.compiles).toBe(1);
  });

  it('an external conflict on a background tab brings that tab to the front to ask about it', async () => {
    await openFile('sections/results.tex');
    typeInto('main.tex', ' there'); // dirty the background tab
    disk.set('main.tex', 'hello world'); // and move the disk on underneath it

    fsHandler({ path: '/proj/main.tex', exists: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(app.conflict).toEqual({ path: 'main.tex', diskText: 'hello world' });
    expect(app.activePath).toBe('main.tex'); // brought forward so the bar makes sense
    expect(app.docs.get('main.tex')!.text()).toBe('hello there'); // nothing was merged
  });
});

describe('compile progress (S2.2)', () => {
  it('shows the latest engine line while a build runs, and clears it once the build ends', () => {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    expect(app.compile.progress).toBeNull();

    compileHandler({ status: 'progress', generation: 1, message: 'Downloading amsmath.sty' });
    expect(app.compile.progress).toBe('Downloading amsmath.sty');

    compileHandler({ status: 'progress', generation: 1, message: 'Downloading hyperref.sty' });
    expect(app.compile.progress).toBe('Downloading hyperref.sty');

    compileHandler({
      status: 'finished',
      generation: 1,
      success: true,
      pdfPath: null,
      logPath: null,
      diagnostics: [],
      durationMs: 10,
      stderr: 'Downloading amsmath.sty\nDownloading hyperref.sty\n',
    });
    expect(app.compile.progress).toBeNull();
  });

  it('counts the parts being fetched, and starts again with the next build (S17.14)', () => {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    compileHandler({ status: 'progress', generation: 1, message: 'Downloading a.sty' });
    compileHandler({ status: 'progress', generation: 1, message: 'Downloading b.sty' });
    expect(app.compile.partsFetched).toBe(2);
    // Said again for each attempt at a part that does not come.
    compileHandler({ status: 'progress', generation: 1, message: 'Downloading b.sty' });
    compileHandler({ status: 'progress', generation: 1, message: 'Downloading b.sty' });
    expect(app.compile.partsFetched).toBe(2);
    compileHandler({ status: 'started', generation: 2, rootFile: 'main.tex' });
    expect(app.compile.partsFetched).toBe(0);
    compileHandler({ status: 'progress', generation: 2, message: 'Downloading b.sty' });
    expect(app.compile.partsFetched).toBe(1);
  });

  it('a later refusal is not given the reason of an earlier one', async () => {
    compileHandler({ status: 'failed', generation: 6, message: 'x', reason: 'needsInternetOnce' });
    compileRefused = true;
    await triggerCompile();
    expect([app.compile.phase, app.compile.reason]).toEqual(['failed', null]);
    compileRefused = false;
    compileHandler({ status: 'failed', generation: 7, message: 'x', reason: 'needsInternetOnce' });
    openProjectAnswer = Promise.resolve({ ...project, rootFile: null });
    await openFolder('/other');
    expect(app.compile.reason).toBeNull();
  });

  it('says the internet is needed once, and shows no engine message (S17.14)', () => {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    compileHandler({ status: 'failed', generation: 1, message: 'The first PDF needs the internet.', reason: 'needsInternetOnce' });
    expect([app.compile.phase, app.compile.reason, app.compile.stderr]).toEqual(['failed', 'needsInternetOnce', '']);
    // And it is over with the next build, whatever that one says.
    compileHandler({ status: 'started', generation: 2, rootFile: 'main.tex' });
    expect(app.compile.reason).toBeNull();
    compileHandler({ status: 'failed', generation: 2, message: 'No TeX engine is available.', reason: null });
    expect(app.compile.reason).toBeNull();
  });

  it('ignores a progress line from a build that a newer request has already superseded', () => {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    compileHandler({ status: 'started', generation: 2, rootFile: 'main.tex' });

    // A line from the cancelled build 1 arriving late must not overwrite build 2's state.
    compileHandler({ status: 'progress', generation: 1, message: 'stale line' });
    expect(app.compile.progress).toBeNull();

    compileHandler({ status: 'progress', generation: 2, message: 'current line' });
    expect(app.compile.progress).toBe('current line');
  });
});

describe('shell escape by consent (S9.8)', () => {
  it('reads the folder\'s consent when the folder opens', async () => {
    expect(app.shellEscapeAllowed).toBe(false);
    shellEscapeOnDisk = true;
    await openFolder('/proj');
    expect(app.shellEscapeAllowed).toBe(true);
  });

  it('asks first, and a "not now" changes nothing and builds nothing', async () => {
    shellEscapeAnswer = false;
    await allowShellEscape();
    expect(calls.shellEscapeQuestions).toBe(1);
    expect(shellEscapeOnDisk).toBe(false);
    expect(app.shellEscapeAllowed).toBe(false);
    expect(calls.compiles).toBe(0);
  });

  it('records a yes for this folder and builds again with it', async () => {
    shellEscapeAnswer = true;
    await allowShellEscape();
    expect(shellEscapeOnDisk).toBe(true);
    expect(app.shellEscapeAllowed).toBe(true);
    expect(calls.compiles).toBe(1);

    await allowShellEscape();
    expect(calls.shellEscapeQuestions, 'already allowed: nothing to ask').toBe(1);
  });

  it('takes it back without a question', async () => {
    shellEscapeAnswer = true;
    await allowShellEscape();
    await disallowShellEscape();
    expect(calls.shellEscapeQuestions).toBe(1);
    expect(shellEscapeOnDisk).toBe(false);
    expect(app.shellEscapeAllowed).toBe(false);
  });
});

describe('the draft preview (S9.9)', () => {
  const finished = (generation: number, success: boolean): CompileEvent => ({
    status: 'finished',
    generation,
    success,
    pdfPath: success ? '/proj/.abstract-tex/build/main.pdf' : null,
    logPath: null,
    diagnostics: [],
    durationMs: 3300,
    stderr: '',
  });
  const draft = (generation: number): CompileEvent => ({
    status: 'draft',
    generation,
    chapter: 'chapters/03-method',
    pdfPath: '/proj/.abstract-tex/draft/build/main.pdf',
    durationMs: 2060,
  });

  it('asks Rust to draft the file being edited', async () => {
    await triggerCompile();
    expect(app.activePath).toBe('main.tex');
    expect(calls.compileFiles.at(-1)).toBe('main.tex');
  });

  it('shows the draft while the full build runs, then the full PDF in its place', () => {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    compileHandler(draft(1));
    expect(app.pdfUrl).toContain('/draft/build/main.pdf');
    expect(app.pdfDraftOf).toBe('chapters/03-method');

    compileHandler(finished(1, true));
    expect(app.pdfUrl).toContain('/build/main.pdf');
    expect(app.pdfUrl).not.toContain('/draft/');
    expect(app.pdfDraftOf).toBeNull();
  });

  it('never lets a draft replace a finished build, nor a superseded build put one on screen', () => {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    compileHandler(finished(1, true));
    const full = app.pdfUrl;
    compileHandler(draft(1)); // late: Rust promises this cannot happen; the screen agrees anyway
    expect(app.pdfUrl).toBe(full);

    compileHandler({ status: 'started', generation: 2, rootFile: 'main.tex' });
    compileHandler({ status: 'started', generation: 3, rootFile: 'main.tex' });
    compileHandler(draft(2));
    expect(app.pdfUrl).toBe(full);
    expect(app.pdfDraftOf).toBeNull();
  });

  it('puts the last full PDF back when the build the draft stood in for fails', () => {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    compileHandler(finished(1, true));
    const full = app.pdfUrl;

    compileHandler({ status: 'started', generation: 2, rootFile: 'main.tex' });
    compileHandler(draft(2));
    compileHandler(finished(2, false));
    expect(app.pdfUrl).toBe(full);
    expect(app.pdfDraftOf).toBeNull();
  });

  it('searches the SyncTeX of whichever PDF is on screen', async () => {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    await syncTexForward('main.tex', 3);
    compileHandler(draft(1));
    await syncTexForward('main.tex', 3);
    await syncTexInverse(1, 10, 20);
    compileHandler(finished(1, true));
    await syncTexInverse(1, 10, 20);
    expect(calls.synctexDraft).toEqual([false, true, true, false]);
  });
});

describe('resolving a conflict', () => {
  beforeEach(async () => {
    type(' there');
    disk.set('main.tex', 'hello world');
    await fileChanged('main.tex');
    expect(app.conflict).not.toBeNull();
  });

  it('"keep mine" overwrites the disk with the buffer', async () => {
    await resolveConflict('keep-mine');
    expect(app.conflict).toBeNull();
    expect(disk.get('main.tex')).toBe('hello there');
    expect(app.activeDoc!.text()).toBe('hello there');
    expect(app.dirty).toBe(false);
  });

  it('"load from disk" keeps the question open when typing overtakes the load', async () => {
    diffHook = () => type('!');
    await resolveConflict('load-disk');
    diffHook = null;

    expect(app.conflict).toEqual({ path: 'main.tex', diskText: 'hello world' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.writes).toHaveLength(0); // nothing answered it for the author
    expect(calls.compiles).toBe(0);
  });

  it('"load from disk" takes the disk version into the buffer and rebuilds', async () => {
    await resolveConflict('load-disk');
    expect(app.conflict).toBeNull();
    expect(app.activeDoc!.text()).toBe('hello world');
    expect(app.dirty).toBe(false);
    expect(calls.writes).toHaveLength(0);
    expect(calls.compiles).toBe(1);
  });

  it('resumes normal saving once answered', async () => {
    await resolveConflict('load-disk');
    type('!');
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('main.tex')).toBe('hello world!');
  });
});

describe('quick open (S2.4)', () => {
  it('toggles, and picking a file opens it and puts the list away', async () => {
    disk.set('sections/results.tex', 'Results.');
    toggleQuickOpen();
    expect(app.quickOpenVisible).toBe(true);
    toggleQuickOpen();
    expect(app.quickOpenVisible).toBe(false);

    toggleQuickOpen();
    await quickOpenPick('sections/results.tex');
    expect(app.quickOpenVisible).toBe(false);
    expect(app.activePath).toBe('sections/results.tex');
    expect(app.openTabs).toEqual(['main.tex', 'sections/results.tex']);
  });

  it('does nothing without a project open', () => {
    app.project = null; // a list of the files in no folder would be an empty box
    toggleQuickOpen();
    expect(app.quickOpenVisible).toBe(false);
  });
});

describe('diagnostics (S2.7)', () => {
  const underscore = {
    title: '_ used outside maths',
    explanation: '`_` means "subscript" and only works inside maths mode.',
    line: 87,
    file: 'main.tex',
    openFiles: ['main.tex'],
    severity: 'error' as const,
    rule: 'missing-dollar',
    rawMessage: 'Missing $ inserted.',
    fix: { description: 'Escape as \\_', find: '_', replace: '\\_' },
  };
  const citation = {
    title: '`knuth1984` is cited but not in the bibliography',
    explanation: 'No entry with the key `knuth1984` was found.',
    line: 7,
    file: 'main.tex',
    openFiles: ['main.tex'],
    severity: 'warning' as const,
    rule: 'undefined-citation',
    rawMessage: "Citation `knuth1984' on page 1 undefined on input line 7.",
    fix: null,
  };

  function finished(success: boolean, diagnostics: Array<typeof underscore | typeof citation>) {
    compileHandler({ status: 'started', generation: 1, rootFile: 'main.tex' });
    compileHandler({
      status: 'finished',
      generation: 1,
      success,
      pdfPath: success ? '/proj/.abstract-tex/build/main.pdf' : null,
      logPath: '/proj/.abstract-tex/build/main.log',
      diagnostics,
      durationMs: 10,
      stderr: '',
    });
  }

  it('a failed build opens the drawer with the sentence, never the raw log', () => {
    finished(false, [underscore]);
    expect(app.drawerOpen).toBe(true);
    expect(app.showRawLog).toBe(false);
    expect(app.errorCount).toBe(1);
    expect(app.warningCount).toBe(0);
    expect(app.compile.diagnostics[0]!.title).toBe('_ used outside maths');
  });

  it('a clean build with warnings stays quiet but counts them', () => {
    finished(true, [citation]);
    expect(app.drawerOpen).toBe(false); // never shouting when the PDF was produced
    expect(app.warningCount).toBe(1);
    expect(app.errorCount).toBe(0);
  });

  it('jumping to a diagnostic brings its own file to the front first', async () => {
    disk.set('notes.tex', 'notes');
    await openFile('notes.tex');
    expect(app.activePath).toBe('notes.tex');

    await jumpToDiagnostic(underscore);
    expect(app.activePath).toBe('main.tex');
    expect(app.jumpRequest?.line).toBe(87);
  });

  it('jumping to a diagnostic in a different file opens that file, not the root (S5.6 wiring)', async () => {
    disk.set('chapters/intro.tex', 'text\n');
    await jumpToDiagnostic({ ...underscore, file: 'chapters/intro.tex', openFiles: ['chapters/intro.tex'], line: 1 });
    expect(app.activePath).toBe('chapters/intro.tex');
    expect(app.jumpRequest?.line).toBe(1);
  });

  it('a diagnostic with no file at all falls back to the root file', async () => {
    disk.set('notes.tex', 'notes');
    await openFile('notes.tex');
    await jumpToDiagnostic({ ...underscore, file: null, openFiles: [] });
    expect(app.activePath).toBe('main.tex');
  });

  it('a lost letter goes to the first line it is written on (S20.8)', async () => {
    disk.set('chapters/said.tex', 'one\n% “ in a comment\nsaid “hi”\n');
    const file = { file: 'chapters/said.tex', openFiles: ['chapters/said.tex'] };
    const lost = { ...underscore, ...file, severity: 'warning' as const, line: null, rule: 'lost-letter', letter: '“', fix: null };
    await jumpToDiagnostic(lost);
    expect(app.activePath).toBe('chapters/said.tex');
    expect(app.jumpRequest?.line).toBe(3);
  });

  it('a lost letter that is not typed in the text says so, and goes nowhere (S20.8)', async () => {
    disk.set('chapters/dash.tex', 'one\n\\textemdash\n');
    const before = app.jumpRequest;
    const file = { file: 'chapters/dash.tex', openFiles: ['chapters/dash.tex'] };
    const lost = { ...underscore, ...file, severity: 'warning' as const, line: null, rule: 'lost-letter', letter: '—', fix: null };
    await jumpToDiagnostic(lost);
    expect(app.jumpRequest).toBe(before);
    expect(app.notice).toBe(words.lostLetters.notTyped);
  });

  it('a lost letter in a file that cannot be opened does not blame the letter (S20.10)', async () => {
    const file = { file: 'chapters/gone.tex', openFiles: ['chapters/gone.tex'] };
    const lost = { ...underscore, ...file, severity: 'warning' as const, line: null, rule: 'lost-letter', letter: '“', fix: null };
    app.notice = null;
    await jumpToDiagnostic(lost);
    expect(app.notice).not.toBe(words.lostLetters.notTyped);
  });

  it('a diagnostic with no line goes nowhere', async () => {
    const before = app.jumpRequest;
    await jumpToDiagnostic({ ...underscore, line: null });
    expect(app.jumpRequest).toBe(before);
  });

  // E1. `l.4260` is a line of `babel.sty`; the author's file is the next one down TeX's stack. The
  // card opens that file, and does not jump anywhere in it, because no line of it is known.
  it('a package error opens the author\'s file beneath it, and jumps to no line', async () => {
    disk.set('notes.tex', 'notes');
    await openFile('notes.tex');
    const before = app.jumpRequest;
    await jumpToDiagnostic({ ...underscore, file: 'babel.sty', openFiles: ['main.tex', 'babel.sty'], line: 4260 });
    expect(app.activePath).toBe('main.tex');
    expect(app.jumpRequest).toBe(before);
  });
});

describe('applying a diagnostic fix (S6.2)', () => {
  const withAmpersand = {
    title: '`&` used outside a table',
    explanation: 'If you meant a literal ampersand, write `\\&` instead.',
    line: 3,
    file: 'main.tex',
    openFiles: ['main.tex'],
    severity: 'error' as const,
    rule: 'misplaced-alignment-tab',
    rawMessage: 'Misplaced alignment tab character &.',
    fix: { description: 'Escape as \\&', find: '&', replace: '\\&' },
  };

  /** `main.tex` is already open by the outer `beforeEach` (`openFolder` opens the root file),
   * so replacing `disk`'s copy would not be seen — a fix always acts on the live buffer, the
   * same as any other edit. Setting the already-open document's own text is what a real external
   * change to that content would look like. */
  function setMainTexBuffer(text: string): void {
    const doc = app.docs.get('main.tex')!;
    doc.ytext.delete(0, doc.ytext.length);
    doc.ytext.insert(0, text);
  }

  beforeEach(() => {
    setMainTexBuffer('one\ntwo\nSalt & pepper.\n');
  });

  it('finds the file, edits it through the CRDT, and saves it on the usual debounce', async () => {
    const applied = await applyDiagnosticFix(withAmpersand);
    expect(applied).toBe(true);
    expect(app.activePath).toBe('main.tex');
    expect(app.jumpRequest?.line).toBe(3);

    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('main.tex')).toBe('one\ntwo\nSalt \\& pepper.\n');
  });

  it('opens the file first when the fix belongs to a tab that is not open yet', async () => {
    disk.set('chapters/intro.tex', 'Salt & pepper.\n');
    const applied = await applyDiagnosticFix({
      ...withAmpersand,
      file: 'chapters/intro.tex',
      openFiles: ['chapters/intro.tex'],
      line: 1,
    });
    expect(applied).toBe(true);
    expect(app.activePath).toBe('chapters/intro.tex');
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('chapters/intro.tex')).toBe('Salt \\& pepper.\n');
  });

  it('declines, and leaves a notice, when the named line does not hold the fix anymore', async () => {
    setMainTexBuffer('one\ntwo\nnothing to escape here\n');
    const applied = await applyDiagnosticFix(withAmpersand);
    expect(applied).toBe(false);
    expect(app.notice).toContain('main.tex');
  });

  it('does nothing for a diagnostic with no fix', async () => {
    const applied = await applyDiagnosticFix({ ...withAmpersand, fix: null });
    expect(applied).toBe(false);
  });

  // E1. A package's line number is not a line of the author's file, so a fix aimed at it would
  // edit text the error is not about. Nothing is changed, and nothing is said: there was no edit.
  it('does not apply a fix to a line that belongs to a package file', async () => {
    const applied = await applyDiagnosticFix({
      ...withAmpersand,
      file: 'pkg.sty',
      openFiles: ['main.tex', 'pkg.sty'],
      line: 3,
    });
    expect(applied).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('main.tex')).not.toContain('\\&');
  });

  it('does nothing for a diagnostic with no file and no project root to fall back to', async () => {
    app.project = null;
    const applied = await applyDiagnosticFix({ ...withAmpersand, file: null, openFiles: [] });
    expect(applied).toBe(false);
  });
});

describe('applying a bibliography finding fix (S8.8)', () => {
  const linkedNotNamed: Finding = {
    rule: 'linked-not-named',
    severity: 'error',
    message: "'zotero/Thesis.bib' is linked but the document does not name it.",
    jump: { kind: 'texLine', file: 'main.tex', line: 2 },
    fix: {
      description: 'Add zotero/Thesis to \\bibliography',
      find: '\\bibliography{references}',
      replace: '\\bibliography{references,zotero/Thesis}',
    },
  };

  function setMainTexBuffer(text: string): void {
    const doc = app.docs.get('main.tex')!;
    doc.ytext.delete(0, doc.ytext.length);
    doc.ytext.insert(0, text);
  }

  it('edits the named line through the CRDT, the same way a diagnostic fix does', async () => {
    setMainTexBuffer('\\cite{zot2020}\n\\bibliography{references}\n');
    const applied = await applyFindingFix(linkedNotNamed);
    expect(applied).toBe(true);
    expect(app.jumpRequest?.line).toBe(2);
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('main.tex')).toBe('\\cite{zot2020}\n\\bibliography{references,zotero/Thesis}\n');
  });

  it('declines with a notice when the line changed since the index was built', async () => {
    setMainTexBuffer('\\cite{zot2020}\n\\bibliography{other}\n');
    expect(await applyFindingFix(linkedNotNamed)).toBe(false);
    expect(app.notice).toContain('main.tex');
  });

  it('does nothing for a finding with no fix, or one that does not point at a .tex line', async () => {
    expect(await applyFindingFix({ ...linkedNotNamed, fix: null })).toBe(false);
    expect(await applyFindingFix({ ...linkedNotNamed, jump: { kind: 'missingFile', file: 'zotero/Thesis.bib' } })).toBe(
      false,
    );
  });
});

describe('the drawer v1 (S6.3)', () => {
  const underscore = {
    title: '_ used outside maths',
    explanation: '`_` means "subscript" and only works inside maths mode.',
    line: 59,
    file: 'sections/background.tex',
    openFiles: ['main.tex', 'sections/background.tex'],
    severity: 'error' as const,
    rule: 'missing-dollar',
    rawMessage: 'Missing $ inserted.',
    fix: { description: 'Escape as \\_', find: '_', replace: '\\_' },
  };

  function finished(generation: number, success: boolean, diagnostics: Array<typeof underscore>) {
    compileHandler({ status: 'started', generation, rootFile: 'main.tex' });
    compileHandler({
      status: 'finished',
      generation,
      success,
      pdfPath: success ? '/proj/.abstract-tex/build/main.pdf' : null,
      logPath: '/proj/.abstract-tex/build/main.log',
      diagnostics,
      durationMs: 10,
      stderr: '',
    });
  }

  beforeEach(() => {
    app.drawerOpen = false;
    app.showRawLog = false;
    app.rawLogFocus = null;
    setDrawerFilter({ severity: 'all', activeFileOnly: false });
  });

  it("a card's \"Raw log\" opens the drawer on the raw view, pointed at that diagnostic's own words", async () => {
    logOnDisk = 'This is XeTeX\n! Missing $ inserted.\nl.59 A stray underscore_\n';
    finished(1, false, [underscore]);
    app.drawerOpen = false; // the author closed it; the button must reopen it

    await showRawLogFor(underscore);
    expect(app.drawerOpen).toBe(true);
    expect(app.showRawLog).toBe(true);
    expect(app.rawLog).toBe(logOnDisk);
    expect(app.rawLogFocus?.rawMessage).toBe('Missing $ inserted.');
  });

  it('asking for the same card twice is two distinct requests, so the view scrolls back to it', async () => {
    await showRawLogFor(underscore);
    const first = app.rawLogFocus!.nonce;
    await showRawLogFor(underscore);
    expect(app.rawLogFocus!.nonce).toBeGreaterThan(first);
  });

  it('re-reads the log when a build finishes while the raw view is open (regression: it showed the old log)', async () => {
    logOnDisk = 'first build';
    finished(1, false, [underscore]);
    await toggleRawLog();
    expect(app.rawLog).toBe('first build');

    logOnDisk = 'second build';
    finished(2, false, [underscore]);
    await vi.advanceTimersByTimeAsync(0);
    expect(app.showRawLog).toBe(true);
    expect(app.rawLog).toBe('second build');
  });

  it('a finished build drops the highlight request, whose words belonged to the log it replaced', async () => {
    await showRawLogFor(underscore);
    expect(app.rawLogFocus).not.toBeNull();
    finished(2, false, [underscore]);
    expect(app.rawLogFocus).toBeNull();
  });

  it('a clean build leaves the raw view and does not re-read a log nobody is looking at', async () => {
    finished(1, false, [underscore]);
    await toggleRawLog();
    expect(calls.logReads).toBe(1);
    finished(2, true, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(app.showRawLog).toBe(false);
    expect(app.drawerOpen).toBe(false);
    expect(calls.logReads).toBe(1);
  });

  it('a failed build with the raw view closed does not read the log either — it is never the default', async () => {
    finished(1, false, [underscore]);
    await vi.advanceTimersByTimeAsync(0);
    expect(app.drawerOpen).toBe(true);
    expect(app.showRawLog).toBe(false);
    expect(calls.logReads).toBe(0);
  });

  it('opening another project forgets the previous one\'s raw log', async () => {
    logOnDisk = 'old project';
    await toggleRawLog();
    expect(app.rawLog).toBe('old project');
    await openFolder('/other');
    expect(app.showRawLog).toBe(false);
    expect(app.rawLog).toBe('');
    expect(app.rawLogFocus).toBeNull();
  });

  it('setDrawerFilter changes one part and keeps the rest', () => {
    setDrawerFilter({ severity: 'errors' });
    expect(app.drawerFilter).toEqual({ severity: 'errors', activeFileOnly: false });
    setDrawerFilter({ activeFileOnly: true });
    expect(app.drawerFilter).toEqual({ severity: 'errors', activeFileOnly: true });
  });

  it('the filter survives a new build — an author chasing errors is still chasing them', () => {
    setDrawerFilter({ severity: 'errors' });
    finished(1, false, [underscore]);
    expect(app.drawerFilter.severity).toBe('errors');
  });

  it('toggleDrawer flips the drawer, and both it and the raw log are palette commands', () => {
    expect(app.drawerOpen).toBe(false);
    toggleDrawer();
    expect(app.drawerOpen).toBe(true);
    toggleDrawer();
    expect(app.drawerOpen).toBe(false);

    const ids = allCommands().map((c) => c.id);
    expect(ids).toContain('toggle-drawer');
    expect(ids).toContain('show-raw-log');
  });

  it('the "Show raw log" command reaches the log with the drawer closed, in one action', async () => {
    logOnDisk = 'the log';
    allCommands().find((c) => c.id === 'show-raw-log')!.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.drawerOpen).toBe(true);
    expect(app.showRawLog).toBe(true);
    expect(app.rawLog).toBe('the log');
  });
});

describe('the language server (S3.2)', () => {
  /** Only the document-sync messages, in order, for readable assertions. */
  const methods = () => calls.lsp.map((c) => c.method);

  it('starts when a project opens and tells the server about the first file', async () => {
    expect(calls.lspStarts).toBe(1);
    expect(app.lspReady).toBe(true);
    expect(app.lspMessage).toBeNull();

    const opens = calls.lsp.filter((c) => c.method === 'textDocument/didOpen');
    expect(opens).toHaveLength(1);
    expect(opens[0]?.params.textDocument).toMatchObject({
      uri: 'file:///proj/main.tex',
      languageId: 'latex',
      version: 1,
      text: 'hello',
    });
  });

  it('opening another tab opens it on the server too', async () => {
    disk.set('sections/results.tex', 'Results.');
    calls.lsp = [];
    await openFile('sections/results.tex');

    const opens = calls.lsp.filter((c) => c.method === 'textDocument/didOpen');
    expect(opens[0]?.params.textDocument.uri).toBe('file:///proj/sections/results.tex');
  });

  // Found on the paper walk (10 Nov 2026): a line inserted from outside left the Outline doubled
  // until the next keystroke, because only a *save* told the server, and an outside change is not one.
  it('an outside change to the file is sent to the server too', async () => {
    calls.lsp = [];
    disk.set('main.tex', 'hello world');
    await fileChanged('main.tex');

    const change = calls.lsp.find((c) => c.method === 'textDocument/didChange');
    expect(change?.params.contentChanges[0].text).toBe('hello world');
    expect(change?.params.textDocument.version).toBe(2);
  });

  it('taking the disk version in a conflict sends it to the server too', async () => {
    type(' there');
    disk.set('main.tex', 'hello world');
    await fileChanged('main.tex');
    expect(app.conflict).not.toBeNull();
    calls.lsp = [];

    await resolveConflict('load-disk');

    const change = calls.lsp.find((c) => c.method === 'textDocument/didChange');
    expect(change?.params.contentChanges[0].text).toBe('hello world');
  });

  it('a save sends the new text and then didSave, with a higher version', async () => {
    calls.lsp = [];
    type(' there');
    await vi.advanceTimersByTimeAsync(700); // the debounced save

    expect(methods()).toEqual(['textDocument/didChange', 'textDocument/didSave']);
    const change = calls.lsp[0]!;
    expect(change.params.textDocument.version).toBe(2);
    expect(change.params.contentChanges[0].text).toBe('hello there');
  });

  it('closing a tab closes it on the server', async () => {
    disk.set('notes.tex', 'notes');
    await openFile('notes.tex');
    calls.lsp = [];
    await closeTab('notes.tex');

    const closes = calls.lsp.filter((c) => c.method === 'textDocument/didClose');
    expect(closes[0]?.params.textDocument.uri).toBe('file:///proj/notes.tex');
  });

  /** The reason the restart path exists: a fresh TexLab has never heard of these files, and
   * carrying on from the old version numbers would leave the two permanently out of step. */
  it('re-opens every document at version 1 after the server restarts', async () => {
    disk.set('notes.tex', 'notes');
    await openFile('notes.tex');
    type(' more'); // bump main.tex past version 1
    await vi.advanceTimersByTimeAsync(700);
    calls.lsp = [];

    lspHandler({ kind: 'restarted', restarts: 1 });
    await vi.advanceTimersByTimeAsync(0);

    const reopened = calls.lsp.filter((c) => c.method === 'textDocument/didOpen');
    expect(reopened.map((c) => c.params.textDocument.uri)).toEqual([
      'file:///proj/main.tex',
      'file:///proj/notes.tex',
    ]);
    for (const open of reopened) {
      expect(open.params.textDocument.version).toBe(1);
    }
    // And the latest text, not what the file was first opened with. `notes.tex` was the active
    // tab when ' more' was typed, so it is the one that changed.
    expect(reopened[1]?.params.textDocument.text).toBe('notes more');
    expect(reopened[0]?.params.textDocument.text).toBe('hello');
    expect(app.lspReady).toBe(true);
  });

  it('a stopped server is reported quietly and stops further traffic', async () => {
    lspHandler({ kind: 'stopped', message: 'TexLab crashed 5 times' });
    calls.lsp = [];

    expect(app.lspReady).toBe(false);
    expect(app.lspMessage).toBe('TexLab crashed 5 times');
    // A notice is for something the author must act on; losing completion is not that.
    expect(app.notice).toBeNull();

    type(' more');
    await vi.advanceTimersByTimeAsync(700);
    expect(calls.lsp).toHaveLength(0);
  });

  /** The commitment that matters most here: DESIGN.md §2 number 6. No TexLab, no language
   * features — and everything else works exactly as before. */
  it('opens the project and compiles normally when TexLab is missing', async () => {
    lspStartError = 'No TexLab binary found. Run `pnpm fetch-lsp`.';
    calls.lsp = [];
    await openFolder('/proj');

    expect(app.lspReady).toBe(false);
    expect(app.lspMessage).toContain('No TexLab binary found');
    expect(app.notice).toBeNull(); // not raised at the author
    expect(calls.lsp).toHaveLength(0); // nothing sent to a server that is not there

    // The editor is fully alive: the file opened, and typing still saves and rebuilds.
    expect(app.activePath).toBe('main.tex');
    calls.compiles = 0;
    type(' there');
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('main.tex')).toBe('hello there');
    expect(calls.compiles).toBe(1);
  });
});

describe('hover, go-to-definition, document symbols (S3.3c)', () => {
  it('lspHover asks the server and returns its answer', async () => {
    lspRequestAnswer = { contents: 'undefined command' };
    const hover = await lspHover('main.tex', 0, 1);
    expect(hover).toEqual({ contents: 'undefined command' });
  });

  it('lspHover returns null with no project open', async () => {
    // `openFolder`/`start` in `beforeEach` already opened /proj; simulate "no project" the way
    // the rest of this file does not need to for its other tests, by clearing it directly.
    app.project = null;
    expect(await lspHover('main.tex', 0, 0)).toBeNull();
  });

  it('lspHover returns null when the server is not ready', async () => {
    lspHandler({ kind: 'stopped', message: 'gone' });
    expect(await lspHover('main.tex', 0, 0)).toBeNull();
  });

  it('lspGoToDefinition moves the cursor within the same file', async () => {
    lspRequestAnswer = {
      uri: 'file:///proj/main.tex',
      range: { start: { line: 3, character: 0 }, end: { line: 3, character: 5 } },
    };
    const found = await lspGoToDefinition('main.tex', 0, 0);

    expect(found).toBe(true);
    expect(app.activePath).toBe('main.tex');
    expect(app.jumpRequest?.line).toBe(4); // LSP's 0-based line 3 -> CodeMirror's 1-based line 4
  });

  it('lspGoToDefinition opens the target file when the definition is elsewhere', async () => {
    disk.set('sections/results.tex', 'Results.\nSee \\label{fig:one}\n');
    lspRequestAnswer = {
      uri: 'file:///proj/sections/results.tex',
      range: { start: { line: 1, character: 4 }, end: { line: 1, character: 18 } },
    };
    const found = await lspGoToDefinition('main.tex', 0, 0);

    expect(found).toBe(true);
    expect(app.activePath).toBe('sections/results.tex');
    expect(app.jumpRequest?.line).toBe(2);
  });

  it('lspGoToDefinition takes the first of several locations', async () => {
    lspRequestAnswer = [
      { uri: 'file:///proj/main.tex', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
      { uri: 'file:///proj/main.tex', range: { start: { line: 9, character: 0 }, end: { line: 9, character: 1 } } },
    ];
    await lspGoToDefinition('main.tex', 0, 0);
    expect(app.jumpRequest?.line).toBe(1);
  });

  it('lspGoToDefinition returns false and does nothing for a null answer', async () => {
    lspRequestAnswer = null;
    const before = app.activePath;
    expect(await lspGoToDefinition('main.tex', 0, 0)).toBe(false);
    expect(app.activePath).toBe(before);
  });

  it('lspGoToDefinition returns false when the server is not ready', async () => {
    lspHandler({ kind: 'stopped', message: 'gone' });
    lspRequestAnswer = {
      uri: 'file:///proj/main.tex',
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    };
    expect(await lspGoToDefinition('main.tex', 0, 0)).toBe(false);
  });

  it('lspDocumentSymbols flattens the server\'s tree', async () => {
    lspRequestAnswer = [
      {
        name: 'Introduction',
        kind: 1,
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
        selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      },
    ];
    const symbols = await lspDocumentSymbols('main.tex');
    expect(symbols).toEqual([{ name: 'Introduction', detail: null, kind: 1, line: 1, depth: 0 }]);
  });

  it('lspDocumentSymbols returns an empty list when the server is not ready', async () => {
    lspHandler({ kind: 'stopped', message: 'gone' });
    expect(await lspDocumentSymbols('main.tex')).toEqual([]);
  });
});

describe('publishDiagnostics reaching the gutter (S3.3b)', () => {
  /** One wire diagnostic, 0-based as the server sends it. */
  function wire(line: number, severity: 1 | 2 | 3 | 4 | undefined, message = 'Mismatched environment.') {
    return {
      range: { start: { line, character: 0 }, end: { line, character: 6 } },
      severity,
      message,
      source: 'texlab',
    };
  }

  /** Push a notification through the same path a real event takes. */
  function publish(uri: string, diagnostics: unknown[]): void {
    lspHandler({ kind: 'notification', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } });
  }

  it('puts a diagnostic on the right 1-based line of the file it names', () => {
    publish('file:///proj/main.tex', [wire(3, 1)]);

    const rows = lspDiagnosticsFor('main.tex');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ startLine: 4, severity: 'error', title: 'Mismatched environment.' });
    expect(app.lspDiagnosticsVersion).toBeGreaterThan(0);
  });

  /** The case that rots silently: the server saying "this file is clean now". */
  it('a second publish with an empty array leaves the file with nothing', () => {
    publish('file:///proj/main.tex', [wire(3, 1)]);
    expect(lspDiagnosticsFor('main.tex')).toHaveLength(1);
    const versionAfterFirst = app.lspDiagnosticsVersion;

    publish('file:///proj/main.tex', []);
    expect(lspDiagnosticsFor('main.tex')).toEqual([]);
    // The gutter only redraws if the counter moved, so an empty publish must still bump it.
    expect(app.lspDiagnosticsVersion).toBeGreaterThan(versionAfterFirst);
  });

  it('a publish for a file with no open tab is kept and changes nothing about the active one', () => {
    publish('file:///proj/main.tex', [wire(1, 2)]);
    publish('file:///proj/sections/results.tex', [wire(9, 1)]);

    expect(app.openTabs).toEqual(['main.tex']);
    expect(lspDiagnosticsFor('sections/results.tex').map((r) => r.startLine)).toEqual([10]);
    expect(lspDiagnosticsFor('main.tex').map((r) => r.startLine)).toEqual([2]);
  });

  it('drops a malformed payload without throwing', () => {
    publish('file:///proj/main.tex', [wire(3, 1)]);
    const before = app.lspDiagnosticsVersion;

    expect(() => {
      lspHandler({ kind: 'notification', method: 'textDocument/publishDiagnostics', params: { diagnostics: [] } });
      lspHandler({
        kind: 'notification',
        method: 'textDocument/publishDiagnostics',
        params: { uri: 'file:///proj/main.tex', diagnostics: 'not an array' },
      });
      lspHandler({ kind: 'notification', method: 'textDocument/publishDiagnostics', params: null });
    }).not.toThrow();

    // Nothing was stored and nothing was withdrawn: the good publish still stands.
    expect(lspDiagnosticsFor('main.tex')).toHaveLength(1);
    expect(app.lspDiagnosticsVersion).toBe(before);
  });

  it('ignores a notification for any other method', () => {
    publish('file:///proj/main.tex', [wire(3, 1)]);
    const before = app.lspDiagnosticsVersion;

    lspHandler({ kind: 'notification', method: '$/progress', params: { token: 1, value: {} } });
    expect(app.lspDiagnosticsVersion).toBe(before);
    expect(lspDiagnosticsFor('main.tex')).toHaveLength(1);
  });

  it('a stopped server takes its diagnostics with it', () => {
    publish('file:///proj/main.tex', [wire(3, 1)]);
    lspHandler({ kind: 'stopped', message: 'TexLab crashed 5 times' });

    expect(lspDiagnosticsFor('main.tex')).toEqual([]);
  });

  it('a restart empties the store before the resync republishes', async () => {
    publish('file:///proj/main.tex', [wire(3, 1)]);
    lspHandler({ kind: 'restarted', restarts: 1 });
    await vi.advanceTimersByTimeAsync(0);

    expect(lspDiagnosticsFor('main.tex')).toEqual([]);
  });

  /** The design decision this loop records, asserted rather than assumed: LSP diagnostics reach
   * the gutter and nothing else. Two cadences in one counter makes the status bar flicker per
   * keystroke, and the drawer's contract is an explained sentence, not a raw server string. */
  it('never touches the drawer, the compile diagnostics, or the two counts', () => {
    app.compile = { ...app.compile, diagnostics: [] };
    const drawerWasOpen = app.drawerOpen;

    publish('file:///proj/main.tex', [wire(3, 1), wire(8, 2)]);

    expect(app.compile.diagnostics).toEqual([]);
    expect(app.errorCount).toBe(0);
    expect(app.warningCount).toBe(0);
    expect(app.drawerOpen).toBe(drawerWasOpen);
  });

  it('answers with nothing for a path when no project is open', () => {
    app.project = null;
    expect(lspDiagnosticsFor('main.tex')).toEqual([]);
  });
});

describe('find in the PDF', () => {
  it('asks the PDF pane to open its search bar', () => {
    app.pdfFindRequest = null;
    openPdfFind();
    expect(app.pdfFindRequest).not.toBeNull();
  });

  it('asks again each time, so a bar that was closed opens again', () => {
    openPdfFind();
    const first = app.pdfFindRequest!.nonce;
    openPdfFind();
    expect(app.pdfFindRequest!.nonce).not.toBe(first);
  });

  it('is in the command palette, beside its chord', () => {
    const command = allCommands().find((candidate) => candidate.id === 'find-in-pdf');
    expect(command?.title).toBe('Find in the PDF');
    expect(command?.shortcut).toBe('Ctrl Shift F');
  });
});

describe('the pane on screen, when there is room for one (S17.13)', () => {
  /** Whether the window is too narrow for three. */
  let folded = true;
  beforeEach(() => {
    folded = true;
    vi.stubGlobal('matchMedia', () => ({ matches: folded }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    app.drawerOpen = false;
  });

  it('is the one the action is about', async () => {
    showActivityView('files');
    expect(app.pane).toBe('files');
    await openFile('main.tex');
    expect(app.pane).toBe('write');
    openPdfFind();
    expect(app.pane).toBe('pdf');
    jumpToLine(3);
    expect(app.pane).toBe('write');
    synctexForwardAnswer = { page: 2, x: 100, y: 200 };
    await syncTexForward('main.tex', 1);
    expect(app.pane).toBe('pdf');
    await syncTexInverse(1, 2, 3);
    expect(app.pane).toBe('write');
  });

  it('is the text for a file that is already in front', async () => {
    await openFile('main.tex');
    showActivityView('files');
    await openFile('main.tex');
    expect(app.pane).toBe('write');
  });

  it('stays where it is when there is nothing typeset to go to', async () => {
    showPane('write');
    synctexForwardAnswer = new Error('Nothing in the PDF comes from line 7 of main.tex.');
    await syncTexForward('main.tex', 7);
    expect(app.pane).toBe('write');
  });

  it('is the text when the list of problems opens, which is under it', () => {
    showPane('pdf');
    toggleDrawer();
    expect([app.pane, app.drawerOpen]).toEqual(['write', true]);
    // Open, but not on screen: asking for it shows it.
    showPane('pdf');
    toggleDrawer();
    expect([app.pane, app.drawerOpen]).toEqual(['write', true]);
    toggleDrawer();
    expect(app.drawerOpen).toBe(false);
  });

  it('does not keep the list of problems open where it is in sight', () => {
    folded = false;
    app.drawerOpen = true;
    showPane('pdf');
    toggleDrawer();
    expect(app.drawerOpen).toBe(false);
  });

  it('takes the keyboard along to the text, but only where the others go out of sight', () => {
    showPane('pdf');
    const before = app.editorFocusRequest;
    showPane('write');
    expect(app.editorFocusRequest).toBe(before + 1);
    folded = false;
    showPane('pdf');
    showPane('write');
    expect(app.editorFocusRequest).toBe(before + 1);
  });
});

describe('syncTexForward (S3.4)', () => {
  it('turns a hit into a scroll request the PDF pane can react to', async () => {
    synctexForwardAnswer = { page: 2, x: 100, y: 200 };
    await syncTexForward('main.tex', 7);
    expect(app.syncTexScrollRequest).toMatchObject({ page: 2, x: 100, y: 200 });
  });

  it('bumps the nonce on every call so a repeat request to the same spot still fires', async () => {
    await syncTexForward('main.tex', 7);
    const first = app.syncTexScrollRequest!.nonce;
    await syncTexForward('main.tex', 7);
    expect(app.syncTexScrollRequest!.nonce).not.toBe(first);
  });

  // R6.18: the only caller is the Ctrl-Alt-J key, an explicit command, so a miss says why (as
  // `syncTexInverse` already does for a double-click) rather than leaving the key apparently dead.
  it('says why when there is nothing typeset for the line, and does not move the PDF', async () => {
    synctexForwardAnswer = new Error('Nothing in the PDF comes from line 7 of main.tex.');
    app.syncTexScrollRequest = null;
    app.notice = null;
    await syncTexForward('main.tex', 7);
    expect(app.syncTexScrollRequest).toBeNull();
    expect(app.notice).toContain('Nothing in the PDF comes from line 7 of main.tex.');
  });

  it('says to update the PDF first when there is none yet', async () => {
    synctexForwardAnswer = new Error('There is no PDF yet. Press Update PDF first.');
    app.syncTexScrollRequest = null;
    app.notice = null;
    await syncTexForward('main.tex', 7);
    expect(app.notice).toContain('Press Update PDF first');
  });

  it('does nothing with no project open', async () => {
    app.project = null;
    await syncTexForward('main.tex', 7);
    expect(app.syncTexScrollRequest).toBeNull();
  });
});

describe('syncTexInverse (S3.5)', () => {
  it('moves the cursor in the already-open tab the click resolved to', async () => {
    synctexInverseAnswer = { file: 'main.tex', line: 5 };
    await syncTexInverse(1, 10, 20);
    expect(app.activePath).toBe('main.tex');
    expect(app.jumpRequest?.line).toBe(5);
  });

  it('opens the file first when the click resolves to a tab that is not open yet', async () => {
    disk.set('sections/intro.tex', 'Intro');
    synctexInverseAnswer = { file: 'sections/intro.tex', line: 1 };
    await syncTexInverse(1, 10, 20);
    expect(app.activePath).toBe('sections/intro.tex');
  });

  it('does nothing when the click resolves outside the project', async () => {
    synctexInverseAnswer = { file: null, line: 0 };
    const before = app.activePath;
    await syncTexInverse(1, 10, 20);
    expect(app.activePath).toBe(before);
  });

  it('reports a notice when the backend has nothing on that page', async () => {
    synctexInverseAnswer = new Error('Nothing on page 9 of the last build near that point.');
    await syncTexInverse(9, 0, 0);
    expect(app.notice).toContain('Nothing on page 9');
  });
});

describe('the Document map (S4.2)', () => {
  it('scans the active buffer', async () => {
    type('\\section{Intro}'); // appended after the beforeEach's 'hello', all on line 1
    await refreshOutline();
    expect(app.outline).toEqual([{ kind: 'section', title: 'Intro', line: 1, level: 2 }]);
  });

  it('refills for the newly active tab on switch, including a tab that was already open', async () => {
    // `openFile` fires its outline refresh without awaiting it — the same fire-and-forget shape
    // as `tellServer` — so a settled promise only means the *tab switch* is done; a further
    // microtask flush is what "and then it merged the server's answer in" needs in a test.
    disk.set('sections/results.tex', '\\section{Results}\n');
    await openFile('sections/results.tex');
    await vi.advanceTimersByTimeAsync(0);
    expect(app.outline).toEqual([{ kind: 'section', title: 'Results', line: 1, level: 2 }]);

    await openFile('main.tex');
    await vi.advanceTimersByTimeAsync(0);
    expect(app.outline).toEqual([]); // main.tex is still just 'hello' — no sectioning commands

    await openFile('sections/results.tex'); // switching back, not re-reading from disk
    await vi.advanceTimersByTimeAsync(0);
    expect(app.outline).toEqual([{ kind: 'section', title: 'Results', line: 1, level: 2 }]);
  });

  it("merges the server's document symbols in once it is ready, preferring them over the scan", async () => {
    type('\\section{Local}'); // the scan would find this on its own
    lspRequestAnswer = [
      {
        name: 'Server Intro',
        kind: 1,
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
        selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      },
    ];
    await refreshOutline();
    // The server's answer describes line 1 too (0-based 0 -> 1-based 1), so it wins there —
    // the scanned 'Local' section is dropped rather than shown twice.
    expect(app.outline).toEqual([{ kind: 'section', title: 'Server Intro', line: 1, level: 0 }]);
  });

  it('tells the server what is not saved yet before it asks: the two would not agree on the lines', async () => {
    type('\n\n\\section{Intro}');
    calls.lsp = [];
    const request = vi.spyOn(ipc, 'lspRequest');
    let heard = 0;
    request.mockImplementationOnce(async () => void (heard = calls.lsp.length));
    await refreshOutline();
    request.mockRestore();
    expect(heard).toBe(1);
    expect(calls.lsp[0]!.params.contentChanges[0].text).toBe('hello\n\n\\section{Intro}');
    await app.activeDoc!.save();
    await vi.advanceTimersByTimeAsync(0);
    calls.lsp = [];
    await refreshOutline();
    expect(calls.lsp).toEqual([]);
  });

  it('scans without the server when it is not ready', async () => {
    lspHandler({ kind: 'stopped', message: 'gone' });
    type('\\section{Offline}');
    await refreshOutline();
    expect(app.outline).toEqual([{ kind: 'section', title: 'Offline', line: 1, level: 2 }]);
  });

  it('clears when the project closes', async () => {
    type('\\section{Intro}');
    await refreshOutline();
    expect(app.outline.length).toBe(1);

    // The heading is saved, as it must be before a folder is left (R6.2); the next project's root
    // file has none, so what is left on screen can only be the old project's outline.
    await app.activeDoc!.save();
    disk.set('main.tex', 'another project, no headings');
    await openFolder('/proj'); // closeAllDocuments runs before the new project is opened
    expect(app.outline).toEqual([]);
  });

  it("goToOutlineItem moves the cursor to the item's line", () => {
    goToOutlineItem({ kind: 'section', title: 'X', line: 42, level: 0 });
    expect(app.jumpRequest?.line).toBe(42);
  });

  it('debounces a buffer change into one rescan ~250 ms after typing stops', async () => {
    await refreshOutline();
    expect(app.outline).toEqual([]); // 'hello' has none of the five kinds

    type('\\section{New}');
    // Nothing yet: onTextChange must not reach the scan on the keystroke path itself
    // (DESIGN.md §2's <16 ms budget is the reason this is debounced at all).
    expect(app.outline).toEqual([]);

    await vi.advanceTimersByTimeAsync(249);
    expect(app.outline).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(app.outline).toEqual([{ kind: 'section', title: 'New', line: 1, level: 2 }]);
  });
});

describe('the bibliography index (S7.2)', () => {
  const smith = {
    key: 'smith2019',
    entryType: 'article',
    author: 'Smith, Jane',
    year: '2019',
    title: 'A Title',
    file: 'refs.bib',
    span: { start: 0, end: 80 },
  };

  it('is fetched once when a folder opens, and cleared first', async () => {
    bibliographyOnDisk = {
      files: [{ path: 'refs.bib', exists: true, entryCount: 1, problems: [], origin: { kind: 'named', file: 'main.tex', line: 9 } }],
      entries: [smith],
      citations: [{ key: 'smith2019', file: 'main.tex', line: 3 }],
      hasNociteStar: false,
  uses: [],
  csl: [],
    };
    await openFolder('/proj');
    expect(bibliography.entries.get('smith2019')).toEqual(smith);
    expect(bibliography.citations.get('smith2019')).toEqual([{ key: 'smith2019', file: 'main.tex', line: 3 }]);
    expect(bibliography.missingFiles).toEqual([]);
  });

  it('replaces its snapshot whole when Rust says the index changed', async () => {
    expect(bibliography.entries.size).toBe(0);
    bibliographyHandler({
      files: [
        { path: 'refs.bib', exists: true, entryCount: 1, problems: [], origin: { kind: 'named', file: 'main.tex', line: 9 } },
        { path: 'missing.bib', exists: false, entryCount: 0, problems: [], origin: { kind: 'linked' } },
      ],
      entries: [smith],
      citations: [],
      hasNociteStar: false,
  uses: [],
  csl: [],
    });
    expect(bibliography.entries.get('smith2019')).toEqual(smith);
    expect(bibliography.missingFiles).toEqual(['missing.bib']);
  });
});

describe('the Source Control view (S10.3a)', () => {
  const modified = { path: 'sections/intro.tex', kind: 'modified' as const, renamedFrom: null };
  const untracked = { path: 'notes.tex', kind: 'untracked' as const, renamedFrom: null };

  it('asks Rust what changed when a folder opens, and never polls after that', async () => {
    gitOnDisk = { staged: [], unstaged: [modified], conflicted: [] };
    await openFolder('/proj');
    await vi.advanceTimersByTimeAsync(0);
    expect(git.isRepository).toBe(true);
    expect(git.unstagedRows.map((r) => `${r.name} ${r.dir} ${r.letter}`)).toEqual(['intro.tex sections M']);

    const readsSoFar = calls.gitStatusReads;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.gitStatusReads).toBe(readsSoFar);
  });

  it('a folder that is not in Git is a state to describe, not an error', async () => {
    gitOnDisk = null;
    await openFolder('/proj');
    await vi.advanceTimersByTimeAsync(0);
    expect(git.isRepository).toBe(false);
    expect(git.error).toBeNull();
    // And nothing about it interrupts the author: no notice, and the editor opened as usual.
    expect(app.notice).toBeNull();
    expect(app.activePath).toBe('main.tex');
  });

  it('coalesces a burst of "something changed" into one read', async () => {
    calls.gitStatusReads = 0;
    for (let i = 0; i < 6; i++) gitStatusHandler();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.gitStatusReads).toBe(1);
  });

  it('refreshes after a save, which the watcher itself never reports', async () => {
    gitOnDisk = { staged: [], unstaged: [], conflicted: [] };
    calls.gitStatusReads = 0;
    type('\\section{New}');
    // The 700 ms save debounce writes the file; Rust emits `git:status-changed` for our own
    // write because the echo filter means the watcher will not (commands.rs).
    await vi.advanceTimersByTimeAsync(800);
    gitStatusHandler();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.gitStatusReads).toBe(1);
  });

  it('stages a path and learns the new lists from the event, not from the caller', async () => {
    gitOnDisk = { staged: [], unstaged: [modified], conflicted: [] };
    await refreshGitStatus();
    await stageChange('sections/intro.tex');
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.gitVerbs).toEqual(['stage sections/intro.tex']);
    expect(git.stagedRows.map((r) => r.path)).toEqual(['sections/intro.tex']);
    expect(git.unstagedRows).toEqual([]);
  });

  it('unstages a path', async () => {
    await unstageChange('sections/intro.tex');
    expect(calls.gitVerbs).toEqual(['unstage sections/intro.tex']);
  });

  it('always asks before discarding, and a "keep" changes nothing', async () => {
    gitOnDisk = { staged: [], unstaged: [modified], conflicted: [] };
    await refreshGitStatus();
    discardAnswer = false;
    await discardChange('sections/intro.tex', false);
    expect(calls.discardQuestions).toEqual(['sections/intro.tex']);
    expect(calls.gitVerbs).toEqual([]);
    expect(git.unstagedRows.map((r) => r.path)).toEqual(['sections/intro.tex']);
  });

  it('says which of the two things a discard did, because only one of them is recoverable', async () => {
    gitOnDisk = { staged: [], unstaged: [modified, untracked], conflicted: [] };
    await refreshGitStatus();
    discardAnswer = true;

    await discardChange('sections/intro.tex', false);
    expect(git.lastDiscard).toBe('sections/intro.tex is back to its last committed version.');

    await discardChange('notes.tex', true);
    // The question said "untracked", so the author agreed to a deletion and not to a restore.
    expect(calls.discardQuestions).toEqual(['sections/intro.tex', 'notes.tex (untracked)']);
    expect(git.lastDiscard).toBe('Deleted notes.tex.');
  });

  // Review finding R6.12. A discard restores from the index, so for a file that is also staged it goes
  // back to the staged version; the question and the report both said "last committed version".
  it('says the true thing when the file is also staged: it goes back to what was staged', async () => {
    gitOnDisk = { staged: [modified], unstaged: [modified], conflicted: [] };
    await refreshGitStatus();
    discardAnswer = true;

    await discardChange('sections/intro.tex', false);

    expect(calls.discardQuestions).toEqual(['sections/intro.tex (also staged)']);
    expect(git.lastDiscard).toBe('sections/intro.tex is back to the version you staged.');
  });

  it('a Git failure is a sentence in the panel and nowhere else', async () => {
    gitOnDisk = { staged: [], unstaged: [modified], conflicted: [] };
    await refreshGitStatus();
    gitVerbError = '../outside.tex is outside the project';
    await stageChange('../outside.tex');
    expect(git.error).toContain('outside the project');
    expect(app.notice).toBeNull();
  });

  it('switches which view the left pane holds', () => {
    expect(app.activityView).toBe('files');
    showActivityView('source-control');
    expect(app.activityView).toBe('source-control');
    // And the palette reaches the same two actions the chords do (rule 5).
    const ids = allCommands().map((c) => c.id);
    expect(ids).toContain('view-files');
    expect(ids).toContain('view-source-control');
  });
});

describe('committing, and the graph (S10.3b)', () => {
  const staged = { path: 'main.tex', kind: 'modified' as const, renamedFrom: null };

  /** Put a history `n` commits long on the fake disk, with `HEAD` on its newest commit — which
   * is what tells the panel the history has moved (S10.3c). */
  function putHistory(n: number): void {
    commitsOnDisk = history(n);
    branchOnDisk = { ...branchOnDisk, head: commitsOnDisk[0]?.id ?? null };
  }

  /** A history `n` commits long, newest first, as Rust would report it. */
  function history(n: number): CommitRow[] {
    return Array.from({ length: n }, (_unused, i) => ({
      id: `id${i}`,
      shortId: `id${i}`,
      summary: `commit ${i}`,
      author: 'Ada',
      time: 1_760_000_000 - i,
      tags: [],
      wordDelta: 10 - i,
    }));
  }

  it('commits the message, empties the box, and the new row is at the top of the graph', async () => {
    gitOnDisk = { staged: [staged], unstaged: [], conflicted: [] };
    await refreshGitStatus();
    git.message = 'Revised the methods section';
    await commitStaged();
    await vi.advanceTimersByTimeAsync(200);

    expect(calls.gitVerbs).toEqual(['commit Revised the methods section']);
    expect(git.message).toBe('');
    expect(git.stagedRows).toEqual([]);
    expect(git.commits[0]?.summary).toBe('Revised the methods section');
  });

  it('keeps the words in the box when the commit is refused, and says why under it', async () => {
    gitOnDisk = { staged: [staged], unstaged: [], conflicted: [] };
    await refreshGitStatus();
    commitError = 'Git does not know who you are yet.';
    git.message = 'Half a sentence';
    await commitStaged();

    expect(git.error).toContain('Git does not know who you are');
    // The refusal is fixed and the same words tried again — losing them would be the one
    // unrecoverable part of a recoverable mistake.
    expect(git.message).toBe('Half a sentence');
    expect(app.notice).toBeNull();
    expect(git.committing).toBe(false);
  });

  it('asks for one page of history, and offers more only while pages come back full', async () => {
    putHistory(200);
    calls.gitLogPages = []; // the folder opening already read the (then empty) history once
    await refreshGitStatus();
    expect(calls.gitLogPages).toEqual(['0+200']);
    expect(git.commits).toHaveLength(200);
    expect(git.mayHaveMore).toBe(true);

    commitsOnDisk = history(250);
    await loadMoreCommits();
    expect(calls.gitLogPages).toEqual(['0+200', '200+200']);
    expect(git.commits).toHaveLength(250);
    // The second page came back short, so the history has ended and the button goes away.
    expect(git.mayHaveMore).toBe(false);
  });

  it('does not rebuild the graph when only the working tree changed, and keeps its pages when it does', async () => {
    putHistory(400);
    await refreshGitStatus();
    await loadMoreCommits();
    expect(git.commits).toHaveLength(400);

    // A save: the lists move, `HEAD` does not. Rebuilding 400 rows with a word count on each
    // would be ~200 ms of work for an identical answer (S10.3c's measurement).
    calls.gitLogPages = [];
    await refreshGitStatus();
    expect(calls.gitLogPages).toEqual([]);
    expect(git.commits).toHaveLength(400);

    // A commit, or a checkout, or a reset: `HEAD` moves, and then it is re-read at the depth the
    // author had already opened up.
    branchOnDisk = { ...branchOnDisk, head: 'somewhere-else' };
    await refreshGitStatus();
    expect(calls.gitLogPages).toEqual(['0+400']);
  });

  it('carries the branch and its drift for the status bar, and clears both with the project', async () => {
    branchOnDisk = { name: 'thesis', aheadBehind: [2, 1], unborn: false, head: 'head0' };
    await refreshGitStatus();
    expect(git.branch).toEqual({ name: 'thesis', aheadBehind: [2, 1], unborn: false, head: 'head0' });
    expect(git.outgoing).toBe(2);

    gitOnDisk = null; // a project that is not in Git at all
    await refreshGitStatus();
    expect(git.branch).toBeNull();
    expect(git.commits).toEqual([]);
    expect(git.outgoing).toBe(0);
  });
});

describe('amending (S11.1c)', () => {
  const staged = { path: 'main.tex', kind: 'modified' as const, renamedFrom: null };

  function putOneCommit(): void {
    commitsOnDisk = [{ id: 'c1', shortId: 'c1', summary: 'first draft', author: 'Ada', time: 1_760_000_000, tags: [], wordDelta: 5 }];
    branchOnDisk = { ...branchOnDisk, head: 'c1' };
  }

  it('rewrites HEAD in place rather than creating a new commit', async () => {
    putOneCommit();
    gitOnDisk = { staged: [staged], unstaged: [], conflicted: [] };
    await refreshGitStatus();
    git.message = 'a better first message';

    await amendCommit();
    // `amendCommit`, like `commitStaged`, relies on the debounced `git:status-changed` refresh
    // rather than reading the status back itself.
    await vi.advanceTimersByTimeAsync(200);

    expect(calls.gitVerbs).toEqual(['amend a better first message']);
    expect(git.message).toBe('');
    expect(git.commits).toHaveLength(1); // rewritten, not added to
    expect(git.commits[0]?.summary).toBe('a better first message');
  });

  it('keeps the words in the box when the amend is refused, same as a plain commit', async () => {
    putOneCommit();
    await refreshGitStatus();
    commitError = 'A commit needs a message.';
    git.message = 'Half a sentence';

    await amendCommit();

    expect(git.error).toContain('A commit needs a message');
    expect(git.message).toBe('Half a sentence');
    expect(git.committing).toBe(false);
  });
});

describe('syncing (S11.1b)', () => {
  const staged = { path: 'main.tex', kind: 'modified' as const, renamedFrom: null };

  it('Commit & Push commits, then pushes, in that order', async () => {
    gitOnDisk = { staged: [staged], unstaged: [], conflicted: [] };
    await refreshGitStatus();
    git.message = 'Revised the introduction';

    await commitAndPush();

    expect(calls.gitVerbs).toEqual(['commit Revised the introduction', 'push']);
    expect(git.message).toBe('');
    expect(git.committing).toBe(false);
  });

  it('Commit & Sync commits, then syncs, and reports what the sync decided', async () => {
    gitOnDisk = { staged: [staged], unstaged: [], conflicted: [] };
    syncOutcome = { kind: 'pushed', ahead: 1 };
    await refreshGitStatus();
    git.message = 'Revised the introduction';

    await commitAndSync();

    expect(calls.gitVerbs).toEqual(['commit Revised the introduction', 'sync']);
    expect(git.lastSync).toBe('Pushed 1 commit.');
  });

  it('a refused commit never reaches push or sync — one refusal, not two', async () => {
    gitOnDisk = { staged: [staged], unstaged: [], conflicted: [] };
    await refreshGitStatus();
    commitError = 'Git does not know who you are yet.';
    git.message = 'Half a sentence';

    await commitAndPush();

    expect(calls.gitVerbs).toEqual([]);
    expect(git.error).toContain('Git does not know who you are');
    // The same recoverable-mistake rule `commitStaged` already follows: the words survive.
    expect(git.message).toBe('Half a sentence');
  });

  it('the standalone Sync button runs sync alone, with nothing to commit first', async () => {
    branchOnDisk = { ...branchOnDisk, aheadBehind: [0, 1] };
    syncOutcome = { kind: 'fastForwarded', behind: 1 };
    await refreshGitStatus();

    await syncChanges();

    expect(calls.gitVerbs).toEqual(['sync']);
    expect(git.lastSync).toBe('Pulled 1 commit.');
    expect(git.syncing).toBe(false);
  });

  it('a Sync also exchanges comments, and says so only when some arrived', async () => {
    branchOnDisk = { ...branchOnDisk, aheadBehind: [0, 1] };
    syncOutcome = { kind: 'fastForwarded', behind: 1 };
    await refreshGitStatus();

    await syncChanges();
    expect(commentsSyncCount).toBe(1);
    expect(git.lastSync).toBe('Pulled 1 commit.');

    commentsSyncResult = { received: true, sent: true };
    await syncChanges();
    expect(commentsSyncCount).toBe(2);
    expect(git.lastSync).toBe('Pulled 1 commit. New comments arrived.');
  });

  it('a failed comments exchange is a sentence after the Sync, never a failed Sync', async () => {
    branchOnDisk = { ...branchOnDisk, aheadBehind: [1, 0] };
    syncOutcome = { kind: 'pushed', ahead: 1 };
    await refreshGitStatus();
    commentsSyncError = 'Git reported: the remote refused the ref';

    await syncChanges();

    expect(git.lastSync).toContain('Pushed 1 commit.');
    expect(git.lastSync).toContain('Comments could not be synced');
    expect(git.error).toBeNull();
  });

  it('a Sync that failed does not go on to exchange comments', async () => {
    branchOnDisk = { ...branchOnDisk, aheadBehind: [1, 1] };
    await refreshGitStatus();
    syncError = 'Both your computer and the remote have commits the other does not.';

    await syncChanges();

    expect(commentsSyncCount).toBe(0);
  });

  it('a refused sync shows the sentence under the button rather than a dialog', async () => {
    branchOnDisk = { ...branchOnDisk, aheadBehind: [1, 1] };
    await refreshGitStatus();
    syncError = 'Both your computer and the remote have commits the other does not.';

    await syncChanges();

    expect(git.error).toContain('Both your computer and the remote');
    expect(git.lastSync).toBeNull();
    expect(git.syncing).toBe(false);
  });
});

describe('the Git LFS banner (S11.3c)', () => {
  const figure = { path: 'figure.png', sizeBytes: 6_000_000 };

  it('a refresh picks up large-file candidates alongside the three lists', async () => {
    largeFilesOnDisk = [figure];
    await refreshGitStatus();
    expect(git.largeFiles).toEqual([figure]);
    expect(git.visibleLargeFiles).toEqual([figure]);
  });

  it('tracking stages the file through Rust and the banner clears on the next refresh', async () => {
    largeFilesOnDisk = [figure];
    await refreshGitStatus();

    await trackLargeFilesWithLfs(['figure.png']);
    // `gitTrackWithLfs`'s fake emits the same `git:status-changed` event the real command does,
    // which only schedules a refresh (`scheduleGitRefresh`'s own 120 ms coalescing window) —
    // advancing past it is what makes the clearing a real refresh and not this test's bookkeeping.
    await vi.advanceTimersByTimeAsync(120);

    expect(calls.gitVerbs).toEqual(['trackWithLfs figure.png']);
    expect(git.largeFiles).toEqual([]);
    expect(git.trackingLfs).toBe(false);
  });

  it('a refusal — usually Git LFS not being installed — shows under the box, and the candidate stays', async () => {
    largeFilesOnDisk = [figure];
    await refreshGitStatus();
    lfsError = "Git LFS isn't installed on this machine. Install it from https://git-lfs.com, then try again.";

    await trackLargeFilesWithLfs(['figure.png']);

    expect(git.error).toContain("isn't installed");
    expect(git.largeFiles).toEqual([figure]);
  });

  it('dismissing hides the candidate without tracking it, for this session only', async () => {
    largeFilesOnDisk = [figure];
    await refreshGitStatus();

    dismissLargeFiles(['figure.png']);

    expect(git.visibleLargeFiles).toEqual([]);
    // Nothing was actually tracked — the file is still a candidate on the next real refresh.
    expect(git.largeFiles).toEqual([figure]);
    expect(calls.gitVerbs).toEqual([]);
  });
});

describe('resolving a conflict (S11.2b)', () => {
  // Not `main.tex`: `openFolder` in `beforeEach` already opened the project's root file before
  // this test gets to set the disk content it wants, which would make `openFile` below a no-op
  // short-circuit against a buffer that still holds the `beforeEach` default.
  const conflictedMarkers = '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> origin/main\n';

  it('writes the resolution, stages it, and reopens the file clean rather than from the stale buffer', async () => {
    disk.set('notes.tex', conflictedMarkers);
    gitOnDisk = { staged: [], unstaged: [], conflicted: [{ path: 'notes.tex', kind: 'conflicted', renamedFrom: null }] };
    await refreshGitStatus();
    await openFile('notes.tex');
    // The buffer `openFile` made really does hold the raw markers nobody is meant to see — this
    // is the hazard `resolveMergeConflict` exists to clean up, not a thing anyone reads on screen.
    expect(app.activeDoc!.text()).toBe(conflictedMarkers);

    await resolveMergeConflict('notes.tex', 'the resolved sentence\n');

    expect(calls.writes).toContainEqual({ path: 'notes.tex', contents: 'the resolved sentence\n' });
    expect(calls.gitVerbs).toContain('stage notes.tex');
    expect(app.activePath).toBe('notes.tex');
    expect(app.activeDoc!.text()).toBe('the resolved sentence\n');
  });

  // Review finding R6.14. A write that failed was an unhandled rejection: the "Resolving…" button never
  // came back, nothing said why, and the git step after it was skipped by luck of the throw.
  it('says so, stages nothing and does not throw when the resolution cannot be written', async () => {
    disk.set('notes.tex', conflictedMarkers);
    gitOnDisk = { staged: [], unstaged: [], conflicted: [{ path: 'notes.tex', kind: 'conflicted', renamedFrom: null }] };
    await refreshGitStatus();
    await openFile('notes.tex');
    const working = ipcWriteFile;
    ipcWriteFile = async () => {
      throw new Error('Permission denied');
    };

    await expect(resolveMergeConflict('notes.tex', 'the resolved sentence\n')).resolves.toBeUndefined();
    ipcWriteFile = working;

    expect(app.notice).toContain('notes.tex');
    expect(app.notice).toContain('Permission denied');
    expect(calls.gitVerbs).not.toContain('stage notes.tex');
    expect(app.openTabs).toContain('notes.tex');
  });

  it('tells the author, where they are looking, when Git will not mark it resolved', async () => {
    disk.set('notes.tex', conflictedMarkers);
    gitOnDisk = { staged: [], unstaged: [], conflicted: [{ path: 'notes.tex', kind: 'conflicted', renamedFrom: null }] };
    await refreshGitStatus();
    await openFile('notes.tex');
    gitVerbError = 'notes.tex still has conflict markers in it, so it was not marked as resolved.';

    await resolveMergeConflict('notes.tex', '<<<<<<< HEAD\nleft in by mistake\n');

    expect(app.notice).toContain('still has conflict markers');
  });

  it('discards the stale buffer without disturbing whatever tab is actually active', async () => {
    disk.set('notes.tex', conflictedMarkers);
    gitOnDisk = { staged: [], unstaged: [], conflicted: [{ path: 'notes.tex', kind: 'conflicted', renamedFrom: null }] };
    await refreshGitStatus();
    await openFile('notes.tex');
    await openFile('main.tex'); // notes.tex's tab stays open, just no longer the active one

    await resolveMergeConflict('notes.tex', 'the resolved sentence\n');

    expect(app.activePath).toBe('main.tex');
    expect(app.openTabs).not.toContain('notes.tex');
  });
});

describe("the writer's own additions (S10.3c)", () => {
  const staged = { path: 'main.tex', kind: 'modified' as const, renamedFrom: null };

  beforeEach(() => {
    proseOnDisk = { wordsBefore: 1200, wordsAfter: 1440, sections: ['Methods'], paths: ['main.tex'], addedPaths: [] };
  });

  it('fills the empty box with a sentence built from the outline and the diff', async () => {
    await refreshGitStatus();
    expect(git.message).toBe('Revised Methods, +240 words');
    expect(git.wordsSinceCommit).toBe(240);
  });

  it('never overwrites the author once they have typed in it', async () => {
    await refreshGitStatus();
    git.message = 'Reply to reviewer 2';
    claimCommitMessage();

    // Another save, another refresh, a different suggestion — and the box is left alone.
    proseOnDisk = { ...proseOnDisk, wordsAfter: 1600, sections: ['Results'] };
    await refreshGitStatus();
    expect(git.message).toBe('Reply to reviewer 2');
    // The number still updates, because it is a fact and not a sentence.
    expect(git.wordsSinceCommit).toBe(400);
  });

  it('starts suggesting again after a commit, since the old sentence described the old work', async () => {
    gitOnDisk = { staged: [staged], unstaged: [], conflicted: [] };
    await refreshGitStatus();
    git.message = 'Mine';
    claimCommitMessage();
    await commitStaged();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.gitVerbs).toEqual(['commit Mine']);

    proseOnDisk = { wordsBefore: 0, wordsAfter: 30, sections: [], paths: ['notes.tex'], addedPaths: ['notes.tex'] };
    await refreshGitStatus();
    expect(git.message).toBe('Added notes.tex, +30 words');
  });

  it('forgets the previous project’s half-written message when a folder opens', async () => {
    git.message = 'About the other paper';
    claimCommitMessage();
    await openFolder('/proj');
    await vi.advanceTimersByTimeAsync(0);
    expect(git.message).toBe('Revised Methods, +240 words');
  });
});

describe('signing in to GitHub (S10.4b)', () => {
  it('asks once at startup who is signed in, and never again on a timer', async () => {
    expect(calls.githubCalls).toEqual(['account']);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls.githubCalls).toEqual(['account']);
  });

  it('starts the flow and shows the code the event brings', async () => {
    await signInToGitHub();
    expect(calls.githubCalls).toContain('signIn');
    expect(github.stage).toBe('starting');

    signInHandler({
      stage: 'code',
      userCode: 'WDJB-MJHT',
      verificationUri: 'https://github.com/login/device',
      expiresInSeconds: 900,
    });
    expect(github.stage).toBe('waiting');
    expect(github.code?.userCode).toBe('WDJB-MJHT');
  });

  it('will not start a second sign-in while one is waiting', async () => {
    await signInToGitHub();
    signInHandler({ stage: 'code', userCode: 'A', verificationUri: 'B', expiresInSeconds: 900 });
    calls.githubCalls = [];
    await signInToGitHub();
    expect(calls.githubCalls).toEqual([]);
  });

  it('a build with no OAuth app says so instead of offering a button that cannot work', async () => {
    signInError = 'Signing in to GitHub is not configured in this build of Abstract-Tex.';
    await signInToGitHub();
    expect(github.stage).toBe('idle');
    expect(github.error).toContain('not configured');
    expect(app.notice).toBeNull(); // nothing else in the app waits on an account
  });

  it('opens the verification page in the browser, and the URL is on screen either way', async () => {
    await signInToGitHub();
    signInHandler({ stage: 'code', userCode: 'A', verificationUri: 'https://github.com/login/device', expiresInSeconds: 900 });
    await openVerificationPage();
    expect(calls.openedUrls).toEqual(['https://github.com/login/device']);
    expect(github.code?.verificationUri).toBe('https://github.com/login/device');
  });

  // Review finding R5.4. The PDF pane now draws the PDF's own links; a click on one reaches the controller.
  // A web address goes to the person's browser; nothing else may, and the window itself never navigates.
  it('opens a link clicked in the PDF in the browser, and only if it is a web address', async () => {
    calls.openedUrls.length = 0;
    await openPdfLink('https://example.org/paper');
    await openPdfLink('http://example.org/');
    await openPdfLink('file:///etc/passwd');
    await openPdfLink('javascript:alert(1)');
    await openPdfLink('mailto:someone@example.org');
    expect(calls.openedUrls).toEqual(['https://example.org/paper', 'http://example.org/']);
  });

  it('cancelling stops the polling and shows no failure', async () => {
    await signInToGitHub();
    signInHandler({ stage: 'code', userCode: 'A', verificationUri: 'B', expiresInSeconds: 900 });
    await cancelGitHubSignIn();
    expect(calls.githubCalls).toContain('cancel');
    expect(github.code).toBeNull();
    expect(github.error).toBeNull();

    // The event Rust sends after a cancel must not put a failure back on screen.
    signInHandler({ stage: 'failed', message: 'The sign-in was cancelled.', cancelled: true });
    expect(github.error).toBeNull();
  });

  it('signing out forgets the account here as well as in the keychain', async () => {
    signInHandler({ stage: 'signedIn', login: 'ada' });
    expect(github.account).toEqual({ login: 'ada' });
    await signOutOfGitHub();
    expect(calls.githubCalls).toContain('signOut');
    expect(github.account).toBeNull();
  });
});

describe('making a folder a repository (S10.5a)', () => {
  it('turns a folder with no Git into one, and the panel stops saying there is none', async () => {
    gitOnDisk = null;
    await refreshGitStatus();
    expect(git.isRepository).toBe(false);

    await initialiseRepository();
    expect(calls.gitVerbs).toEqual(['initialise']);
    expect(git.isRepository).toBe(true);
    expect(git.needsIdentity).toBe(false);
    expect(git.initialising).toBe(false);
  });

  it('says what to do when Git does not know who the author is', async () => {
    gitOnDisk = null;
    initialiseNeedsIdentity = true;
    await initialiseRepository();
    // The repository exists either way; what is missing is a name to sign with (S10.2b).
    expect(git.isRepository).toBe(true);
    expect(git.needsIdentity).toBe(true);
  });

  it('a folder already inside a repository is refused with the sentence, and nothing changes', async () => {
    gitOnDisk = null;
    initialiseError = 'This folder is already inside a Git repository (/home/ada/thesis).';
    await initialiseRepository();
    expect(git.error).toContain('already inside a Git repository');
    expect(git.isRepository).toBe(false);
    expect(app.notice).toBeNull();
  });

  it('offers the .gitignore line for a repository that predates this app, and adds it only when asked', async () => {
    ourFolderIgnoredOnDisk = false;
    await refreshGitStatus();
    expect(git.ourFolderIsIgnored).toBe(false);
    // Nothing has been written yet: the offer is a button, not an action taken on their file.
    expect(calls.gitVerbs).toEqual([]);

    await ignoreOurFolder();
    expect(calls.gitVerbs).toEqual(['ignoreOurFolder']);
    expect(git.ourFolderIsIgnored).toBe(true);
  });

  it('asks nothing about ignore rules where there is no repository to ask about', async () => {
    gitOnDisk = null;
    await refreshGitStatus();
    expect(git.ourFolderIsIgnored).toBeNull();
  });
});

describe("a refusal outlives the refresh that follows it (S10.5a's bug)", () => {
  it('keeps a verb’s sentence on screen after the status has been read again', async () => {
    gitOnDisk = { staged: [], unstaged: [{ path: 'main.tex', kind: 'modified', renamedFrom: null }], conflicted: [] };
    await refreshGitStatus();
    gitVerbError = 'main.tex could not be staged.';

    await stageChange('main.tex');
    expect(git.error).toContain('could not be staged');

    // Every verb is followed by a refresh — the event, or an awaited one. Before the fix, this
    // read cleared the slot and the sentence vanished a moment after appearing.
    gitStatusHandler();
    await vi.advanceTimersByTimeAsync(300);
    expect(git.error).toContain('could not be staged');

    // The next verb is what clears it, because that is the next thing the author did.
    gitVerbError = null;
    await stageChange('main.tex');
    expect(git.error).toBeNull();
  });

  it('a read failure is its own slot, and clears itself when reading works again', async () => {
    const failing = () => {
      throw new Error('this repository could not be read');
    };
    const original = ipc.gitStatus;
    (ipc as { gitStatus: typeof ipc.gitStatus }).gitStatus = failing as typeof ipc.gitStatus;
    await refreshGitStatus();
    expect(git.readError).toContain('could not be read');

    (ipc as { gitStatus: typeof ipc.gitStatus }).gitStatus = original;
    await refreshGitStatus();
    expect(git.readError).toBeNull();
  });
});

describe('creating the repository on GitHub (S10.5b)', () => {
  beforeEach(() => {
    accountOnDisk = { login: 'ada' };
  });

  it('creates a private one without asking anything, and sets it as origin', async () => {
    await createGitHubRepository('thesis', false);
    expect(calls.created).toEqual(['thesis private']);
    // Private needs no confirmation — it is what the app does unless told otherwise.
    expect(calls.publicQuestions).toEqual([]);
    expect(github.created?.fullName).toBe('ada/thesis');
    expect(github.created?.private).toBe(true);
    expect(git.originUrl).toBe('https://github.com/ada/thesis.git');
  });

  it('asks before a public one, and a "keep it private" creates nothing at all', async () => {
    publicAnswer = false;
    await createGitHubRepository('thesis', true);
    expect(calls.publicQuestions).toEqual(['thesis']);
    // Not a private repository they did not ask for: they chose public and were talked out of
    // it, and quietly doing something else would be the app deciding for them.
    expect(calls.created).toEqual([]);
    expect(github.created).toBeNull();
    expect(git.originUrl).toBeNull();
  });

  it('creates a public one once the confirmation is answered yes', async () => {
    publicAnswer = true;
    await createGitHubRepository('open-paper', true);
    expect(calls.publicQuestions).toEqual(['open-paper']);
    expect(calls.created).toEqual(['open-paper public']);
    expect(github.created?.private).toBe(false);
  });

  it('trims the name, and refuses an empty one before asking GitHub', async () => {
    await createGitHubRepository('   ', false);
    expect(calls.created).toEqual([]);
    expect(github.createError).toBe('A repository needs a name.');

    github.createError = null;
    await createGitHubRepository('  thesis  ', false);
    expect(calls.created).toEqual(['thesis private']);
  });

  it('a name GitHub will not take is a sentence in the panel, and nothing was set as origin', async () => {
    createError = 'GitHub said: Repository creation failed. name already exists on this account';
    await createGitHubRepository('thesis', false);
    expect(github.createError).toContain('already exists');
    expect(github.created).toBeNull();
    expect(git.originUrl).toBeNull();
    expect(app.notice).toBeNull();
  });

  it('will not create two at once', async () => {
    github.creating = true;
    await createGitHubRepository('thesis', false);
    expect(calls.created).toEqual([]);
    github.creating = false;
  });
});


describe('comparing two commits (S11.4d)', () => {
  const finishedDiff = (generation: number): CompileEvent => ({
    status: 'finished',
    generation,
    success: true,
    pdfPath: '/proj/.abstract-tex/latexdiff/x/build/main.pdf',
    logPath: null,
    diagnostics: [],
    durationMs: 900,
    stderr: '',
  });

  const row = (id: string): CommitRow => ({
    id,
    shortId: id.slice(0, 7),
    summary: id,
    author: 'Ada',
    time: 1_000,
    tags: [],
    wordDelta: 0,
  });

  beforeEach(() => {
    clearComparison();
    git.commits = [row('c3c3c3c3'), row('b2b2b2b2'), row('a1a1a1a1')];
  });

  it('asks for a comparison on the second mark, and shows its PDF when the build finishes', async () => {
    markGraphRow('a1a1a1a1');
    expect(comparisons.asked).toEqual([]);
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    expect(comparisons.asked).toEqual([['a1a1a1a1', 'c3c3c3c3']]);
    expect(compare.view.phase).toBe('building');

    diffHandler(finishedDiff(1));
    expect(compare.view.phase).toBe('ready');
    expect(compare.view.pdfUrl).toContain('asset:///proj/.abstract-tex/latexdiff/x/build/main.pdf');
  });

  it('keeps the comparison out of the live build: no event of the diff lane touches `app.compile`', async () => {
    const before = app.compile;
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    diffHandler(finishedDiff(1));
    expect(app.compile).toBe(before);
  });

  it('opens the drawer on a comparison that failed, and leaves the live diagnostics alone', async () => {
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    app.drawerOpen = false;
    diffHandler({ ...finishedDiff(1), success: false, pdfPath: null, diagnostics: [], stderr: 'x' } as CompileEvent);
    expect(compare.view.phase).toBe('failed');
    expect(app.drawerOpen).toBe(true);
    expect(app.compile.diagnostics).toEqual([]);
  });

  it('replays events that arrived before the answer named the generation', async () => {
    let answer!: (value: ComparisonStarted) => void;
    compareAnswer = () => new Promise((resolve) => (answer = resolve));
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);

    diffHandler({ status: 'progress', generation: 4, message: 'Downloading…' });
    diffHandler(finishedDiff(4));
    expect(compare.view.phase).toBe('building'); // the generation is not known yet

    answer({ status: 'building', older: 'a1a1a1a1', newer: 'c3c3c3c3', generation: 4 });
    await vi.advanceTimersByTimeAsync(0);
    expect(compare.view.phase).toBe('ready');
  });

  it('lets only the latest request speak when two answers cross', async () => {
    const answers: Array<(value: ComparisonStarted) => void> = [];
    compareAnswer = () => new Promise((resolve) => answers.push(resolve));

    markGraphRow('a1a1a1a1');
    markGraphRow('b2b2b2b2'); // first request
    await vi.advanceTimersByTimeAsync(0);
    markGraphRow('a1a1a1a1'); // a third click starts over…
    markGraphRow('c3c3c3c3'); // …and this is the second request
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toHaveLength(2);

    answers[1]!({ status: 'building', older: 'a1a1a1a1', newer: 'c3c3c3c3', generation: 2 });
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!({ status: 'building', older: 'a1a1a1a1', newer: 'b2b2b2b2', generation: 1 });
    await vi.advanceTimersByTimeAsync(0);

    expect(compare.view.generation).toBe(2);
    expect(compare.view.newer).toBe('c3c3c3c3');
  });

  // A11: the files as they are now, against a commit. Rust orders the pair and refuses two
  // working copies; the frontend's part is to send the sentinel and to say so in the banner.
  it('asks to compare a commit with the working copy, and says so in the banner', async () => {
    markGraphRow('a1a1a1a1');
    markGraphRow(WORKING_COPY);
    await vi.advanceTimersByTimeAsync(0);

    expect(comparisons.asked).toEqual([['a1a1a1a1', 'working-tree']]);
    expect(comparisonTitle(Date.now())).toContain('your working copy');
    expect(comparisonTitle(Date.now())).toContain('a1a1a1a');
  });

  it('is the same one-click flow from the working copy first', async () => {
    markGraphRow(WORKING_COPY);
    markGraphRow('a1a1a1a1');
    await vi.advanceTimersByTimeAsync(0);

    expect(comparisons.asked).toEqual([['working-tree', 'a1a1a1a1']]);
  });

  // A7: "Try again with simpler markup" after latexdiff's markup broke the document.
  describe('trying again with simpler markup', () => {
    const failedFinish = (generation: number): CompileEvent =>
      ({ ...finishedDiff(generation), success: false, pdfPath: null, diagnostics: [], stderr: 'x' }) as CompileEvent;

    async function aFailedComparison(): Promise<void> {
      markGraphRow('a1a1a1a1');
      markGraphRow('c3c3c3c3');
      await vi.advanceTimersByTimeAsync(0);
      diffHandler(failedFinish(1));
      expect(compare.view.phase).toBe('failed');
    }

    it('asks for the same pair again with the simpler markup', async () => {
      await aFailedComparison();
      compareAnswer = async (a, b) => ({ status: 'building', older: a, newer: b, generation: 2 });

      await retryComparisonWithSimplerMarkup();
      await vi.advanceTimersByTimeAsync(0);

      expect(comparisons.asked).toEqual([
        ['a1a1a1a1', 'c3c3c3c3'],
        ['a1a1a1a1', 'c3c3c3c3'],
      ]);
      expect(comparisons.simpler).toEqual([false, true]);
      expect(compare.view.phase).toBe('building');
      expect(compare.view.simpler).toBe(true);
    });

    it('offers no second retry when the simpler markup fails too', async () => {
      await aFailedComparison();
      compareAnswer = async (a, b) => ({ status: 'building', older: a, newer: b, generation: 2 });
      await retryComparisonWithSimplerMarkup();
      await vi.advanceTimersByTimeAsync(0);

      diffHandler(failedFinish(2));

      expect(compare.view.phase).toBe('failed');
      expect(compare.view.retryable).toBe(false);
      const before = comparisons.asked.length;
      await retryComparisonWithSimplerMarkup(); // the button is gone, but the function must also refuse
      expect(comparisons.asked).toHaveLength(before);
    });

    // A diff made with less markup is coarser. A banner that did not say so would let an author
    // read the absence of an underline as the absence of a change.
    it('says in the banner that the simpler markup was used, and not before', async () => {
      await aFailedComparison();
      expect(comparisonTitle(Date.now())).not.toContain('simpler markup');

      compareAnswer = async (a, b) => ({ status: 'building', older: a, newer: b, generation: 2 });
      await retryComparisonWithSimplerMarkup();
      await vi.advanceTimersByTimeAsync(0);

      expect(comparisonTitle(Date.now())).toContain('with simpler markup');
    });

    it('does nothing when no comparison has failed', async () => {
      await retryComparisonWithSimplerMarkup();
      expect(comparisons.asked).toEqual([]);
    });

    it('saves from the folder the simpler comparison was built in', async () => {
      await aFailedComparison();
      compareAnswer = async (a, b) => ({ status: 'building', older: a, newer: b, generation: 2 });
      await retryComparisonWithSimplerMarkup();
      await vi.advanceTimersByTimeAsync(0);
      diffHandler(finishedDiff(2));
      savePathAnswer = '/home/ada/changes.pdf';

      await saveComparisonAs();

      expect(comparisons.savedSimpler).toEqual([true]);
    });
  });

  it('shows a refusal under the Graph, goes back to the live PDF and clears the marks', async () => {
    compareAnswer = async () => {
      throw new Error("latexdiff isn't installed on this machine.");
    };
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    expect(compare.refusal).toContain("latexdiff isn't installed");
    expect(compare.mode).toBe(false);
    expect(compare.marks).toEqual({ from: null, to: null });
    expect(app.pane).toBe('files');
  });

  it('says nothing for a comparison Rust says was superseded', async () => {
    compareAnswer = async () => ({ status: 'superseded' });
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    expect(compare.refusal).toBeNull();
    expect(compare.view.phase).toBe('building');
  });

  it('shows a pair whose PDF is already on disk at once', async () => {
    compareAnswer = async (a, b) => ({ status: 'ready', older: a, newer: b, pdfPath: '/proj/.abstract-tex/latexdiff/x/build/main.pdf' });
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    expect(compare.view.phase).toBe('ready');
  });

  it('Back to live PDF leaves diff mode, clears the marks and ignores an answer still on its way', async () => {
    let answer!: (value: ComparisonStarted) => void;
    compareAnswer = () => new Promise((resolve) => (answer = resolve));
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);

    clearComparison();
    expect(compare.mode).toBe(false);
    expect(compare.marks).toEqual({ from: null, to: null });

    answer({ status: 'building', older: 'a1a1a1a1', newer: 'c3c3c3c3', generation: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(compare.mode).toBe(false);
  });

  it('leaving a comparison that is still building tells Rust to stop it; leaving a finished one does not', async () => {
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    clearComparison();
    expect(comparisons.cancelled).toBe(1);

    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    diffHandler(finishedDiff(1));
    expect(compare.view.phase).toBe('ready');
    clearComparison();
    expect(comparisons.cancelled).toBe(1);
  });

  it('the raw output is the comparison’s own log, read only when asked for, and dropped with the comparison', async () => {
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    diffHandler({ ...finishedDiff(1), success: false, pdfPath: null, stderr: 'tail' } as CompileEvent);
    expect(comparisons.logReads).toBe(0);

    comparisonLog = '! Undefined control sequence.';
    await loadComparisonLog();
    expect(compare.rawLog).toBe('! Undefined control sequence.');

    clearComparison();
    expect(compare.rawLog).toBeNull();
  });

  it('a log that cannot be read leaves the stderr the failure carried on show', async () => {
    comparisonLog = new Error('gone');
    await loadComparisonLog();
    expect(compare.rawLog).toBeNull();
  });

  it('the palette entry compares the last two commits, newest as the end', async () => {
    expect(allCommands().some((c) => c.id === 'compare-previous-commit')).toBe(true);
    compareWithPreviousCommit();
    await vi.advanceTimersByTimeAsync(0);
    expect(comparisons.asked).toEqual([['b2b2b2b2', 'c3c3c3c3']]);
    expect(app.activityView).toBe('source-control');
    expect(app.pane).toBe('pdf'); // where it will be (S17.13)
  });

  it('the palette entry says so when there is no earlier commit', () => {
    git.commits = [row('c3c3c3c3')];
    compareWithPreviousCommit();
    expect(comparisons.asked).toEqual([]);
    expect(compare.refusal).toMatch(/no earlier commit/);
  });

  it('Save as… writes where the author chose, and does nothing once they cancel', async () => {
    compareAnswer = async (a, b) => ({ status: 'ready', older: a, newer: b, pdfPath: '/proj/x.pdf' });
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);

    await saveComparisonAs();
    expect(comparisons.saved).toEqual(['/out/diff.pdf']);

    savePathAnswer = null;
    await saveComparisonAs();
    expect(comparisons.saved).toEqual(['/out/diff.pdf']);
  });

  it('opening another folder forgets the comparison and its marks', async () => {
    markGraphRow('a1a1a1a1');
    markGraphRow('c3c3c3c3');
    await vi.advanceTimersByTimeAsync(0);
    await openFolder('/proj');
    expect(compare.mode).toBe(false);
    expect(compare.marks).toEqual({ from: null, to: null });
  });
});


describe('cloning a repository (S11.5b)', () => {
  const thesis: GitHubRepository = {
    fullName: 'ada/thesis',
    cloneUrl: 'https://github.com/ada/thesis.git',
    htmlUrl: 'https://github.com/ada/thesis',
    private: true,
  };

  beforeEach(() => {
    closeCloneWindow();
    clone.url = '';
    clone.folderName = '';
    clone.repositories = null;
    clone.error = null;
    clone.listError = null;
    github.account = null;
  });

  it('opens with an address field and no account call when nobody is signed in', () => {
    showCloneWindow();
    expect(clone.visible).toBe(true);
    expect(clones.lists).toBe(0);
  });

  it('lists the account’s repositories when somebody is signed in', async () => {
    github.account = { login: 'ada' };
    listAnswer = [thesis];
    showCloneWindow();
    await vi.advanceTimersByTimeAsync(0);
    expect(clone.repositories).toEqual([thesis]);
  });

  it('says why a listing failed and does not keep a stale list', async () => {
    github.account = { login: 'ada' };
    clone.repositories = [thesis];
    listAnswer = new Error('GitHub no longer accepts this sign-in. Signing in again fixes it.');
    await loadCloneList();
    expect(clone.listError).toContain('no longer accepts');
    expect(clone.repositories).toBeNull();
    expect(clone.listing).toBe(false);
  });

  it('choosing a row fills in the address and clears a typed folder name', () => {
    clone.folderName = 'old';
    chooseRepositoryToClone(thesis);
    expect(clone.url).toBe(thesis.cloneUrl);
    expect(clone.folderName).toBe('');
  });

  it('clones into the chosen folder and opens the result as a project', async () => {
    clone.url = ' https://github.com/ada/thesis.git ';
    showCloneWindow();
    await cloneRepository();
    expect(clones.asked).toEqual([['https://github.com/ada/thesis.git', '/papers', null]]);
    expect(clone.visible).toBe(false);
    expect(clone.url).toBe('');
    expect(app.project?.rootDir).toBe('/proj'); // the fake `openProject` answers with /proj
  });

  describe('given up while it is being downloaded', () => {
    let arrive: (folder: string) => void;
    let fail: (error: unknown) => void;
    let cloning: Promise<void>;

    beforeEach(async () => {
      await openFolder('/proj');
      calls.opened.length = 0;
      cloneAnswer = new Promise((resolve, reject) => ([arrive, fail] = [resolve, reject]));
      showCloneWindow();
      clone.url = 'https://github.com/ada/thesis.git';
      cloning = cloneRepository();
      await vi.advanceTimersByTimeAsync(0);
      closeCloneWindow();
    });

    it('replaces nothing, and says where it was put', async () => {
      type('more ');
      arrive('/papers/thesis');
      await cloning;
      expect([calls.opened, app.notice, clone.url]).toEqual([[], words.cloneCancelled('/papers/thesis'), '']);
    });

    it('a failure is said outside the closed window', async () => {
      fail('no such address');
      await cloning;
      expect([clone.error, app.notice]).toEqual([null, words.cloneFailed('no such address')]);
    });

    it('is said once another opening, under way when it arrives, has ended', async () => {
      const other = openFolder('/proj');
      arrive('/papers/thesis');
      await cloning;
      await other;
      expect([calls.opened, app.notice]).toEqual([['/proj'], words.cloneCancelled('/papers/thesis')]);
    });

    it('is said in the window when that is up again', async () => {
      showCloneWindow();
      arrive('/papers/thesis');
      await cloning;
      expect([clone.visible, clone.error, calls.opened]).toEqual([true, words.cloneCancelled('/papers/thesis'), []]);
    });
  });

  it('given up before a folder was picked, downloads nothing', async () => {
    showCloneWindow();
    clone.url = 'https://github.com/ada/thesis.git';
    const cloning = cloneRepository();
    closeCloneWindow();
    await cloning;
    expect([clones.asked, clone.visible]).toEqual([[], false]);
  });

  it('given up while the open document is being saved, asks for no folder', async () => {
    const saved = deferred<void>();
    ipcWriteFile = () => saved.promise;
    type('x');
    showCloneWindow();
    clone.url = 'https://github.com/ada/thesis.git';
    const asked = calls.parentsPicked;
    const cloning = cloneRepository();
    await vi.advanceTimersByTimeAsync(0);
    closeCloneWindow();
    saved.resolve();
    await cloning;
    expect(calls.parentsPicked).toBe(asked);
  });

  it('one that arrives while another document is being opened says where it is', async () => {
    let arrive!: (folder: string) => void;
    cloneAnswer = new Promise((resolve) => (arrive = resolve));
    showCloneWindow();
    clone.url = 'https://github.com/ada/thesis.git';
    const cloning = cloneRepository();
    await vi.advanceTimersByTimeAsync(0);
    const other = openFolder('/proj');
    calls.opened.length = 0;
    arrive('/papers/thesis');
    await cloning;
    await other;
    expect(app.notice).toBe(words.cloneNotOpened('/papers/thesis'));
    expect(calls.opened).not.toContain('/papers/thesis');
  });

  it('passes a typed folder name on, and an empty one as null', async () => {
    clone.url = 'https://github.com/ada/thesis.git';
    clone.folderName = '  draft  ';
    await cloneRepository();
    expect(clones.asked[0]![2]).toBe('draft');
  });

  it('does nothing for an empty address, and nothing once the folder picker is cancelled', async () => {
    await cloneRepository();
    expect(clones.asked).toEqual([]);

    clone.url = 'https://github.com/ada/thesis.git';
    parentFolderAnswer = null;
    await cloneRepository();
    expect(clones.asked).toEqual([]);
    expect(clone.cloning).toBe(false);
    expect(clone.error).toBeNull();
  });

  it('keeps the window open with the sentence when the clone is refused', async () => {
    showCloneWindow();
    clone.url = 'https://github.com/ada/thesis.git';
    cloneAnswer = new Error('/papers/thesis already has files in it, so nothing was downloaded there.');
    await cloneRepository();
    expect(clone.visible).toBe(true);
    expect(clone.error).toContain('already has files');
    expect(clone.cloning).toBe(false);
    expect(clone.url).toBe('https://github.com/ada/thesis.git');
  });

  it('is in the palette', () => {
    expect(allCommands().some((c) => c.id === 'clone-repository' && c.title === 'Get a document from GitHub or a Git address…')).toBe(true);
  });
});


describe('what is left to fill in (S11.12)', () => {
  const node = (path: string) => ({ name: path.split('/').pop()!, path, isDir: false, children: [] });
  const originalTree = project.tree;
  const originalDocumentFiles = project.documentFiles;

  async function openProjectWith(files: Record<string, string>, documentFiles: string[]) {
    for (const [path, text] of Object.entries(files)) disk.set(path, text);
    project.tree = Object.keys(files).map(node);
    project.documentFiles = documentFiles;
    await openFolder('/proj');
  }

  afterEach(() => {
    project.tree = originalTree;
    project.documentFiles = originalDocumentFiles;
  });

  it('counts the markers across the project’s files when it opens', async () => {
    await openProjectWith(
      { 'main.tex': '% FILL IN: a\ntext\n% FILL IN: b', 'sections/a.tex': '% FILL IN: c', 'notes.tex': 'nothing' },
      ['main.tex', 'sections/a.tex'],
    );
    expect(placeholders.total).toBe(3);
    expect([...placeholders.byFile.keys()].sort()).toEqual(['main.tex', 'sections/a.tex']);
  });

  it('shows nothing for a project with no markers', async () => {
    await openProjectWith({ 'main.tex': 'just text' }, ['main.tex']);
    expect(placeholders.total).toBe(0);
  });

  it('counts down as markers are deleted from the open buffer, shortly after typing stops', async () => {
    await openProjectWith({ 'main.tex': '% FILL IN: a\n% FILL IN: b\n' }, ['main.tex']);
    expect(placeholders.total).toBe(2);

    const doc = app.docs.get('main.tex')!;
    doc.ytext.delete(0, '% FILL IN: a\n'.length);
    expect(placeholders.total).toBe(2); // not on the keystroke itself
    await vi.advanceTimersByTimeAsync(200);
    expect(placeholders.total).toBe(1);
  });

  it('jumps to the next marker after the cursor, across files, and wraps', async () => {
    await openProjectWith(
      { 'main.tex': 'x\n% FILL IN: a\n', 'sections/a.tex': 'y\ny\n% FILL IN: b\n' },
      ['main.tex', 'sections/a.tex'],
    );
    app.activePath = 'main.tex';
    placeholders.cursorLine = 1;

    await goToNextPlaceholder();
    expect([app.activePath, app.jumpRequest?.line]).toEqual(['main.tex', 2]);

    placeholders.cursorLine = 2;
    await goToNextPlaceholder();
    expect([app.activePath, app.jumpRequest?.line]).toEqual(['sections/a.tex', 3]);

    placeholders.cursorLine = 3;
    await goToNextPlaceholder();
    expect([app.activePath, app.jumpRequest?.line]).toEqual(['main.tex', 2]);
  });

  it('F8 visits problems and placeholders together, Shift F8 goes back, and an open list keeps to its kind (S21.9)', async () => {
    await openProjectWith(
      { 'main.tex': 'x\n% FILL IN: a\nz\nw\n', 'sections/a.tex': 'y\ny\n% FILL IN: b\n' },
      ['main.tex', 'sections/a.tex'],
    );
    app.compile = {
      ...app.compile,
      diagnostics: [
        { title: 't', explanation: 'e', line: 4, file: 'main.tex', openFiles: ['main.tex'], severity: 'error', rule: 'x', rawMessage: 'm', fix: null },
        { title: 't', explanation: 'e', line: 1, file: 'sections/a.tex', openFiles: ['sections/a.tex'], severity: 'warning', rule: 'overfull-hbox', rawMessage: 'm', fix: null },
      ] as never,
    };
    app.activePath = 'main.tex';
    placeholders.cursorLine = 2;
    app.drawerOpen = false;

    await goToProblem(1);
    expect([app.activePath, app.jumpRequest?.line]).toEqual(['main.tex', 4]); // the error, after the placeholder
    placeholders.cursorLine = 4;
    await goToProblem(1);
    expect([app.activePath, app.jumpRequest?.line]).toEqual(['sections/a.tex', 3]); // not the small thing on line 1
    placeholders.cursorLine = 3;
    await goToProblem(-1);
    expect([app.activePath, app.jumpRequest?.line]).toEqual(['main.tex', 4]);

    showProblems('pdf');
    placeholders.cursorLine = 4;
    await goToProblem(1);
    expect([app.activePath, app.jumpRequest?.line]).toEqual(['main.tex', 4]); // the only one of its kind, wrapped to
    showProblems('references');
    await goToProblem(1);
    expect(app.notice).toBe(words.problemList.noneOf('References'));
    app.drawerOpen = false;
    app.compile = { ...app.compile, diagnostics: [] };
  });

  it('says so, in a sentence, when there is nothing left', async () => {
    await openProjectWith({ 'main.tex': 'just text' }, ['main.tex']);
    await goToNextPlaceholder();
    expect(app.notice).toBe('Nothing left to fill in.');
  });

  it('a project made from a template opens with the cursor on the first marker, in whichever file', async () => {
    await openProjectWith(
      { 'main.tex': 'no markers here', 'sections/a.tex': 'y\n% FILL IN: first\n' },
      ['main.tex', 'sections/a.tex'],
    );
    app.activePath = 'main.tex';

    await openFolder('/proj', { atFirstPlaceholder: true });

    expect([app.activePath, app.jumpRequest?.line]).toEqual(['sections/a.tex', 2]);
  });

  it('forgets the previous project’s markers when another folder opens', async () => {
    await openProjectWith({ 'main.tex': '% FILL IN: a' }, ['main.tex']);
    expect(placeholders.total).toBe(1);
    await openProjectWith({ 'main.tex': 'clean' }, ['main.tex']);
    await refreshPlaceholders();
    expect(placeholders.total).toBe(0);
  });

  it('is in the palette on F8, and the one before on Shift F8', () => {
    expect(allCommands().find((c) => c.id === 'next-problem')?.shortcut).toBe('F8');
    expect(allCommands().find((c) => c.id === 'previous-problem')?.shortcut).toBe('Shift F8');
  });
});

describe('snapshots (S11.6)', () => {
  const newest: SnapshotRow = { id: 'b'.repeat(40), shortId: 'bbbbbbb', time: 2_000, words: 120 };
  const older: SnapshotRow = { id: 'a'.repeat(40), shortId: 'aaaaaaa', time: 1_000, words: 80 };

  beforeEach(() => {
    closeSnapshot();
    snapshots.rows = null;
    snapshots.restored = null;
    snapshots.viewError = null;
    snapshotRows = [newest, older];
    snapshotFilesOnDisk = {
      [newest.id]: { 'chapters/a.tex': 'newer chapter', 'main.tex': 'newer main' },
      [older.id]: { 'main.tex': 'older main' },
    };
  });

  it('lists the snapshots when the Source Control view comes up', async () => {
    showActivityView('source-control');
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots.rows).toEqual([newest, older]);
  });

  it('says why the list could not be read, without a notice', async () => {
    snapshotError = 'the snapshot could not be read back';
    await refreshSnapshots();
    expect(snapshots.listError).toContain('could not be read back');
    expect(app.notice).toBeNull();
  });

  it('opening a snapshot shows the root file first, read-only', async () => {
    await openSnapshot(newest);
    expect(snapshots.files).toEqual(['chapters/a.tex', 'main.tex']);
    expect(snapshots.filePath).toBe('main.tex'); // the fake project's root file
    expect(snapshots.text).toBe('newer main');
  });

  it('shows another file of the same snapshot on request', async () => {
    await openSnapshot(newest);
    await showSnapshotFile('chapters/a.tex');
    expect(snapshots.text).toBe('newer chapter');
  });

  it('does not let a slow answer for one snapshot land in another', async () => {
    const first = openSnapshot(newest);
    await openSnapshot(older);
    await first;
    expect(snapshots.selected).toBe(older);
    expect(snapshots.text).toBe('older main');
  });

  it('restoring asks Rust for exactly the file on screen and says the replaced version is kept', async () => {
    await openSnapshot(older);
    await restoreSnapshotFile();
    expect(restores).toEqual([[older.id, 'main.tex']]);
    expect(snapshots.restored).toMatch(/Restored main\.tex\..*kept/);
    expect(snapshots.restoring).toBe(false);
  });

  it('a refused restore is a sentence in the viewer and claims nothing was restored', async () => {
    await openSnapshot(older);
    snapshotError = 'The current version could not be kept first, so nothing was changed: disk full';
    await restoreSnapshotFile();
    expect(snapshots.viewError).toContain('nothing was changed');
    expect(snapshots.restored).toBeNull();
  });

  it('will not restore before the text is on screen, nor while a restore is running', async () => {
    snapshots.selected = older;
    snapshots.filePath = 'main.tex';

    snapshots.text = null;
    await restoreSnapshotFile();
    expect(restores).toEqual([]);

    snapshots.text = 'older main';
    snapshots.restoring = true;
    await restoreSnapshotFile();
    expect(restores).toEqual([]);

    snapshots.restoring = false;
    await restoreSnapshotFile();
    expect(restores).toEqual([[older.id, 'main.tex']]);
  });

  it('is in the palette', () => {
    expect(allCommands().some((c) => c.id === 'show-snapshots' && c.title === 'Recover an earlier version…')).toBe(true);
  });

  it('forgets one project’s snapshots when another folder opens', async () => {
    snapshots.rows = [newest];
    snapshots.selected = newest;
    snapshotRows = [];
    await openFolder('/proj');
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots.selected).toBeNull();
    expect(snapshots.rows).toEqual([]);
  });
});


describe('the side-by-side view of a Changes row (S11.7)', () => {
  beforeEach(() => closeDiff());

  it('opens a .tex row side by side with the two texts Rust sent', async () => {
    diffAnswer = { before: 'old text', after: 'new text' };
    await openChangeRow('chapters/a.tex', false, false);
    expect(diffsAsked).toEqual([['chapters/a.tex', false]]);
    expect(diffView.open).toEqual({ path: 'chapters/a.tex', staged: false, deleted: false });
    expect(diffView.sides).toEqual({ before: 'old text', after: 'new text' });
  });

  it('asks for the staged pair for a Staged Changes row, and for a .bib too', async () => {
    await openChangeRow('refs.bib', true, false);
    expect(diffsAsked).toEqual([['refs.bib', true]]);
  });

  it('opens any other file as before, and a deleted one not at all', async () => {
    await openChangeRow('figure.png', false, false);
    expect(diffView.open).toBeNull();
    expect(diffsAsked).toEqual([]);

    await openChangeRow('figure.png', false, true);
    expect(diffView.open).toBeNull();
  });

  it('shows a deleted .tex file as a pure removal and offers no Open file', async () => {
    diffAnswer = { before: 'what it said', after: '' };
    await openChangeRow('gone.tex', false, true);
    expect(diffView.open?.deleted).toBe(true);
    expect(diffView.sides?.after).toBe('');
    await openDiffedFile();
    expect(diffView.open).not.toBeNull(); // nothing to open: the view stays
  });

  it('says why a file could not be shown, and keeps the view open for the sentence', async () => {
    diffAnswer = new Error('main.tex is not a text file, so there is no side-by-side view of it.');
    await openChangeRow('main.tex', false, false);
    expect(diffView.error).toContain('not a text file');
    expect(diffView.sides).toBeNull();
    expect(diffView.open).not.toBeNull();
  });

  it('drops a slow answer that belongs to a row no longer open', async () => {
    const first = openChangeRow('a.tex', false, false);
    diffAnswer = { before: 'b-old', after: 'b-new' };
    await openChangeRow('b.tex', false, false);
    await first;
    expect(diffView.open?.path).toBe('b.tex');
    expect(diffView.sides).toEqual({ before: 'b-old', after: 'b-new' });
  });

  // R6.24. A conflicted file has no "before staging" side and its text is the markers, so its row opens the
  // file, where the conflict view shows two paragraphs; the diff would show `<<<<<<<` lines as added text.
  it('opens a conflicted row as the file, never as a diff of the markers', async () => {
    disk.set('chapters/a.tex', '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> other\n');
    await openChangeRow('chapters/a.tex', false, false, true);
    expect(diffsAsked).toEqual([]);
    expect(diffView.open).toBeNull();
    expect(app.activePath).toBe('chapters/a.tex');
  });

  it('Open file closes the view and opens the file in the editor', async () => {
    disk.set('chapters/a.tex', 'chapter text');
    await openChangeRow('chapters/a.tex', false, false);
    await openDiffedFile();
    expect(diffView.open).toBeNull();
    expect(app.activePath).toBe('chapters/a.tex');
  });
});

describe('the assistant settings (S12.1b)', () => {
  const anthropicProvider: AssistantProvider = { kind: 'anthropic', model: 'claude-sonnet-5-5', address: 'https://api.anthropic.com' };

  it('makes no request of any kind just by opening a project or the view', async () => {
    await openFolder('/proj');
    await openAssistantSettings();
    expect(assistantCalls.tests).toBe(0);
    expect(assistantCalls.saved).toEqual([]);
    expect(assistant.ready).toBe(false);
  });

  // Review finding R5.9. Opening a project asked the OS keychain whether a key was saved, whether or not
  // the assistant was on for it; where the keychain asks for a password that was a prompt per project.
  it('does not ask whether a key is saved when a project opens, only when the settings view does', async () => {
    assistantCalls.statusRequests.length = 0;
    await openFolder('/proj');
    expect(assistantCalls.statusRequests.length).toBeGreaterThan(0);
    expect(assistantCalls.statusRequests.every((includeKey) => includeKey === false)).toBe(true);

    assistantCalls.statusRequests.length = 0;
    await openAssistantSettings();
    expect(assistantCalls.statusRequests).toEqual([true]);
  });

  it('shows nothing set up, and no entry point is ready, until a provider, a key and the project switch are all there', async () => {
    await openAssistantSettings();
    expect(assistant.status).toEqual({ provider: null, hasKey: false, enabled: false, inspectFirst: false });

    assistant.form = { kind: 'anthropic', model: 'claude-sonnet-5-5', address: '' };
    assistant.keyInput = 'sk-secret';
    await saveAssistantSettings();
    expect(assistant.ready).toBe(false); // chosen and keyed, but not switched on for the project

    await setAssistantEnabled(true);
    expect(assistant.ready).toBe(true);
    await setAssistantEnabled(false);
    expect(assistant.ready).toBe(false);
  });

  it('sends the key once, empties the box, and keeps no copy anywhere in the window’s state', async () => {
    await openAssistantSettings();
    assistant.form = { kind: 'anthropic', model: 'claude-sonnet-5-5', address: '' };
    assistant.keyInput = '  sk-secret  ';
    await saveAssistantSettings();

    expect(assistantCalls.saved).toEqual([[anthropicProvider, 'sk-secret']]);
    expect(assistant.keyInput).toBe('');
    expect(JSON.stringify(assistant.status)).not.toContain('sk-secret');
    expect(assistant.message).toBe('Saved.');
    expect(assistant.messageIsError).toBe(false);
  });

  it('saving with the key box empty sends no key, so the saved one is kept', async () => {
    await openAssistantSettings();
    assistant.form = { kind: 'anthropic', model: 'claude-sonnet-5-5', address: '' };
    await saveAssistantSettings();
    expect(assistantCalls.saved[0]?.[1]).toBeNull();
  });

  it('says what is missing before asking the backend, and shows the backend’s refusal as a sentence', async () => {
    await openAssistantSettings();
    assistant.form = { kind: 'anthropic', model: '', address: '' };
    await saveAssistantSettings();
    expect(assistant.message).toMatch(/Choose a model/);
    expect(assistant.messageIsError).toBe(true);
    expect(assistantCalls.saved).toEqual([]);

    assistantError = 'That address is plain http, and an API key must not cross a network unencrypted.';
    assistant.form = { kind: 'openAiCompatible', model: 'm', address: 'http://models.example.com/v1' };
    await saveAssistantSettings();
    expect(assistant.message).toContain('plain http');
    expect(assistant.messageIsError).toBe(true);
    expect(assistant.busy).toBe(false);
  });

  it('removes the key on request and says so', async () => {
    assistantStatusOnDisk = { provider: anthropicProvider, hasKey: true, enabled: true, inspectFirst: false };
    await refreshAssistant();
    await forgetAssistantKey();
    expect(assistantCalls.clears).toBe(1);
    expect(assistant.status?.hasKey).toBe(false);
    expect(assistant.ready).toBe(false);
  });

  it('tests the connection only when asked, and shows the answer or the sentence it failed with', async () => {
    assistantStatusOnDisk = { provider: anthropicProvider, hasKey: true, enabled: false, inspectFirst: false };
    await refreshAssistant();
    await testAssistant();
    expect(assistantCalls.tests).toBe(1);
    expect(assistant.message).toBe('claude-x answered: “OK”.');
    expect(assistant.messageIsError).toBe(false);

    assistantError = 'The provider did not accept the key. Check it in the assistant’s settings.';
    await testAssistant();
    expect(assistant.message).toContain('did not accept the key');
    expect(assistant.messageIsError).toBe(true);
    expect(assistant.busy).toBe(false);
  });

  it('forgets the status when no project is open, so nothing can be ready without one', async () => {
    assistantStatusOnDisk = { provider: anthropicProvider, hasKey: true, enabled: true, inspectFirst: false };
    await refreshAssistant();
    expect(assistant.ready).toBe(true);
    app.project = null;
    await refreshAssistant();
    expect(assistant.status).toBeNull();
    expect(assistant.ready).toBe(false);
  });

  it('puts the saved provider back in the form when the view opens', async () => {
    assistantStatusOnDisk = {
      provider: { kind: 'openAiCompatible', model: 'llama3', address: 'http://localhost:11434/v1' },
      hasKey: false,
      enabled: false,
      inspectFirst: false,
    };
    await openAssistantSettings();
    expect(assistant.form).toEqual({ kind: 'openAiCompatible', model: 'llama3', address: 'http://localhost:11434/v1' });
    expect(assistant.keyInput).toBe('');
  });
});

describe('rewriting a selection with the assistant (S12.3b)', () => {
  const ready: AssistantStatus = {
    provider: { kind: 'anthropic', model: 'claude-x', address: 'https://api.anthropic.com' },
    hasKey: true,
    enabled: true,
    inspectFirst: false,
  };
  const guardSentence = 'The edit cites “invented”, which is not an entry in your .bib files, so it was held back.';

  /** The buffer holds `Prior work is very very old. Done.`; `very very ` is selected. */
  async function readyWithSelection(from = 14, to = 24) {
    app.activeDoc!.ytext.delete(0, app.activeDoc!.ytext.length);
    app.activeDoc!.ytext.insert(0, 'Prior work is very very old. Done.');
    assistantStatusOnDisk = ready;
    await refreshAssistant();
    assistant.selection = { path: 'main.tex', from, to };
  }

  const honest: AssistantProposal = {
    id: 3,
    original: 'very very ',
    hunks: [{ start: 0, end: 10, replacement: '', refusal: null }],
    unknownKeys: [],
  };

  it('does nothing, and sends nothing, unless the assistant is ready', async () => {
    assistant.selection = { path: 'main.tex', from: 0, to: 5 };
    await askAssistant({ kind: 'tighten' });
    expect(reviewCalls.proposed).toEqual([]);
    expect(assistant.review).toBeNull();
    expect(assistantPaletteCommands()).toEqual([]); // absent, not greyed
  });

  it('offers its palette entries only once ready', async () => {
    await readyWithSelection();
    const titles = assistantPaletteCommands().map((command) => command.title);
    expect(titles).toContain('Assistant: Tighten (selection)');
    expect(titles).toContain('Assistant: Match the voice of the document (sends the whole document)');
    expect(titles).toContain('Assistant: Translate to German (selection)');
    expect(new Set(assistantPaletteCommands().map((command) => command.id)).size).toBe(titles.length);
  });

  it('says so, and sends nothing, when nothing is selected', async () => {
    await readyWithSelection();
    assistant.selection = null;
    await askAssistant({ kind: 'tighten' });
    expect(reviewCalls.proposed).toEqual([]);
    expect(app.notice).toMatch(/Select some text/);

    assistant.selection = { path: 'main.tex', from: 3, to: 3 + 0 };
    app.activeDoc!.ytext.delete(0, app.activeDoc!.ytext.length);
    app.activeDoc!.ytext.insert(0, '   ');
    assistant.selection = { path: 'main.tex', from: 0, to: 3 };
    await askAssistant({ kind: 'tighten' });
    expect(reviewCalls.proposed).toEqual([]);
  });

  it('sends exactly the selected text and nothing else of the file, and opens the review', async () => {
    await readyWithSelection();
    proposalAnswer = honest;
    await askAssistant({ kind: 'tighten' });

    expect(reviewCalls.prepared).toEqual([[{ kind: 'tighten' }, 'very very ']]);
    expect(reviewCalls.proposed).toEqual([3]);
    expect(assistant.review).toMatchObject({ id: 3, path: 'main.tex', from: 14, actionLabel: 'Tighten', choices: [true] });
    expect(assistant.asking).toBe(false);
    expect(app.activeDoc!.text()).toBe('Prior work is very very old. Done.'); // nothing written yet
  });

  it('shows the sentence when the request fails, and opens no review', async () => {
    await readyWithSelection();
    proposalAnswer = new Error('The provider did not accept the key. Check it in the assistant’s settings.');
    await askAssistant({ kind: 'clarify' });
    expect(app.notice).toContain('did not accept the key');
    expect(assistant.review).toBeNull();
    expect(assistant.asking).toBe(false);
  });

  it('starts a refused change left, and never lets it be turned on', async () => {
    await readyWithSelection();
    proposalAnswer = {
      id: 4,
      original: 'very very ',
      hunks: [
        { start: 0, end: 5, replacement: '', refusal: null },
        { start: 10, end: 10, replacement: '\\cite{invented}', refusal: [guardSentence] },
      ],
      unknownKeys: ['invented'],
    };
    await askAssistant({ kind: 'tighten' });
    expect(assistant.review?.choices).toEqual([true, false]);
    toggleReviewHunk(1);
    expect(assistant.review?.choices).toEqual([true, false]);
    toggleReviewHunk(0);
    expect(assistant.review?.choices).toEqual([false, false]);
  });

  it('applies the accepted changes in one undoable step, with the text Rust made', async () => {
    await readyWithSelection();
    proposalAnswer = honest;
    await askAssistant({ kind: 'tighten' });
    applyAnswer = '';
    await applyReview();

    expect(reviewCalls.applied).toEqual([[3, [true]]]);
    expect(app.activeDoc!.text()).toBe('Prior work is old. Done.');
    expect(assistant.review).toBeNull();
    expect(reviewCalls.discarded).toEqual([3]);

    app.activeDoc!.undo.undo();
    expect(app.activeDoc!.text()).toBe('Prior work is very very old. Done.');
  });

  it('is its own undo step even right after the author typed', async () => {
    await readyWithSelection();
    proposalAnswer = honest;
    await askAssistant({ kind: 'tighten' });
    app.activeDoc!.ytext.insert(app.activeDoc!.ytext.length, ' More.'); // typed just now, inside the capture window
    // the text before the selection is unchanged, so the review still applies
    applyAnswer = '';
    await applyReview();
    expect(app.activeDoc!.text()).toBe('Prior work is old. Done. More.');

    app.activeDoc!.undo.undo();
    expect(app.activeDoc!.text()).toBe('Prior work is very very old. Done. More.');
  });

  it('writes nothing when the selected text changed while the assistant thought', async () => {
    await readyWithSelection();
    proposalAnswer = honest;
    await askAssistant({ kind: 'tighten' });
    app.activeDoc!.ytext.insert(14, 'X'); // the author typed inside the selection
    applyAnswer = '';
    await applyReview();

    expect(app.activeDoc!.text()).toBe('Prior work is Xvery very old. Done.');
    expect(assistant.review?.error).toMatch(/changed while the assistant was thinking/);
    expect(assistant.review?.applying).toBe(false);
  });

  // R7.3. The Apply button is disabled with nothing accepted; Ctrl Enter in the dialog was not.
  it('does nothing when no change is accepted, instead of replacing the selection with itself', async () => {
    await readyWithSelection();
    proposalAnswer = honest;
    await askAssistant({ kind: 'tighten' });
    toggleReviewHunk(0); // leave the one change
    expect(assistant.review?.choices).toEqual([false]);
    applyAnswer = 'very very '; // what Rust answers for nothing accepted: the original
    const stepsBefore = app.activeDoc!.undo.undoStack.length;

    await applyReview();

    expect(reviewCalls.applied).toEqual([]);
    expect(app.activeDoc!.undo.undoStack.length).toBe(stepsBefore);
    expect(assistant.review).not.toBeNull(); // still open: nothing was decided
    expect(assistant.review?.applying).toBe(false);
  });

  it('shows the guard’s sentences and writes nothing when Rust refuses the text', async () => {
    await readyWithSelection();
    proposalAnswer = honest;
    await askAssistant({ kind: 'tighten' });
    applyAnswer = new Error(guardSentence);
    await applyReview();

    expect(app.activeDoc!.text()).toBe('Prior work is very very old. Done.');
    expect(assistant.review?.error).toContain('invented');
  });

  it('forgets the suggestion on both sides when cancelled, writing nothing', async () => {
    await readyWithSelection();
    proposalAnswer = honest;
    await askAssistant({ kind: 'tighten' });
    closeReview();
    expect(assistant.review).toBeNull();
    expect(reviewCalls.discarded).toEqual([3]);
    expect(reviewCalls.applied).toEqual([]);
    expect(app.activeDoc!.text()).toBe('Prior work is very very old. Done.');
  });

  describe('the payload inspector (S13.3)', () => {
    async function ready_to_look(from = 14, to = 24) {
      await readyWithSelection(from, to);
      assistantStatusOnDisk = { ...assistantStatusOnDisk, inspectFirst: true };
      await refreshAssistant();
      proposalAnswer = honest;
    }

    it('builds the request, shows it, and sends nothing until Send is clicked', async () => {
      await ready_to_look();
      await askAssistant({ kind: 'tighten' });

      expect(reviewCalls.prepared).toEqual([[{ kind: 'tighten' }, 'very very ']]);
      expect(reviewCalls.proposed).toEqual([]); // nothing has left
      expect(assistant.review).toBeNull();
      expect(assistant.prepared).toMatchObject({ id: 3, path: 'main.tex', from: 14, actionLabel: 'Tighten', sending: false });
      const texts = assistant.prepared!.payload.parts.map((part) => part.text).join('\n');
      expect(texts).toContain('very very ');
      expect(texts).not.toContain('Done.'); // the rest of the file is not in it
      expect(JSON.stringify(assistant.prepared)).not.toMatch(/sk-/);
    });

    it('sends the prepared request on Send, once, and opens the review', async () => {
      await ready_to_look();
      await askAssistant({ kind: 'tighten' });
      await sendPrepared();

      expect(reviewCalls.proposed).toEqual([3]);
      expect(reviewCalls.dialogUpAtSend).toEqual([true]); // the dialog said Sending…
      expect(assistant.prepared).toBeNull();
      expect(assistant.review).toMatchObject({ id: 3, from: 14, actionLabel: 'Tighten' });

      await sendPrepared(); // nothing is waiting any more
      expect(reviewCalls.proposed).toEqual([3]);
    });

    it('sends nothing, and tells Rust to forget the request, when cancelled', async () => {
      await ready_to_look();
      await askAssistant({ kind: 'tighten' });
      cancelPrepared();

      expect(assistant.prepared).toBeNull();
      expect(reviewCalls.cancelled).toEqual([3]);
      expect(reviewCalls.proposed).toEqual([]);
      expect(assistant.review).toBeNull();
    });

    it('with the setting off, sends straight away and never shows the dialog', async () => {
      await ready_to_look();
      await setAssistantInspectFirst(false);
      expect(assistant.status?.inspectFirst).toBe(false);
      await askAssistant({ kind: 'tighten' });

      expect(reviewCalls.proposed).toEqual([3]);
      expect(reviewCalls.dialogUpAtSend).toEqual([false]); // no dialog was ever put up
      expect(assistant.review).not.toBeNull();
    });

    it('stops to show a request that carries the whole document even with looking switched off', async () => {
      await ready_to_look();
      await setAssistantInspectFirst(false);
      await askAssistant({ kind: 'matchVoice' });

      expect(reviewCalls.proposed).toEqual([]); // not sent: the dialog is up
      expect(assistant.prepared).toMatchObject({ id: 3, forced: true, sending: false });

      await sendPrepared();
      expect(reviewCalls.proposed).toEqual([3]);
    });

    it('says why, and leaves no request waiting, when the send fails', async () => {
      await ready_to_look();
      await askAssistant({ kind: 'tighten' });
      proposalAnswer = new Error('The provider did not accept the key. Check it in the assistant’s settings.');
      await sendPrepared();

      expect(app.notice).toContain('did not accept the key');
      expect(assistant.prepared).toBeNull();
      expect(assistant.asking).toBe(false);
    });

    it('does not send while another send is out', async () => {
      await ready_to_look();
      await askAssistant({ kind: 'tighten' });
      const first = sendPrepared();
      const second = sendPrepared();
      await Promise.all([first, second]);
      expect(reviewCalls.proposed).toEqual([3]);
    });
  });
});

describe('asking the assistant about a build error no rule explains (S13.2)', () => {
  const unexplained: Diagnostic = {
    title: 'TeX reported an error',
    explanation: 'There is no explanation for this one yet.',
    line: 14,
    file: 'main.tex',
    openFiles: ['main.tex'],
    severity: 'error',
    rule: null,
    rawMessage: 'Package pgfplots Error: Could not read the table.',
    fix: null,
  };

  async function ready_to_ask() {
    assistantStatusOnDisk = {
      provider: { kind: 'anthropic', model: 'claude-x', address: 'https://api.anthropic.com' },
      hasKey: true,
      enabled: true,
      inspectFirst: false, // even with looking switched off, this is always shown
    };
    await refreshAssistant();
  }

  it('does nothing unless the assistant is ready, and only for an unexplained error', async () => {
    await explainWithAssistant(unexplained);
    expect(reviewCalls.explainPrepared).toEqual([]);

    await ready_to_ask();
    await explainWithAssistant({ ...unexplained, rule: 'undefined-control-sequence' });
    await explainWithAssistant({ ...unexplained, severity: 'warning' });
    expect(reviewCalls.explainPrepared).toEqual([]);
  });

  it('builds the request and stops at the dialog, even with looking switched off', async () => {
    await ready_to_ask();
    await explainWithAssistant(unexplained);

    expect(reviewCalls.explainPrepared).toEqual([unexplained.rawMessage]);
    expect(reviewCalls.explainSent).toEqual([]); // nothing has left
    expect(assistant.prepared).toMatchObject({ id: 9, kind: 'explain', rawMessage: unexplained.rawMessage, sending: false });
    expect(assistant.prepared?.payload.parts.map((part) => part.text).join('')).not.toContain('\\begin{document}');
  });

  it('sends on Send, once, and files the answer under the error', async () => {
    await ready_to_ask();
    await explainWithAssistant(unexplained);
    await sendPrepared();

    expect(reviewCalls.explainSent).toEqual([9]);
    expect(reviewCalls.proposed).toEqual([]); // not the rewrite command
    expect(assistant.answers[unexplained.rawMessage]).toEqual({ text: 'The data file is missing.', remembered: false });
    expect(assistant.prepared).toBeNull();
    expect(assistant.explaining).toBeNull();
    expect(assistant.review).toBeNull();
  });

  it('sends nothing when cancelled, and the button is free to ask again', async () => {
    await ready_to_ask();
    await explainWithAssistant(unexplained);
    cancelPrepared();

    expect(reviewCalls.explainSent).toEqual([]);
    expect(reviewCalls.cancelled).toEqual([9]);
    expect(assistant.explaining).toBeNull();
    expect(assistant.answers).toEqual({});
  });

  it('shows a remembered answer without any request or dialog', async () => {
    await ready_to_ask();
    explainAnswer = { cached: 'Seen before: the file is missing.' };
    await explainWithAssistant(unexplained);

    expect(assistant.prepared).toBeNull();
    expect(reviewCalls.explainSent).toEqual([]);
    expect(assistant.answers[unexplained.rawMessage]).toEqual({ text: 'Seen before: the file is missing.', remembered: true });
    expect(assistant.explaining).toBeNull();
  });

  it('says why, and frees the button, when the request cannot be built or sent', async () => {
    await ready_to_ask();
    explainAnswer = new Error('That problem is not in the newest PDF’s log. Press Update PDF, then ask.');
    await explainWithAssistant(unexplained);
    expect(app.notice).toContain('not in the newest PDF’s log');
    expect(assistant.explaining).toBeNull();

    explainAnswer = { cached: null };
    explainSendAnswer = new Error('The provider did not accept the key. Check it in the assistant’s settings.');
    await explainWithAssistant(unexplained);
    await sendPrepared();
    expect(app.notice).toContain('did not accept the key');
    expect(assistant.prepared).toBeNull();
    expect(assistant.explaining).toBeNull();
    expect(assistant.answers).toEqual({});
  });
});

describe('switching and starting branches (B4)', () => {
  beforeEach(async () => {
    await refreshGitStatus();
    git.branchMenuOpen = false;
    git.branches = [];
    git.error = null;
  });

  it('opening the picker reads the branches, and opening it again closes it', async () => {
    await toggleBranchMenu();
    expect(git.branchMenuOpen).toBe(true);
    expect(git.branches.map((row) => row.name)).toEqual(['main', 'second-draft']);

    await toggleBranchMenu();
    expect(git.branchMenuOpen).toBe(false);
  });

  it('saves what is open first, so Git sees what the author sees, then switches and closes the picker', async () => {
    await toggleBranchMenu();
    const doc = app.docs.get('main.tex')!;
    doc.ytext.insert(0, 'EDITED ');

    const done = await switchToBranch('second-draft');

    expect(done).toBe(true);
    expect(diskAtLastSwitch).toContain('EDITED ');
    expect(calls.gitVerbs).toContain('switch second-draft');
    expect(git.branchMenuOpen).toBe(false);
    expect(git.branch?.name).toBe('second-draft');
  });

  it('says why under the box when a switch is refused, and leaves the picker open to try again', async () => {
    await toggleBranchMenu();
    branchVerbError = 'You have changes that are not committed, and switching would mix them in.';

    const done = await switchToBranch('second-draft');

    expect(done).toBe(false);
    expect(git.error).toContain('not committed');
    expect(git.branchMenuOpen).toBe(true);
    expect(git.branch?.name).toBe('main');
  });

  // Review finding R1.1. A branch switch rewrites the shared file under a live session; the watcher
  // then reports an outside change, `applyExternal` folds it into the shared document, and every
  // coauthor's text silently becomes the other version's. A session has to end first.
  it('refuses to switch while a live session is open, and says what to do', async () => {
    const fake = {
      status: 'connected',
      awareness: { awareness: null },
      destroy: async () => {},
      onStatusChange: undefined,
      onPeersChange: undefined,
    } as unknown as Awaited<ReturnType<typeof LiveSession.connect>>;
    const connect = vi.spyOn(LiveSession, 'connect').mockResolvedValue(fake);
    live.relayAddress = 'localhost:4444';
    await startShare();
    await toggleBranchMenu();

    const done = await switchToBranch('second-draft');

    expect(done).toBe(false);
    expect(git.error).toContain('live session');
    expect(calls.gitVerbs.filter((verb) => verb.startsWith('switch'))).toEqual([]);
    expect(git.branch?.name).toBe('main');

    // Once the session is left, the same switch goes through.
    leaveLiveSession('main.tex');
    connect.mockRestore();
    expect(await switchToBranch('second-draft')).toBe(true);
  });

  // Review finding R5.20. *Join* empties the open document so the host's copy can arrive as ordinary
  // remote updates; it used to do so before connecting, so a relay that could not be reached left
  // the author's file empty (and autosave wrote it).
  it('leaves the document as it was when a join cannot reach the relay', async () => {
    const { createInvite, inviteToText } = await import('./relay/invite');
    const connect = vi.spyOn(LiveSession, 'connect').mockRejectedValue(new Error('Could not reach the relay.'));
    const doc = app.docs.get('main.tex')!;
    const before = doc.ytext.toString();
    expect(before.length).toBeGreaterThan(0);
    live.joinInviteText = inviteToText(createInvite('localhost:4444'));

    await joinSession();

    expect(live.joinError).toContain('Could not reach');
    expect(doc.ytext.toString()).toBe(before);
    connect.mockRestore();
  });

  // Review finding R5.20, the part that is a decision rather than a bug: joining replaces the tab's text
  // with the host's copy, and autosave then writes that over the file. Nothing in the window said so.
  // A copy of what the tab held is kept first, and a copy that cannot be kept stops the join.
  it('keeps a copy of the tab\'s text before a join replaces it, and says where', async () => {
    const { createInvite, inviteToText } = await import('./relay/invite');
    const connect = vi.spyOn(LiveSession, 'connect').mockImplementation(async (_ydoc, _invite, _presence, _delays, beforeSync) => {
      beforeSync?.();
      return {
        status: 'connected',
        awareness: { awareness: null },
        destroy: async () => {},
        onStatusChange: undefined,
        onPeersChange: undefined,
      } as unknown as Awaited<ReturnType<typeof LiveSession.connect>>;
    });
    live.joinInviteText = inviteToText(createInvite('localhost:4444'));
    const before = calls.writes.length;

    await joinSession();

    const copy = calls.writes.slice(before).find((write) => write.path.startsWith('.abstract-tex/join-backups/main.tex.'));
    expect(copy?.contents).toBe('hello');
    expect(app.notice).toContain('.abstract-tex/join-backups/main.tex.');
    leaveLiveSession('main.tex');
    connect.mockRestore();
  });

  it('does not join when a copy of the tab\'s text cannot be kept, and leaves the document alone', async () => {
    const { createInvite, inviteToText } = await import('./relay/invite');
    const connect = vi.spyOn(LiveSession, 'connect');
    const working = ipcWriteFile;
    ipcWriteFile = async () => {
      throw new Error('disk full');
    };
    const doc = app.docs.get('main.tex')!;
    live.joinInviteText = inviteToText(createInvite('localhost:4444'));

    await joinSession();
    ipcWriteFile = working;

    expect(connect).not.toHaveBeenCalled();
    expect(live.joinError).toContain('copy');
    expect(live.joinError).toContain('disk full');
    expect(doc.ytext.toString()).toBe('hello');
    connect.mockRestore();
  });

  it('empties the document for the host\'s copy only once the session is connected', async () => {
    const { createInvite, inviteToText } = await import('./relay/invite');
    const doc = app.docs.get('main.tex')!;
    const seenAtConnection: string[] = [];
    const connect = vi.spyOn(LiveSession, 'connect').mockImplementation(async (_ydoc, _invite, _presence, _delays, beforeSync) => {
      seenAtConnection.push(doc.ytext.toString());
      beforeSync?.();
      return {
        status: 'connected',
        awareness: { awareness: null },
        destroy: async () => {},
        onStatusChange: undefined,
        onPeersChange: undefined,
      } as unknown as Awaited<ReturnType<typeof LiveSession.connect>>;
    });
    live.joinInviteText = inviteToText(createInvite('localhost:4444'));

    await joinSession();

    expect(seenAtConnection).toEqual(['hello']);
    expect(doc.ytext.toString()).toBe('');
    leaveLiveSession('main.tex');
    connect.mockRestore();
  });

  it('does nothing for the branch that is already checked out', async () => {
    await refreshGitStatus();
    const done = await switchToBranch('main');
    expect(done).toBe(true);
    expect(calls.gitVerbs.filter((verb) => verb.startsWith('switch'))).toEqual([]);
  });

  it('starts a branch under the trimmed name and closes the picker', async () => {
    await toggleBranchMenu();

    const done = await startBranch('  chapter-3-rewrite  ');

    expect(done).toBe(true);
    expect(calls.gitVerbs).toContain('create chapter-3-rewrite');
    expect(git.branchMenuOpen).toBe(false);
  });

  it('asks nothing for an empty name, and says what is missing', async () => {
    const done = await startBranch('   ');
    expect(done).toBe(false);
    expect(calls.gitVerbs.filter((verb) => verb.startsWith('create'))).toEqual([]);
    expect(git.error).toMatch(/name/i);
  });

  it('keeps the picker open and reports the sentence when Git refuses the name', async () => {
    await toggleBranchMenu();
    branchVerbError = '"second draft" cannot be used as a branch name. Use letters, numbers, hyphens and underscores, with no spaces.';

    const done = await startBranch('second draft');

    expect(done).toBe(false);
    expect(git.error).toContain('no spaces');
    expect(git.branchMenuOpen).toBe(true);
  });
});

describe('naming a version (A11)', () => {
  const row = (id: string): CommitRow => ({
    id,
    shortId: id.slice(0, 7),
    summary: id,
    author: 'Ada',
    time: 1_000,
    tags: [],
    wordDelta: 0,
  });

  beforeEach(async () => {
    commitsOnDisk = [row('c3c3c3c3'), row('a1a1a1a1')];
    await refreshGitStatus();
    git.namingCommit = null;
    git.error = null;
    calls.gitLogPages = [];
  });

  it('opens the name box for one row, and closing it forgets the row', () => {
    beginNamingVersion('a1a1a1a1');
    expect(git.namingCommit).toBe('a1a1a1a1');
    cancelNamingVersion();
    expect(git.namingCommit).toBeNull();
  });

  // The Graph is only re-read when HEAD moves, and a tag does not move HEAD, so the chip would
  // never appear if the controller did not ask for the history itself.
  it('names the version under the trimmed name, re-reads the history so the chip appears, and closes the box', async () => {
    beginNamingVersion('a1a1a1a1');

    const done = await nameVersion('a1a1a1a1', '  sent-to-supervisor ');

    expect(done).toBe(true);
    expect(calls.gitVerbs).toContain('tag a1a1a1a1 sent-to-supervisor');
    expect(calls.gitLogPages.length).toBeGreaterThan(0);
    expect(git.commits.find((c) => c.id === 'a1a1a1a1')?.tags).toContain('sent-to-supervisor');
    expect(git.namingCommit).toBeNull();
  });

  it('asks nothing for an empty name', async () => {
    const done = await nameVersion('a1a1a1a1', '  ');
    expect(done).toBe(false);
    expect(calls.gitVerbs.filter((v) => v.startsWith('tag'))).toEqual([]);
    expect(git.error).toMatch(/name/i);
  });

  it('keeps the box open and reports the sentence when Git refuses the name', async () => {
    beginNamingVersion('a1a1a1a1');
    tagVerbError = '"a b" cannot be used as a name for a version. Use letters, numbers, hyphens and underscores, with no spaces.';

    const done = await nameVersion('a1a1a1a1', 'a b');

    expect(done).toBe(false);
    expect(git.error).toContain('no spaces');
    expect(git.namingCommit).toBe('a1a1a1a1');
  });
});

// Sixth review pass (R6.x): flows that throw an author's text away or open a tab twice.
describe('opening another folder (R6.2)', () => {
  it('does not drop an edit that could not be saved: it says so and stays where it is', async () => {
    const working = ipcWriteFile;
    ipcWriteFile = async () => {
      throw new Error('No space left on device');
    };
    type(' and more');
    await vi.advanceTimersByTimeAsync(700);
    expect(app.dirty).toBe(true);

    await openFolder('/proj');
    ipcWriteFile = working;

    expect(app.docs.get('main.tex')?.text()).toBe('hello and more');
    expect(app.notice).toContain('main.tex');
    expect(app.notice).toMatch(/not saved|could not be saved/i);
  });

  it('does not drop the author\'s side of a conflict the bar is still asking about', async () => {
    disk.set('main.tex', 'changed by someone else');
    type(' mine');
    await fileChanged('main.tex');
    expect(app.conflict?.path).toBe('main.tex');

    await openFolder('/proj');

    expect(app.conflict?.path).toBe('main.tex');
    expect(app.docs.get('main.tex')?.text()).toBe('hello mine');
  });

  it('saves the edits it can save before it switches', async () => {
    type(' typed just now');
    await openFolder('/proj');
    expect(disk.get('main.tex')).toBe('hello typed just now');
  });
});

describe('opening the same file twice at once (R6.3)', () => {
  it('makes one tab, and keeps the text typed into it', async () => {
    disk.set('chapter.tex', 'one');
    let release!: () => void;
    readGate = { path: 'chapter.tex', until: new Promise<void>((resolve) => (release = resolve)) };
    const first = openFile('chapter.tex');
    const second = openFile('chapter.tex');
    release();
    readGate = null;
    await Promise.all([first, second]);

    expect(app.openTabs.filter((path) => path === 'chapter.tex')).toHaveLength(1);
    type(' kept');
    expect(app.docs.get('chapter.tex')?.text()).toBe('one kept');
  });
});

describe('pasting a DOI while the answer is on its way (R6.19)', () => {
  it('puts the cite where the paste was, though the author typed before it meanwhile', async () => {
    const { pasteTracking } = await import('./editor/paste');
    const view = {
      state: EditorState.create({ doc: 'see 10.1000/x and more', selection: { anchor: 4, head: 12 }, extensions: [pasteTracking] }),
      dispatch(spec: Parameters<EditorState['update']>[0]) {
        view.state = view.state.update(spec).state;
      },
    } as unknown as EditorView & { state: EditorState };
    let answer!: (value: { key: string; created: boolean }) => void;
    pasteCiteAnswer = () => new Promise((resolve) => (answer = resolve));

    const pending = pasteCite('10.1000/x', view, 4, 12);
    view.dispatch({ changes: { from: 0, insert: 'ABC' } }); // typed while the answer was out
    answer({ key: 'knuth1984', created: true });
    await pending;
    pasteCiteAnswer = async () => ({ key: 'knuth1984', created: true });

    expect(view.state.doc.toString()).toBe('ABCsee \\cite{knuth1984}x and more');
  });
});

describe('a disk that takes its time', () => {
  /** Saves that are answered by hand, oldest first. */
  let waiting: Array<{ contents: string; answer: () => void }> = [];
  // One left waiting would hold up every test after it.
  afterEach(() => waiting.forEach((save) => save.answer()));

  function slowSaves() {
    waiting = [];
    ipcWriteFile = (path, contents) =>
      new Promise((resolve) => {
        waiting.push({
          contents,
          answer: () => {
            disk.set(path, contents);
            resolve();
          },
        });
      });
    return waiting;
  }

  it('gets the saves of a file one at a time, so that the newest is the last', async () => {
    const waiting = slowSaves();
    type(' one');
    await vi.advanceTimersByTimeAsync(700);
    type(' two');
    await vi.advanceTimersByTimeAsync(700);
    expect(waiting.map((save) => save.contents)).toEqual(['hello one']);
    waiting[0]!.answer();
    await vi.advanceTimersByTimeAsync(0);
    waiting[1]!.answer();
    await vi.advanceTimersByTimeAsync(0);
    expect([disk.get('main.tex'), app.dirty]).toEqual(['hello one two', false]);
  });

  it('is not asked for a file that is being saved until that is done', async () => {
    const waiting = slowSaves();
    type(' one');
    await vi.advanceTimersByTimeAsync(700);
    calls.reads.length = 0;
    disk.set('main.tex', 'what was there before');
    const changed = fileChanged('main.tex');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.reads).toEqual([]);
    waiting[0]!.answer();
    await changed;
    await vi.advanceTimersByTimeAsync(0);
    expect([calls.reads, app.conflict]).toEqual([['main.tex'], null]);
  });

  it('has the save that is under way before Git is asked to do anything with the file', async () => {
    gitOnDisk = { staged: [], unstaged: [], conflicted: [] };
    discardAnswer = true;
    calls.gitVerbs.length = 0;
    const waiting = slowSaves();
    type(' one');
    await vi.advanceTimersByTimeAsync(700);
    const discarding = discardChange('main.tex', false);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.gitVerbs).toEqual([]);
    waiting[0]!.answer();
    await discarding;
    expect(calls.gitVerbs).toEqual(['discard main.tex']);
  });

  it('has the save that is under way before an earlier version is put back', async () => {
    const waiting = slowSaves();
    type(' one');
    await vi.advanceTimersByTimeAsync(700);
    restores.length = 0;
    Object.assign(snapshots, { selected: { id: 's1' }, filePath: 'main.tex', text: 'older', restoring: false });
    const restoring = restoreSnapshotFile();
    await vi.advanceTimersByTimeAsync(0);
    expect(restores).toEqual([]);
    waiting[0]!.answer();
    await restoring;
    expect(restores).toEqual([['s1', 'main.tex']]);
    closeSnapshot();
  });

  it('is spoken of when a save has had no answer, until it has', async () => {
    const waiting = slowSaves();
    type(' one');
    await vi.advanceTimersByTimeAsync(700 + 4999);
    expect(app.notice).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(app.notice).toContain(words.diskNotAnswering);
    waiting[0]!.answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.notice).toBeNull();
  });
});

describe('what happens to the open document while Home is up', () => {
  beforeEach(() => {
    startScreen.visible = true;
    startScreen.message = null;
    app.notice = null;
  });
  afterEach(() => {
    startScreen.visible = false;
    startScreen.message = null;
  });

  async function diskIsFull(during: () => Promise<unknown>): Promise<void> {
    ipcWriteFile = async () => {
      throw 'disk full';
    };
    await during();
    ipcWriteFile = defaultWriteFile;
  }

  it('a save that fails is said there and above the editor, and taken back from both', async () => {
    type('late ');
    await diskIsFull(() => vi.advanceTimersByTimeAsync(700));
    expect([startScreen.message?.kind, startScreen.message?.text]).toEqual(['refusal', app.notice]);
    expect(app.notice).toContain('Could not save main.tex: disk full');
    await vi.advanceTimersByTimeAsync(5000);
    expect([disk.get('main.tex'), startScreen.message, app.notice]).toEqual(['hellolate ', null, null]);
  });

  it('Ctrl S that fails says the same, each time it is pressed', async () => {
    type('late ');
    await diskIsFull(async () => {
      await saveNow();
      startScreen.message = null;
      await saveNow();
    });
    expect([startScreen.message?.text, app.dirty]).toEqual([expect.stringContaining('main.tex'), true]);
    await saveNow();
    expect([startScreen.message, app.notice, app.dirty]).toEqual([null, null, false]);
  });

  it('a question about a file changed elsewhere is said there, and again by Ctrl S', async () => {
    type('late ');
    disk.set('main.tex', 'theirs');
    await fileChanged('main.tex');
    expect(startScreen.message?.text).toBe(words.changedElsewhere('main.tex'));
    startScreen.message = null;
    await saveNow();
    expect(startScreen.message).toEqual({ kind: 'refusal', text: words.changedElsewhere('main.tex') });
    expect([app.notice, app.conflict?.path]).toEqual([null, 'main.tex']);
  });

  it('a file deleted elsewhere is said there and above the editor', async () => {
    disk.delete('main.tex');
    await fileChanged('main.tex');
    expect([startScreen.message?.text, app.notice]).toEqual([app.notice, expect.stringContaining('no longer on disk')]);
  });
});

describe('text pasted from a word processor', () => {
  it('is spoken of above the editor, once', () => {
    app.notice = null;
    toldOfWordPaste();
    expect(app.notice).toBe(words.pastedFromWord);
    app.notice = null;
    toldOfWordPaste();
    expect(app.notice).toBeNull();
  });
});

describe('cloning a project while a tab cannot be saved (R6.9)', () => {
  /** A tab that holds text the disk does not: the save is failing. */
  async function leaveAnUnsavableEdit(): Promise<() => void> {
    const working = ipcWriteFile;
    ipcWriteFile = async () => {
      throw new Error('No space left on device');
    };
    type(' unsaved');
    await vi.advanceTimersByTimeAsync(700);
    return () => {
      ipcWriteFile = working;
    };
  }

  it('downloads nothing, and says why in the window', async () => {
    const restore = await leaveAnUnsavableEdit();
    showCloneWindow();
    clone.url = 'https://github.com/ada/thesis.git';

    await cloneRepository();
    restore();

    expect(clones.asked).toEqual([]);
    expect(clone.visible).toBe(true);
    expect(clone.error).toContain('main.tex');
  });
});

describe('committing while a sync is running (R6.16)', () => {
  // The Commit button is disabled mid-sync ("the two should not race"), but Ctrl Enter in the message
  // box calls `commitStaged` directly and only `committing` was checked.
  it('commits nothing, by any route, until the sync has finished', async () => {
    gitOnDisk = { staged: [{ path: 'main.tex', kind: 'modified', renamedFrom: null }], unstaged: [], conflicted: [] };
    await refreshGitStatus();
    git.message = 'Revised the introduction';
    git.syncing = true;

    await commitStaged();
    git.syncing = false;

    expect(calls.gitVerbs.filter((verb) => verb.startsWith('commit'))).toEqual([]);
    expect(git.committing).toBe(false);
  });
});

describe('a file read that finishes after another folder was opened (R6.3)', () => {
  it('is not opened into the new project', async () => {
    disk.set('chapter.tex', 'one');
    let release!: () => void;
    readGate = { path: 'chapter.tex', until: new Promise<void>((resolve) => (release = resolve)) };
    const slow = openFile('chapter.tex');
    await openFolder('/proj');
    release();
    readGate = null;
    await slow;

    expect(app.openTabs).not.toContain('chapter.tex');
    expect(app.openTabs).toEqual(['main.tex']);
  });
});

describe('a build of the previous project that finishes after another folder was opened (R6.6)', () => {
  const oldProjectsError = {
    title: '_ used outside maths',
    explanation: '`_` means "subscript" and only works inside maths mode.',
    line: 3,
    file: 'main.tex',
    openFiles: ['main.tex'],
    severity: 'error' as const,
    rule: 'missing-dollar',
    rawMessage: 'Missing $ inserted.',
    fix: null,
  };
  // Rust numbers every build of the run from one counter, so the next project's first build is
  // numbered after the old project's last (and 5 and 6, not 1 and 2, so that a floor which is one
  // too high cannot hide behind the numbers the other tests use).
  const oldBuild = 5;
  const newBuild = 6;
  const oldBuildFinished = (success: boolean): CompileEvent => ({
    status: 'finished',
    generation: oldBuild,
    success,
    pdfPath: success ? '/old/.abstract-tex/build/main.pdf' : null,
    logPath: null,
    diagnostics: success ? [] : [oldProjectsError],
    durationMs: 900,
    stderr: '',
  });

  beforeEach(() => {
    app.drawerOpen = false;
    // The old project's build is under way when the author opens the other folder.
    compileHandler({ status: 'started', generation: oldBuild, rootFile: 'main.tex' });
  });

  it("does not put its PDF on the new project's screen", async () => {
    await openFolder('/proj');
    compileHandler(oldBuildFinished(true));

    expect(app.pdfUrl).toBeNull();
    expect(app.compile.phase).toBe('idle');
  });

  it("does not put its errors in the new project's drawer", async () => {
    await openFolder('/proj');
    compileHandler(oldBuildFinished(false));

    expect(app.compile.diagnostics).toEqual([]);
    expect(app.compile.phase).toBe('idle');
    expect(app.drawerOpen).toBe(false);
  });

  it('ignores its progress lines, its draft and its failure as well', async () => {
    await openFolder('/proj');

    compileHandler({ status: 'progress', generation: oldBuild, message: 'Downloading amsmath.sty' });
    expect(app.compile.progress).toBeNull();

    compileHandler({
      status: 'draft',
      generation: oldBuild,
      chapter: 'chapters/03-method',
      pdfPath: '/old/.abstract-tex/draft/build/main.pdf',
      durationMs: 2000,
    });
    expect(app.pdfUrl).toBeNull();
    expect(app.pdfDraftOf).toBeNull();

    compileHandler({ status: 'failed', generation: oldBuild, message: 'no engine', reason: null });
    expect(app.compile.phase).toBe('idle');
    expect(app.drawerOpen).toBe(false);
  });

  it("still shows the new project's own build", async () => {
    await openFolder('/proj');
    compileHandler({ status: 'started', generation: newBuild, rootFile: 'main.tex' });
    compileHandler({
      status: 'finished',
      generation: newBuild,
      success: true,
      pdfPath: '/proj/.abstract-tex/build/main.pdf',
      logPath: null,
      diagnostics: [],
      durationMs: 900,
      stderr: '',
    });

    expect(app.compile.phase).toBe('ok');
    expect(app.pdfUrl).toContain('/proj/.abstract-tex/build/main.pdf');
  });
});

describe('an outline requested in the previous project (R6.6)', () => {
  it("is not painted on the new project's tab when both have a main.tex", async () => {
    type('\\section{Old}');
    await app.activeDoc!.save();
    disk.set('main.tex', 'another project, no headings');
    let release!: () => void;
    lspRequestGate = new Promise<void>((resolve) => (release = resolve));
    const slow = refreshOutline(); // asks the old project's server; its answer is held back
    await vi.advanceTimersByTimeAsync(0);

    await openFolder('/proj'); // the new project's own refresh passes the gate and finds no headings
    await vi.advanceTimersByTimeAsync(0);
    expect(app.outline).toEqual([]);
    release();
    await slow;

    expect(app.activePath).toBe('main.tex'); // the same path in the other project: a path check cannot tell
    expect(app.outline).toEqual([]);
  });
});

describe('closing a tab whose text cannot be saved (R6.4)', () => {
  it('keeps the tab and says why, instead of doing nothing', async () => {
    const working = ipcWriteFile;
    ipcWriteFile = async () => {
      throw new Error('Permission denied');
    };
    type(' unsaved');

    await expect(closeTab('main.tex')).resolves.toBeUndefined();
    ipcWriteFile = working;

    expect(app.openTabs).toContain('main.tex');
    expect(app.notice).toContain('main.tex');
    expect(app.notice).toContain('Permission denied');
  });
});

describe('a selection made in another tab (R7.1)', () => {
  const ready: AssistantStatus = {
    provider: { kind: 'anthropic', model: 'claude-x', address: 'https://api.anthropic.com' },
    hasKey: true,
    enabled: true,
    inspectFirst: false,
  };

  it('is not the selection of the tab now showing, so Comment on selection asks for one', async () => {
    disk.set('chapter.tex', 'A different file, with its own words in it.');
    reportSelection('main.tex', 0, 5); // "hello", selected in main.tex
    await openFile('chapter.tex'); // a new editor view reports nothing until the cursor moves

    startComment();

    expect(comments.draft).toBeNull();
    expect(app.notice).toMatch(/Select some text/);
  });

  it('is still the selection in the tab it was made in', () => {
    reportSelection('main.tex', 0, 5);
    startComment();
    expect(comments.draft).toMatchObject({ file: 'main.tex', quote: 'hello', from: 0, to: 5 });
  });

  it('is not what an assistant action sends when another tab is showing', async () => {
    disk.set('chapter.tex', 'A different file, with its own words in it.');
    assistantStatusOnDisk = ready;
    await refreshAssistant();
    reportSelection('main.tex', 0, 5);
    await openFile('chapter.tex');

    await askAssistant({ kind: 'tighten' });

    expect(reviewCalls.prepared).toEqual([]);
    expect(reviewCalls.proposed).toEqual([]);
    expect(app.notice).toMatch(/Select some text/);
  });

  it('an empty selection forgets the earlier one', () => {
    reportSelection('main.tex', 0, 5);
    reportSelection('main.tex', 3, 3);
    expect(assistant.selection).toBeNull();
  });
});

describe('launching (S17.4)', () => {
  beforeEach(() => {
    app.project = null; // as at launch
    app.launching = true;
    startScreen.visible = false;
    startScreen.message = null;
  });

  it('starts on the start screen without waiting for the engine', async () => {
    engineNeverAnswers = true;
    await start();
    expect([startScreen.visible, app.launching]).toEqual([true, false]);
  });

  it('a folder on the command line skips it', async () => {
    initialProjectAnswer = '/proj';
    await start();
    expect([startScreen.visible, app.launching, app.project?.rootDir]).toEqual([false, false, '/proj']);
  });

  it('one that cannot be opened lands on it, with the sentence', async () => {
    initialProjectAnswer = '/nowhere';
    openProjectAnswer = Promise.reject(new Error('/nowhere is not a folder'));
    openProjectAnswer.catch(() => {});
    await start();
    expect([startScreen.visible, app.launching]).toEqual([true, false]);
    expect(startScreen.message).toEqual({ kind: 'refusal', text: expect.stringContaining('not a folder') });
  });

  it('a refusal is said on the start screen when that is what is showing', async () => {
    app.project = project; // Home over an open document says it on Home, not behind it
    startScreen.visible = true;
    openProjectAnswer = Promise.reject(new Error('not a folder'));
    openProjectAnswer.catch(() => {});
    await openFolder('/nowhere');
    expect([startScreen.message?.kind, app.notice, startScreen.visible]).toEqual(['refusal', null, true]);
  });

  it('the palette opens with no document, with only what works without one', () => {
    app.commandPaletteVisible = false;
    toggleCommandPalette();
    expect(app.commandPaletteVisible).toBe(true);
    expect(paletteCommands(false).map((c) => c.id).sort()).toEqual(['clone-repository']);
    expect(paletteCommands(true)).toEqual(allCommands());
  });
});

describe('a document that is still settling in when another is opened (S17.8)', () => {
  it('neither ends the other one’s opening nor opens its own files there', async () => {
    const gate = deferred<void>();
    lspStartGate = gate.promise;
    const first = openFolder('/first');
    await vi.advanceTimersByTimeAsync(0);
    const answer = deferred<ProjectInfo>();
    openProjectAnswer = answer.promise;
    const second = openFolder('/second');
    await vi.advanceTimersByTimeAsync(0);
    expect(app.opening).toBe('second');
    const compiles = calls.compiles;
    lspStartGate = null;
    gate.resolve();
    await first;
    expect([app.opening, calls.compiles]).toEqual(['second', compiles]);

    answer.resolve({ ...project, rootDir: '/second' });
    expect(await second).toBe(true);
    expect([app.opening, app.project?.rootDir]).toEqual([null, '/second']);
  });

  it('stops once the other one is open', async () => {
    const gate = deferred<void>();
    lspStartGate = gate.promise;
    const first = openFolder('/first', { file: 'other.tex' });
    await vi.advanceTimersByTimeAsync(0);
    lspStartGate = null;
    await openFolder('/second');
    const compiles = calls.compiles;
    gate.resolve();
    await first;
    expect([app.activePath, calls.compiles]).toEqual(['main.tex', compiles]);
  });
});

describe('saving the PDF (S17.7)', () => {
  const PICKED = 'pickSavePath /home/ana/Documents/Thesis draft.pdf';

  /** The open document, built and with a PDF. */
  async function built() {
    compileHandler({ status: 'started', generation: 6, rootFile: 'main.tex' });
    compileHandler({
      status: 'finished', generation: 6, success: true, pdfPath: '/proj/.abstract-tex/build/main.pdf', logPath: null, durationMs: 1, diagnostics: [], stderr: '',
    });
    await vi.advanceTimersByTimeAsync(0);
    calls.compiles = 6;
    calls.order.length = 0;
    savePathAnswer = '/out/a.pdf';
    startScreen.visible = false;
  }

  it('asks where first, then builds what is unsaved, and saves that build', async () => {
    await built();
    type('more');
    await savePdf();
    expect(calls.order).toEqual([PICKED, 'compile', 'savePdf /out/a.pdf 7']);
    expect(app.savedPdf).toEqual({ name: 'a.pdf', place: ['Documents'], isNewest: true });
    expect(savedPdfSentence(app.savedPdf!)).toBe(words.savedPdf('a.pdf', 'Documents'));
  });

  it('asks for no build when nothing changed', async () => {
    await built();
    await savePdf();
    expect(calls.order).toEqual([PICKED, 'savePdf /out/a.pdf 6']);
  });

  it('builds first when a file of the document was replaced or deleted outside', async () => {
    for (const [path, exists] of [['/proj/figures/chart.png', true], ['/proj/refs.bib', false]] as const) {
      await built();
      fsHandler({ path, exists });
      await vi.advanceTimersByTimeAsync(5000);
      await savePdf();
      expect(calls.order).toEqual([PICKED, 'compile', 'savePdf /out/a.pdf 7']);
      // That build is of it: once is enough.
      calls.order.length = 0;
      await savePdf();
      expect(calls.order).toEqual([PICKED, 'savePdf /out/a.pdf 7']);
    }
  });

  it('a build that could not be asked for leaves it still to be built', async () => {
    await built();
    fsHandler({ path: '/proj/figures/chart.png', exists: true });
    compileRefused = true;
    await savePdf();
    expect(app.savedPdf?.isNewest).toBe(false);
    compileRefused = false;
    compileHandler({ status: 'started', generation: 6, rootFile: 'main.tex' }); // it is not `failed` that decides
    await savePdf();
    expect(calls.order.at(-2)).toBe('compile');
  });

  it('a PDF saved into the folder of the document is not a change to it', async () => {
    await built();
    savePathAnswer = '/proj/Thesis';
    await savePdf();
    fsHandler({ path: '/proj/Thesis.pdf', exists: true });
    await vi.advanceTimersByTimeAsync(5000);
    calls.order.length = 0;
    await savePdf();
    expect(calls.order).toEqual([PICKED, 'savePdf /proj/Thesis 6']);
  });

  it('text saved for an opening that was refused is built, and is in the PDF that is saved', async () => {
    await built();
    type('more');
    openProjectAnswer = Promise.reject(new Error('/nowhere is not a folder'));
    openProjectAnswer.catch(() => {});
    await openFolder('/nowhere');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.order.filter((entry) => entry === 'compile')).toHaveLength(1);
    await savePdf();
    expect(calls.order.slice(-2)).toEqual([PICKED, 'savePdf /out/a.pdf 7']);
    // Nothing saved, nothing built.
    await openFolder('/nowhere');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.order.filter((entry) => entry === 'compile')).toHaveLength(1);
  });

  it('and so is text saved for a clone that was not made', async () => {
    await built();
    type('more');
    parentFolderAnswer = null;
    clone.url = 'https://example.com/a.git';
    await cloneRepository();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.order).toContain('compile');
  });

  it('saves the build that is being asked for, when one is', async () => {
    await built();
    void triggerCompile(); // its `started` has not been heard yet
    await savePdf();
    expect(calls.order.at(-1)).toBe('savePdf /out/a.pdf 7');
  });

  it('builds first when this document has not been built since it was opened', async () => {
    await built();
    app.compile = { ...app.compile, phase: 'idle' };
    await savePdf();
    expect(calls.order).toEqual([PICKED, 'compile', 'savePdf /out/a.pdf 7']);
  });

  it('builds again when the last build could not run at all', async () => {
    await built();
    compileHandler({ status: 'failed', generation: 6, message: 'no engine', reason: null });
    await savePdf();
    expect(calls.order).toEqual([PICKED, 'compile', 'savePdf /out/a.pdf 7']);
  });

  it('says so when the PDF is an older one', async () => {
    await built();
    savePdfAnswer = () => ({ name: 'a.pdf', place: ['Documents'], isNewest: false });
    await savePdf();
    expect(savedPdfSentence(app.savedPdf!)).toBe(words.savedOlderPdf('a.pdf', 'Documents'));
  });

  it('says so when some text could not be saved', async () => {
    await built();
    type('more');
    const working = ipcWriteFile;
    ipcWriteFile = async () => {
      throw new Error('No space left on device');
    };
    await savePdf();
    ipcWriteFile = working;
    expect(app.savedPdf?.isNewest).toBe(false);
  });

  it('says so when no build could be asked for', async () => {
    await built();
    type('more');
    compileRefused = true;
    await savePdf();
    expect([calls.order.at(-1), app.savedPdf?.isNewest]).toEqual(['savePdf /out/a.pdf 6', false]);
  });

  it('is off until there is a first PDF, and on for a document that has one from before', async () => {
    await openFolder('/proj');
    calls.order.length = 0;
    await savePdf();
    expect([app.hasPdf, calls.order]).toEqual([false, []]);
    openProjectAnswer = Promise.resolve({ ...project, hasPdf: true });
    await openFolder('/proj');
    expect(app.hasPdf).toBe(true);
  });

  it('a draft of one chapter is not a first PDF', async () => {
    await openFolder('/proj');
    compileHandler({ status: 'started', generation: 99, rootFile: 'main.tex' });
    compileHandler({ status: 'draft', generation: 99, chapter: 'a', pdfPath: '/d.pdf', durationMs: 1 });
    expect(app.hasPdf).toBe(false);
  });

  it('does nothing when the dialog is cancelled', async () => {
    await built();
    savePathAnswer = null;
    await savePdf();
    expect([app.savedPdf, calls.order]).toEqual([null, [PICKED]]);
  });

  it('is not asked twice, and says that it is waiting', async () => {
    await built();
    const answer = deferred<SavedPdf>();
    savePdfAnswer = () => answer.promise;
    const saving = savePdf();
    await savePdf();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.savingPdf).toBe(true);
    answer.resolve({ name: 'a.pdf', place: [], isNewest: true });
    await saving;
    expect(app.savingPdf).toBe(false);
    expect(calls.order.filter((entry) => entry === PICKED)).toHaveLength(1);
  });

  it('a refusal is said, and nothing is claimed to be saved', async () => {
    await built();
    savePdfAnswer = () => Promise.reject('There is no PDF yet.');
    await savePdf();
    expect([app.savedPdf, app.notice]).toEqual([null, 'There is no PDF yet.']);
  });

  it('builds once more when the PDF that is kept is gone, and only once', async () => {
    await built();
    const saved: SavedPdf = { name: 'a.pdf', place: [], isNewest: true };
    const answers: SavingAnswer[] = [{ kind: 'notKept' }, saved];
    savePdfAnswer = () => answers.shift()!;
    await savePdf();
    expect(calls.order).toEqual([PICKED, 'savePdf /out/a.pdf 6', 'compile', 'savePdf /out/a.pdf 7 again']);
    expect([app.savedPdf, app.notice]).toEqual([saved, null]);

    calls.order.length = 0;
    savePdfAnswer = () => ({ kind: 'notKept' });
    await savePdf();
    expect(calls.order.filter((entry) => entry === 'compile')).toHaveLength(1);
    expect([app.savedPdf, app.notice]).toEqual([null, words.pdfNotKept]);
  });

  it('speaks of the list of problems only when there is one', async () => {
    await built();
    savePdfAnswer = () => ({ kind: 'noPdf' });
    await savePdf();
    expect(app.notice).toBe(words.noPdf);
    app.compile = { ...app.compile, diagnostics: [{} as (typeof app.compile.diagnostics)[number]] };
    await savePdf();
    expect([app.notice, calls.order.includes('compile')]).toEqual([words.noPdfForProblems, false]);
  });

  it('what was saved is not said over another document', async () => {
    await built();
    await savePdf();
    await openFolder('/other');
    expect(app.savedPdf).toBeNull();
  });

  it('one that another document overtook is not said there', async () => {
    await built();
    const answer = deferred<SavedPdf>();
    savePdfAnswer = () => answer.promise;
    const saving = savePdf();
    await vi.advanceTimersByTimeAsync(0);
    await openFolder('/other');
    answer.reject('Another document was opened meanwhile, so nothing was saved.');
    await saving;
    expect([app.savedPdf, app.savingPdf]).toEqual([null, false]);
    expect(app.notice).toContain('Another document');
  });

  it('a PDF of another main file is not offered as the new one\'s', async () => {
    await built();
    setRootAnswer = { ...project, rootFile: 'letter.tex', hasPdf: false };
    await setRootFile('letter.tex');
    expect([app.hasPdf, app.pdfUrl, calls.order]).toEqual([false, null, ['compile']]);
    // The same file again: nothing is taken away.
    await built();
    setRootAnswer = { ...project, rootFile: 'letter.tex', hasPdf: true };
    await setRootFile('letter.tex');
    expect([app.hasPdf, app.pdfUrl === null]).toEqual([true, false]);
  });

  it('is in the palette', () => {
    expect(allCommands().find((c) => c.id === 'save-pdf')?.title).toBe('Save PDF…');
  });
});

describe('the title of the open document (S17.3)', () => {
  const finished = (success: boolean): CompileEvent => ({
    status: 'finished', generation: 1, success, pdfPath: '/proj/.abstract-tex/build/main.pdf', logPath: null, durationMs: 1, diagnostics: [], stderr: '',
  });

  it('is read again after a good build, and not after a failed one', async () => {
    documentTitleAnswer = 'On Bees';
    compileHandler(finished(false));
    await vi.advanceTimersByTimeAsync(0);
    expect(app.project?.title).toBe('proj');
    compileHandler(finished(true));
    await vi.advanceTimersByTimeAsync(0);
    expect(app.project?.title).toBe('On Bees');
  });

  it('names the window, and again when it changes (S17.5)', async () => {
    calls.windowTitles.length = 0;
    openProjectAnswer = Promise.resolve({ ...project, title: 'Thesis draft' });
    await openFolder('/proj');
    documentTitleAnswer = 'Thesis';
    compileHandler(finished(true));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.windowTitles).toEqual(['Thesis draft - Abstract-Tex', 'Thesis - Abstract-Tex']);
  });

  it('is not put on a document opened since', async () => {
    const late = deferred<string>();
    documentTitleAnswer = late.promise;
    compileHandler(finished(true));
    await openFolder('/other');
    late.resolve('The old one');
    await vi.advanceTimersByTimeAsync(0);
    expect(app.project?.title).toBe('proj');
  });
});

describe('the document’s settings (S18.6)', () => {
  it('are asked for when it is opened, and when one of its files is saved or changes on disk', async () => {
    calls.settingsReads = 0;
    await openFolder('/proj');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.settingsReads).toBe(1);
    type('\\usepackage{x}');
    await vi.advanceTimersByTimeAsync(1100);
    expect(calls.settingsReads).toBe(2);
    disk.set('main.tex', 'other');
    await fileChanged('main.tex');
    await vi.advanceTimersByTimeAsync(400);
    expect(calls.settingsReads).toBe(3);
    disk.set('notes.txt', '');
    await fileChanged('notes.txt');
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.settingsReads).toBe(3);
  });

  it('are asked for when the folder, read again, has another main file', async () => {
    calls.settingsReads = 0;
    rootOnDisk = 'thesis.tex';
    await fileChanged('notes.txt');
    await vi.advanceTimersByTimeAsync(1000);
    rootOnDisk = 'main.tex';
    expect(calls.settingsReads).toBe(1);
  });

  it('are asked for when another file becomes the main one', async () => {
    calls.settingsReads = 0;
    await setRootFile('main.tex');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.settingsReads).toBe(1);
  });
});

describe('the picture of page one (S17.15)', () => {
  const finished = (generation = 1): CompileEvent => ({
    status: 'finished', generation, success: true, pdfPath: '/proj/.abstract-tex/build/main.pdf', logPath: null, durationMs: 1, diagnostics: [], stderr: '',
  });
  /** What the pane was asked to draw. */
  let asked: Array<[string, number]> = [];
  beforeEach(() => {
    asked = [];
    calls.pictures.length = 0;
    drawsFirstPage(async (url, width) => {
      asked.push([url, width]);
      return new Blob([new Uint8Array([0x89, 0x50, 0xff])]);
    });
  });
  afterEach(() => drawsFirstPage(null));

  it('is of the PDF that was built, and is kept under its folder', async () => {
    compileHandler(finished());
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toEqual([[app.pdfUrl, 320]]);
    expect(calls.pictures).toEqual([[project.rootDir, btoa('\x89P\xff')]]);
  });

  it('waits for the keys to stop', async () => {
    compileHandler(finished());
    await vi.advanceTimersByTimeAsync(4000);
    typeInto('main.tex', 'x');
    await vi.advanceTimersByTimeAsync(4000);
    expect(asked).toEqual([]);
  });

  it('is not drawn once another document is open, nor kept if that happens meanwhile', async () => {
    compileHandler(finished());
    await openFolder('/other');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toEqual([]);

    const slow = deferred<Blob>();
    drawsFirstPage(() => slow.promise);
    compileHandler(finished(50));
    await vi.advanceTimersByTimeAsync(5000);
    await openFolder('/third');
    slow.resolve(new Blob([]));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.pictures).toEqual([]);
  });

  it('is not drawn of a draft, nor while another build runs, nor beside a comparison', async () => {
    compileHandler(finished());
    compileHandler({ status: 'started', generation: 2, rootFile: 'main.tex' });
    await vi.advanceTimersByTimeAsync(6000);
    compileHandler(finished(2));
    app.pdfUrl = 'asset://draft.pdf';
    await vi.advanceTimersByTimeAsync(6000);
    compileHandler(finished(3));
    compare.view = { ...compare.view, phase: 'ready', pdfUrl: 'asset://diff.pdf' };
    expect(compare.mode).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(asked).toEqual([]);
    clearComparison();
  });
});

describe('opening a folder leaves the window alive, and can be stopped (S17.2)', () => {
  /** Start opening another folder whose answer the test holds back. */
  async function startOpening() {
    const slow = deferred<ProjectInfo>();
    openProjectAnswer = slow.promise;
    const opening = openFolder('/other/essay');
    await vi.advanceTimersByTimeAsync(0);
    return { slow, opening };
  }

  it('an edit made while another folder is being opened is never written', async () => {
    const { slow, opening } = await startOpening();
    expect(app.opening).toBe('essay');
    app.docs.get('main.tex')!.ytext.insert(0, 'late ');
    await vi.advanceTimersByTimeAsync(5000);
    slow.resolve({ ...project, rootDir: '/other/essay' });
    expect(await opening).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.writes).toEqual([]);
    expect(app.opening).toBeNull();
  });

  it('a file deleted elsewhere meanwhile is not written back unasked when the opening is refused', async () => {
    const { slow, opening } = await startOpening();
    disk.delete('main.tex');
    await fileChanged('main.tex');
    slow.reject(new Error('over'));
    await opening;
    await vi.advanceTimersByTimeAsync(5000);
    expect([calls.writes, app.dirty]).toEqual([[], true]);
    type(' more');
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('main.tex')).toBe('hello more');
  });

  it('one that had unsaved words is written back, once saves are let go', async () => {
    const { slow, opening } = await startOpening();
    type(' late');
    disk.delete('main.tex');
    await fileChanged('main.tex');
    expect(calls.writes).toEqual([]);
    slow.reject(new Error('over'));
    await opening;
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('main.tex')).toBe('hello late');
  });

  describe('*Stop* while the open document is still being saved', () => {
    async function stopDuringSave(save: () => Promise<void>) {
      calls.opened.length = 0;
      startScreen.visible = true;
      type('x');
      ipcWriteFile = save;
      const opening = openFolder('/other/essay');
      await vi.advanceTimersByTimeAsync(0);
      await stopOpening();
      return opening;
    }

    it('opens nothing, and says nothing', async () => {
      const saved = deferred<void>();
      const opening = stopDuringSave(() => saved.promise);
      await vi.advanceTimersByTimeAsync(0);
      saved.resolve();
      expect([await opening, calls.opened, startScreen.message]).toEqual([false, [], null]);
      startScreen.visible = false;
    });

    it('ends although the disk never answers, and says what is not saved; that is built when it is', async () => {
      const saved = deferred<void>();
      const opening = stopDuringSave(() => saved.promise);
      await vi.advanceTimersByTimeAsync(1000);
      expect([await opening, calls.opened, startScreen.message?.text]).toEqual([false, [], words.stillBeingSaved('main.tex')]);
      const builds = calls.compiles;
      saved.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect([calls.compiles, app.dirty]).toEqual([builds + 1, false]);
      startScreen.visible = false;
    });

    it('takes back what it said once everything typed since is saved too', async () => {
      const saved = deferred<void>();
      startScreen.visible = true;
      ipcWriteFile = () => saved.promise;
      type('x');
      await vi.advanceTimersByTimeAsync(8000);
      type('y');
      await vi.advanceTimersByTimeAsync(2000);
      const opening = openFolder('/other/essay');
      await vi.advanceTimersByTimeAsync(5000);
      await stopOpening();
      await vi.advanceTimersByTimeAsync(1000);
      await opening;
      expect(startScreen.message?.text).toBe(words.stillBeingSaved('main.tex'));
      newProject.error = words.stillBeingSaved('main.tex'); // where *Create* was pressed, it is said there
      saved.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect([startScreen.message, newProject.error, app.notice, app.dirty]).toEqual([null, null, null, false]);
      startScreen.visible = false;
    });

    it('does not hide that the save failed', async () => {
      const saved = deferred<void>();
      const opening = stopDuringSave(() => saved.promise);
      await vi.advanceTimersByTimeAsync(0);
      saved.reject('disk full');
      expect([await opening, startScreen.message?.text]).toEqual([false, expect.stringContaining('main.tex could not be saved')]);
      startScreen.visible = false;
    });
  });

  it('a file of the same name still being read in the one before does not keep it without a tab', async () => {
    await closeTab('main.tex');
    const read = deferred<void>();
    readGate = { path: 'main.tex', until: read.promise };
    void openFile('main.tex');
    await vi.advanceTimersByTimeAsync(0);
    readGate = null;
    await openFolder('/other/essay');
    expect(app.activePath).toBe('main.tex');
    const doc = app.activeDoc;
    read.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect([app.openTabs, app.activeDoc === doc]).toEqual([['main.tex'], true]);
  });

  it('the document that was opened saves its own edits', async () => {
    const { slow, opening } = await startOpening();
    slow.resolve({ ...project, rootDir: '/other/essay' });
    await opening;
    app.docs.get('main.tex')!.ytext.insert(0, 'new ');
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.writes).toEqual([{ path: 'main.tex', contents: 'new hello' }]);
  });

  it('a refused opening says why, keeps the document, and lets its saves go', async () => {
    const focusBefore = app.editorFocusRequest;
    const { slow, opening } = await startOpening();
    app.docs.get('main.tex')!.ytext.insert(0, 'late ');
    slow.reject(new Error('not a folder'));
    expect(await opening).toBe(false);
    expect([app.opening, app.notice, app.project?.rootDir]).toEqual([null, expect.stringContaining('not a folder'), '/proj']);
    expect(app.editorFocusRequest).toBe(focusBefore + 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.writes.map((w) => w.path)).toEqual(['main.tex']); // the edit made meanwhile
  });

  it('a conflict bar that appeared during a refused opening keeps its own hold', async () => {
    const { slow, opening } = await startOpening();
    app.docs.get('main.tex')!.ytext.insert(0, 'mine ');
    disk.set('main.tex', 'someone else');
    await fileChanged('main.tex');
    slow.reject(new Error('not a folder'));
    await opening;
    expect(app.conflict?.path).toBe('main.tex');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.writes).toEqual([]);
  });

  it('Stop asks Rust, keeps the document, and says nothing', async () => {
    const { slow, opening } = await startOpening();
    whenStopped = () => slow.reject('Opening was stopped.');
    await stopOpening();
    expect(calls.openingsStopped).toBe(1);
    expect([await opening, app.notice, app.project?.rootDir]).toEqual([false, null, '/proj']);
  });

  it('Stop with nothing being opened asks nobody', async () => {
    await stopOpening();
    expect(calls.openingsStopped).toBe(0);
  });

  it('a second request while one is being opened does nothing', async () => {
    const { slow, opening } = await startOpening();
    expect(await openFolder('/third')).toBe(false);
    expect(calls.opened).toEqual(['/proj', '/other/essay']);
    slow.reject(new Error('over'));
    await opening;
  });

  it('saving and building wait until the opening is over', async () => {
    const { slow, opening } = await startOpening();
    const compilesBefore = calls.compiles;
    app.docs.get('main.tex')!.ytext.insert(0, 'late ');
    await saveNow();
    await triggerCompile();
    expect([calls.writes, calls.compiles]).toEqual([[], compilesBefore]);
    slow.reject(new Error('over'));
    await opening;
    await vi.advanceTimersByTimeAsync(0);
    // The build asked for meanwhile is made now, of the text it was asked for.
    expect([calls.writes.length, calls.compiles]).toEqual([1, compilesBefore + 1]);
  });

  it('a tab that opens during it is held like the rest', async () => {
    disk.set('chapter.tex', 'chapter');
    const { slow, opening } = await startOpening();
    await openFile('chapter.tex');
    app.docs.get('chapter.tex')?.ytext.insert(0, 'late ');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.writes).toEqual([]);
    slow.reject(new Error('over'));
    await opening;
  });

  it('names the document when it is given a name', async () => {
    const slow = deferred<ProjectInfo>();
    openProjectAnswer = slow.promise;
    const opening = openFolder('/other/essay', { name: 'On Bees' });
    expect(app.opening).toBe('On Bees');
    slow.reject(new Error('over'));
    await opening;
  });
});

describe('opening another folder leaves nothing of the previous project on screen (R7.2)', () => {
  it('forgets a comment being written, so it cannot be saved into the new project', async () => {
    reportSelection('main.tex', 0, 5);
    startComment();
    comments.body = 'check this';
    expect(comments.draft).not.toBeNull();

    await openFolder('/proj');

    expect(comments.draft).toBeNull();
    expect(comments.body).toBe('');
    await saveComment();
    expect(calls.commentsAdded).toEqual([]);
  });

  const old: CommentRow = {
    id: 'old1', file: 'main.tex', author: 'A', body: 'from the old project', quote: 'hello',
    created: 1, resolved: false, state: 'anchored', from: 0, to: 5,
  };

  it('forgets the comment list, so Resolve cannot be pressed on a row the new project does not hold', async () => {
    commentRowsOnDisk = [old];
    commentsKeptHere = true;
    showActivityView('comments');
    await vi.advanceTimersByTimeAsync(0);
    showActivityView('files'); // another view is showing: nothing re-reads the list for it
    expect(comments.rows).toEqual([old]);

    await openFolder('/proj');

    expect(comments.rows).toBeNull();
    expect(comments.error).toBeNull();
    expect(comments.keptHere).toBe(false);
  });

  it('says when the comments are kept on this computer (S18.15)', async () => {
    commentRowsOnDisk = [old];
    commentsKeptHere = true;
    showActivityView('comments');
    await vi.advanceTimersByTimeAsync(0);
    expect([comments.rows, comments.keptHere]).toEqual([[old], true]);
  });

  it('forgets the comment list, and reads the new project\'s when the Comments view is the one showing', async () => {
    commentRowsOnDisk = [old];
    showActivityView('comments');
    await vi.advanceTimersByTimeAsync(0);
    expect(comments.rows).toEqual([old]);

    commentRowsOnDisk = []; // the new project has none
    await openFolder('/proj');
    await vi.advanceTimersByTimeAsync(0);

    expect(comments.rows).toEqual([]); // read again, not left as the old list and not left "Reading…" for good
  });

  it('forgets the offer to commit a finished live session', async () => {
    live.commitOffer = { path: 'main.tex', message: 'Edited together with Sam', error: null, committing: false };
    await openFolder('/proj');
    expect(live.commitOffer).toBeNull();
    await acceptCommitOffer();
    expect(calls.gitVerbs.filter((verb) => verb.startsWith('commitFile'))).toEqual([]);
  });

  it('closes a diff that was open', async () => {
    await openChangeRow('main.tex', false, false);
    expect(diffView.open).not.toBeNull();
    await openFolder('/proj');
    expect(diffView.open).toBeNull();
    expect(diffView.sides).toBeNull();
  });

  it('drops a suggestion under review, and tells Rust to forget it', async () => {
    assistant.review = reviewFrom(
      { id: 41, original: 'hello', hunks: [{ start: 0, end: 5, replacement: 'hi', refusal: null }], unknownKeys: [] },
      'main.tex',
      0,
      'Tighten',
    );
    await openFolder('/proj');
    expect(assistant.review).toBeNull();
    expect(reviewCalls.discarded).toContain(41);
  });

  it('drops a request that was shown and not sent, and tells Rust to forget it', async () => {
    assistantStatusOnDisk = { ...assistantStatusOnDisk, provider: { kind: 'anthropic', model: 'claude-x', address: 'https://api.anthropic.com' }, hasKey: true, enabled: true };
    await refreshAssistant();
    await explainWithAssistant({
      title: 't', explanation: 'e', line: 1, file: 'main.tex', openFiles: ['main.tex'], severity: 'error',
      rule: null, rawMessage: 'Package x Error: y.', fix: null,
    });
    expect(assistant.prepared).not.toBeNull();

    await openFolder('/proj');

    expect(assistant.prepared).toBeNull();
    expect(assistant.explaining).toBeNull();
    expect(reviewCalls.cancelled).toContain(9);
  });
});

describe('an open file that can no longer be read as text (R7.8)', () => {
  const sentence =
    'main.tex is not saved as UTF-8 (line 1 holds a byte that is not valid UTF-8, as in a Latin-1 or Windows-1252 file), so Abstract-Tex does not edit it.';

  it('says so, and that the tab was not updated, instead of keeping the old text without a word', async () => {
    disk.set('main.tex', 'changed on disk, now in Latin-1');
    readRefusals.set('main.tex', sentence);

    await fileChanged('main.tex');

    expect(app.notice).toContain('not saved as UTF-8');
    expect(app.notice).toMatch(/not (reloaded|updated)/i);
    expect(app.notice).toMatch(/replace the file on disk/i);
    expect(app.docs.get('main.tex')?.text()).toBe('hello'); // the buffer is untouched
  });

  it('stays quiet about an ordinary failed read, which the next event will answer', async () => {
    disk.set('main.tex', 'being rewritten by an editor');
    readRefusals.set('main.tex', 'Permission denied (os error 13)');

    await fileChanged('main.tex');

    expect(app.notice).toBeNull();
    expect(app.docs.get('main.tex')?.text()).toBe('hello');
  });
});

describe('a file with CRLF line endings, through the controller (R7.11)', () => {
  it('is edited where the cursor was and written back as CRLF', async () => {
    disk.set('crlf.tex', 'one\r\ntwo\r\nthree\r\n');
    await openFile('crlf.tex');
    // The start of "three" as the editor counts it: two line breaks of one position each.
    app.docs.get('crlf.tex')!.ytext.insert('one\ntwo\n'.length, 'X');
    await vi.advanceTimersByTimeAsync(700);
    expect(disk.get('crlf.tex')).toBe('one\r\ntwo\r\nXthree\r\n');
  });

  it('is the same file when the watcher reports it again with its own line endings', async () => {
    disk.set('crlf.tex', 'one\r\ntwo\r\n');
    await openFile('crlf.tex');
    calls.writes = [];
    calls.reads = [];
    calls.lsp = [];
    await fileChanged('crlf.tex');
    expect(app.conflict).toBeNull();
    expect(app.dirtyPaths.has('crlf.tex')).toBe(false);
    expect(app.docs.get('crlf.tex')!.text()).toBe('one\ntwo\n');
    expect(calls.writes).toEqual([]); // nothing was rewritten
    expect(calls.compiles).toBe(0); // and nothing changed, so nothing is rebuilt
    // "Ignore", not "apply": the language server is not told that text arrived from disk.
    expect(calls.lsp.filter((message) => message.method === 'textDocument/didChange')).toEqual([]);
    expect(calls.reads).toEqual(['crlf.tex']); // the one read the report needed
  });

  it('asks when the buffer is dirty and the CRLF file changed, as for any other file', async () => {
    disk.set('crlf.tex', 'one\r\ntwo\r\n');
    await openFile('crlf.tex');
    app.docs.get('crlf.tex')!.ytext.insert(0, 'mine ');
    disk.set('crlf.tex', 'one\r\ntwo\r\nby someone else\r\n');
    await fileChanged('crlf.tex');
    expect(app.conflict?.path).toBe('crlf.tex');
  });
});

describe('jumping from a bibliography finding in a file with CRLF line endings (R7.11)', () => {
  it('lands on the entry\'s own line, though Rust counted the byte offset in the file with its \\r\\n', async () => {
    // Twelve short lines, the entry, twelve more: with the \n-only buffer text the same offset is twelve
    // characters further on, which is several short lines past the entry.
    const onDisk = 'x\r\n'.repeat(12) + '@a{k3,\r\n' + 'y\r\n'.repeat(12);
    disk.set('refs.bib', onDisk);
    const start = onDisk.indexOf('@a{k3'); // a byte offset in the file as it is on disk (all ASCII)

    await jumpToFinding({
      rule: 'missing-field',
      severity: 'warning',
      message: 'k3 has no title.',
      jump: { kind: 'bibEntry', file: 'refs.bib', span: { start, end: start + 6 } },
      fix: null,
    });

    expect(app.activePath).toBe('refs.bib');
    expect(app.jumpRequest?.line).toBe(13);
  });
});

describe('files opened behind', () => {
  it('leave the tab in front, and are the file’s one document', async () => {
    disk.set('set.tex', 'x');
    const [doc, again] = await Promise.all([openBehind('set.tex'), openBehind('set.tex')]);
    expect(doc!.text()).toBe('x');
    expect(again).toBe(doc);
    expect(await openBehind('set.tex')).toBe(doc);
    expect(openDocument('set.tex')).toBe(doc);
    expect(app.openTabs).toEqual(['main.tex', 'set.tex']);
    expect(app.activePath).toBe('main.tex');
    await openFile('set.tex');
    expect(app.activePath).toBe('set.tex');
    expect(await openBehind('gone.tex')).toBeNull();
    expect(app.notice).toContain('gone.tex');
  });

  it('are brought forward by a click while they are still being read', async () => {
    disk.set('set.tex', 'x');
    const behind = openBehind('set.tex');
    const front = openFile('set.tex');
    await Promise.all([behind, front]);
    expect(app.activePath).toBe('set.tex');
  });
});

it('saves the open files, but not one that someone deleted', async () => {
  disk.set('set.tex', 'x');
  await openBehind('set.tex');
  type('!');
  disk.delete('set.tex');
  await fileChanged('set.tex');
  await saveOpenFiles();
  expect(disk.get('main.tex')).toBe('hello!');
  expect(disk.has('set.tex')).toBe(false);
});

it('tells with what can be done about it', () => {
  const action = { label: 'Show it', run: () => {} };
  tell('Something', action);
  expect([app.notice, app.noticeAction]).toEqual(['Something', action]);
  tell('Something else');
  expect(app.noticeAction).toBeNull();
});
