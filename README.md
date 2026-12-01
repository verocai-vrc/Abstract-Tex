# Abstract-Tex

[![verify](https://github.com/verocai-vrc/Abstract-Tex/actions/workflows/verify.yml/badge.svg)](https://github.com/verocai-vrc/Abstract-Tex/actions/workflows/verify.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
![Status: pre-release](https://img.shields.io/badge/status-pre--release-orange.svg)
![Platforms: Windows | macOS | Linux](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)

**A local-first LaTeX editor for people who write papers, not servers.**

Abstract-Tex is an open-source desktop LaTeX editor. It compiles on your own machine with a
bundled engine, so there is no TeX distribution to install, no compile queue and no timeout:
edit the source, pause, and the PDF beside it updates. When a build fails, you get a sentence
about *your* document that points at the right file and line, not a raw TeX log.

Your project stays a plain folder of `.tex` and `.bib` files. Abstract-Tex adds nothing to your
sources that another editor would not understand, and you can stop using it at any time without
converting anything.

> **Pre-release.** Abstract-Tex is under active development. The current release, v0.9.1, is
> source only: there are no installers yet, so build it as described in [Quick start](#quick-start).

---

## Features

### Compile without installing TeX

- A bundled [Tectonic](https://tectonic-typesetting.github.io/) engine builds your document. The
  LaTeX packages a document needs are downloaded on its first build and cached after that.
- The PDF rebuilds after 700 ms without typing and keeps your scroll position. A new edit
  cancels a build in progress instead of waiting behind it.
- Warm rebuilds run a single TeX pass and rerun BibTeX only when a citation changes: about 0.7 s
  for a two-column conference paper and 3.4 s for a sixty-page thesis on the maintainer's
  machines.
- Already have TeX Live or MiKTeX? A project can build with `pdflatex`, `xelatex` or `lualatex`
  instead (see [Project settings](#project-settings)).

### Errors you can act on

- Every error and warning is traced to the file and line that caused it, across multi-file
  projects, and explained in plain language.
- One-click fixes where the correction is unambiguous, applied as ordinary, undoable edits.
- Gutter markers and a *Problems* drawer you can group and filter. The raw log is always one
  click away, but never the default.
- A letter the font does not have, which TeX leaves out of the PDF without stopping, is a
  warning that names it, underlined in the text wherever it is typed.

### Format it as you would in Word

- A toolbar over the text: undo and redo, the style of a paragraph (*Normal text*, *Heading 1* and
  below, named for the kind of document), bold, italics, underline, bulleted and numbered lists,
  a formula, *Cite*, a footnote, a link, *Cross-reference*, *Comment*, *Find* and *Page*. What does not
  fit goes into *More*, which also has superscript, a quotation, symbols, a page break, the table of
  contents and *Clear formatting*.
- Every press writes ordinary LaTeX where you can see it, is one `Ctrl Z`, and keeps the braces paired.
  Where a press cannot work (in a formula, a comment, the settings) the button says why instead.
- *Page* sets the letters, size, spacing, paper and margins of the whole document, in its settings.
  It tries the change on a copy first, and says which line would win when a class sets these its own way.
- The text reads like the PDF: headings larger, bold bold, italics italic, with every character still
  there. Formulas and tables stay in typewriter letters.
- `F10` (or `Alt F10`) goes to the toolbar; the arrow keys move along it. *More* hides it, and the
  command palette or *Text and colours* brings it back.

### Pictures and tables

- *Picture* puts a picture in from a file, and a pasted screenshot or dropped files go in too: copied into
  the document's folder, in a figure after the paragraph, with a caption and a label. A small picture of
  it shows under its line in the text.
- *Table* inserts a table from a grid or by number of rows and columns, with three rules and text that
  wraps; in a table it adds and deletes rows and columns. A range pasted from a spreadsheet becomes a
  table, or rows of the table it is pasted into.

### Editing and navigation

- A CodeMirror 6 editor with LaTeX highlighting and tabs for open files.
- Completion, hover and go-to-definition from the bundled
  [TexLab](https://github.com/latex-lsp/texlab) language server.
- SyncTeX in both directions: jump from the cursor to its place in the PDF, or double-click the
  PDF to land on the source line.
- Multi-file projects: the root document is detected and `\input`/`\include` are followed.
- A document map of sections, figures, tables, labels and TODOs; a command palette; quick file
  open.
- Maths preview on hover, and focus and typewriter modes.
- Files changed by another program (another editor, a `git pull`) are picked up. If you have
  unsaved edits to the same file, you are asked; nothing is merged silently.

### Citations

- `\cite` completion shows author, year and title, not only the key.
- Paste a DOI, arXiv ID or ISBN into the editor to get a `\cite` and a new BibTeX entry,
  checked against the entries you already have so nothing is duplicated.
- Zotero: a running Zotero with [Better BibTeX](https://retorque.re/zotero-better-bibtex/) is
  detected, and a collection's auto-exported `.bib` can be linked to the project.
- Continuous bibliography checks: undefined citations, entries never cited, duplicate DOIs,
  missing required fields, the wrong dash in a page range.

### Start a document, keep its history

- **A start screen** for people who have never seen LaTeX: carry on with the last document, start a
  new one with no folder to choose and nothing to set up, or open one you have. Each recent document
  shows its first page.
- **New from template**: a paper, thesis, report, essay, letter, CV, slides or a blank page,
  compiled on your machine, with the fill-in-the-blanks parts marked so you can jump between them.
- **Open what you have**: a `.tex` file, a folder, a `.zip` from Overleaf, or a Git address. A `.tex`
  lying among other things is copied, with the files it uses, into a folder of its own.
- **Save PDF…** puts the newest PDF where you choose, and says so if it is not the newest.
- **A word count** in the status bar, as Word has it: the whole document as you type, or the
  selection's share of it. Pressed, it shows the words in each chapter, characters with and without
  spaces, and the pages. Maths, citations, comments and the reference list are not counted.
- **A bar under the PDF**: the page you are on (type one to go there), − and +, and a list of sizes
  with *Fit width* and *Whole page*. `Ctrl +`, `Ctrl −`, `Ctrl 0` and `Ctrl`-wheel zoom on the place
  under the pointer, and the PDF's scroll bar is always drawn.
- **Text from 100 to 200%**, light, dark or high contrast. Where three panes do not fit, one is shown
  at a time.
- **Every successful build is remembered.** A hidden snapshot is taken after each one, as real Git
  objects that never touch your branch, so an earlier version of a file can be read and restored
  from inside the app, even in a folder that is not a Git repository.
- **Source Control** is a VS Code-style view on libgit2, with no terminal needed: changes, staging,
  a commit box pre-filled with a summary in a writer's units ("Revised 3.2 Methods, +240 words"),
  a history graph, and one **Sync** button that commits, pulls, merges and pushes.
- Sign in to GitHub from the app, create a repository (private by default), or **clone** one;
  credentials go to your operating system's keychain.
- A conflict in a paragraph is shown as your version and theirs side by side, with a choice. You
  never see `<<<<<<<` in your document.
- Compare any two versions as a marked-up PDF, with insertions underlined and deletions struck
  through. This uses `latexdiff`, which you install yourself (it comes with TeX Live and MiKTeX);
  without it the app says so and the rest keeps working.

### An assistant that cannot make up a citation (optional)

- Off until you switch it on for a project, and it needs your own API key, kept in the keychain:
  Anthropic, or any OpenAI-compatible endpoint, including one running on your own machine.
- Select text and ask it to tighten, clarify, match your voice or translate it. You see each
  change as a diff and accept or reject it hunk by hunk. Nothing is written until you apply it.
- It can explain a build error it has no rule for. Before anything is sent you can see exactly
  what the request carries; a request is only ever made when you ask.
- A guard checks that no `\cite` key in a suggestion is missing from your bibliography, so a
  fabricated reference cannot reach your document.
- Every one of these has a version that works without it.

### Write together, live

- **Share** a document to get an invite, or **Join** one you were sent: two or more people edit
  one file at once, with each other's cursors and names showing.
- Sessions go through a small relay you host yourself (`abstract-tex-relay`, one binary; it
  stores nothing). Everything between people is encrypted with a key that is in the invite and
  never reaches the relay.
- If your connection drops, you keep writing. When it returns, both sides' changes are merged
  with nothing lost.
- When you leave, the app offers to commit the shared file, in one click, with a message like
  "Live session with Bea, 9 Nov". It never commits without your click.
- **Comments** are attached to a quoted passage, not a line number, so they stay with the text as
  it moves, and are kept in the project's own Git history. A comment whose passage has been
  rewritten is listed as orphaned, never silently attached to the wrong sentence.

### Yours, on your machine

- No account and no telemetry. After a document's packages are cached, writing and compiling
  work offline. The network is used only when you ask: looking up a pasted DOI, arXiv ID or ISBN;
  signing in to or syncing with GitHub or another remote; an assistant request; a live session
  with a relay you chose. Once you have signed in to GitHub, the app asks it whose account that is at
  each start. A test in the repository pins which parts of the program can reach the
  network at all.
- If the app ever crashes, it writes a report on your machine and, the next time it starts, shows
  you the whole text and offers to open a prefilled GitHub issue that you read and submit
  yourself. It never uploads anything.
- Build output goes to a hidden `.abstract-tex/` folder inside the project. Settings, if you
  need any, go in one small `abstract-tex.toml`.
- What the app remembers about *you* is kept apart from your documents and stays on the machine: the
  list of recent documents and your choices in the app's configuration folder
  (`recent-documents.toml`, `preferences.toml`), the pictures of first pages in its data folder
  (`recent-pictures`). *Clear this list* on Home empties the list and the pictures, and touches no
  document. New documents go in `Abstract-Tex` in your Documents folder unless you choose another
  place.

---

## How it works

The whole application is one loop that runs a few times a minute for as long as you are writing.
Everything else is a panel attached to it.

```mermaid
flowchart LR
    E["Editor<br/>CodeMirror 6"] -->|edits| Y["Session document<br/>Yjs Y.Text"]
    Y -->|"write · 700ms idle"| F["main.tex<br/>plain file on disk"]
    F -->|fs event| O["Orchestrator<br/>Rust core"]
    O -->|spawn| T["Engine<br/>Tectonic"]
    T -->|"pdf + synctex"| P["main.pdf"]
    T -->|log| L["main.log"]
    P -->|"render, preserve scroll"| V["PDF pane<br/>pdf.js"]
    L -->|parse| R["Log parser + rule catalog<br/>the differentiator"]
    R -->|explain| D["Problems drawer"]
    D -->|"gutter markers, jump-to-line"| E
    F -.->|"external change → diff → CRDT transaction"| Y
```

The `.tex` file on disk is always the authoritative copy. The in-memory document model exists
only while the app is open and is never a storage format, which is what keeps your files plain
and friendly to Git.

Abstract-Tex is built with [Tauri 2](https://v2.tauri.app/) and Rust for the core, and Svelte 5,
CodeMirror 6, Yjs and pdf.js for the interface.

---

## Versions

The current version is **0.9.1**, a source-only pre-release; [`CHANGELOG.md`](CHANGELOG.md) says
what it contains and what it does not. `main` is the development line. Work is organised in
milestones, each ending in something usable, and the version number names the last milestone
whose features are all in. v0.9.0 is the one exception: it was cut with three of v0.9's items
moved to v1.0, as the table and the changelog say.

| Milestone | Theme | Status |
| --- | --- | --- |
| v0.1 | **It compiles**: edit a paper and see the PDF update, with no TeX installed | Implemented, in pre-release testing |
| v0.2 | **It navigates**: language server, SyncTeX, multi-file projects, command palette | Implemented, in pre-release testing |
| v0.3 | **It explains itself**: every error traced to its file and line and explained in plain language | Implemented, in pre-release testing |
| v0.4 | **It cites**: citation completion, paste-to-cite, Zotero, bibliography checks | Implemented, in pre-release testing |
| v0.5 | **It's fast**: single-pass warm builds, system TeX engines, a performance gate in CI | Implemented; the 1.2 s target is not met for a sixty-page thesis on the bundled engine (see [`CHANGELOG.md`](CHANGELOG.md)) |
| v0.6 | **It syncs**: history and sync through any Git remote, conflicts shown as plain paragraphs | Implemented, in pre-release testing; the two-machine demo is not yet performed |
| v0.7 | **It assists**: an optional prose assistant using your own API key, unable to invent citations | Implemented, in pre-release testing |
| v0.8 | **It shares, live**: real-time co-editing through a self-hostable relay | Implemented; the exit demo passes against the real relay |
| v0.9 | **It ships**: crash reports you submit yourself, an accessibility pass, contributor docs | Cut as v0.9.0; v0.9.1 adds the start screen. The screen reader has not been tried. Signed installers, auto-update, the pull-request Action and the stranger test were part of this milestone and moved to v1.0 |
| v1.0 | **Public release**: a toolbar for people who know Word, signed installers with auto-update, the pull-request Action, the stranger test, an internationalisation scaffold | The toolbar is in (Sprint 18), tried on Linux only; the rest is planned |

Bundled components: Tectonic 0.17.0 (TeX engine) and TexLab 5.26.0 (language server).

---

## Quick start

There are no installers yet, so Abstract-Tex runs from source.

**Prerequisites**

- [Rust](https://rustup.rs), stable (the repository pins the channel in `rust-toolchain.toml`)
- [Node.js](https://nodejs.org) 22 or newer, and [pnpm](https://pnpm.io)
- The [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform: on
  Windows, the MSVC Build Tools and WebView2 (Windows 11 already has it); on macOS, the Xcode
  Command Line Tools; on Linux, WebKitGTK 4.1 and its development packages

You do **not** need a TeX distribution.

```sh
git clone https://github.com/verocai-vrc/Abstract-Tex.git
cd Abstract-Tex
pnpm install
pnpm fetch-sidecars   # downloads Tectonic and TexLab for this machine into src-tauri/binaries/
pnpm tauri dev        # compiles the app and opens its window
```

The first `pnpm tauri dev` compiles the Rust core, which takes a few minutes. Then:

1. The start screen opens. Press **Essay** under *Start something new*, type a title and press
   *Create*: the document is made in `Documents/Abstract-Tex`. Or press *Open*, then *Choose a
   folder…*, and pick [`fixtures/paper`](fixtures/paper) in this repository.
2. The PDF appears on the right. The first build of a document downloads the LaTeX packages it
   uses, so it needs a network connection and takes longer than the builds after it.
3. Edit some text, pause, and watch the PDF update. `F5`, or *Update PDF*, makes it straight away.
4. *Save PDF…* puts a copy where you choose. The next start offers the document under *Carry on*.

To open a folder at launch, give its **absolute** path:

```sh
ABSTRACT_TEX_OPEN="$PWD/fixtures/paper" pnpm tauri dev
```

---

## Usage

### Keyboard shortcuts

`Mod` is `Ctrl` on Windows and Linux and `⌘` on macOS.

| Shortcut | Action |
| --- | --- |
| `Mod+S` | Save |
| `Mod+B`, `Mod+I`, `Mod+U` | Bold, italics, underline |
| `Mod+Z`, `Mod+Y` | Undo, redo |
| `F10` or `Alt+F10` | Go to the toolbar |
| `F5` | Update the PDF now |
| `Mod+Shift+H` | Home: the start screen, over the open document |
| `Mod+Shift+N` | New document |
| `Mod+O` | Open a document |
| `Esc` on the start screen | One step back, to the document if one is open |
| `Mod+P` | Go to file |
| `Mod+K` | Command palette: every action, file and section |
| `Ctrl+Alt+J` | Show the cursor's position in the PDF |
| `Alt+F12` | Go to definition |
| Double-click in the PDF | Jump to that line in the source |
| `Ctrl` + mouse wheel over the PDF | Zoom |

### Project settings

Most projects need no configuration. The root document is found automatically: `main.tex` if
there is one, otherwise the `.tex` file with a `\documentclass` that no other file includes.
Double-clicking a `.tex` file in the file tree makes it the root.

When a project does need settings, they live in `abstract-tex.toml` in the project folder:

```toml
[project]
root = "thesis.tex"     # the document to build, relative to this folder
engine = "xelatex"      # "tectonic" (the default, bundled), "pdflatex", "xelatex" or "lualatex"
extra_bib_files = ["zotero/my-collection.bib"]   # written for you when you link a Zotero collection
```

`pdflatex`, `xelatex` and `lualatex` run through `latexmk` from a TeX Live or MiKTeX installation
on your `PATH`, which also brings Biber. If none is found, Abstract-Tex says so and builds with
the bundled engine instead.

### Known limitations

- The bundled engine does not include Biber. Use `biblatex` with `backend=bibtex`, or switch the
  project to a system engine.
- Shell escape, which packages such as `minted` need, is off until you allow it for a project
  folder on your machine. Commands then run in the build folder, so a project-relative path in
  `\write18` finds nothing.
- With the bundled engine, `fontspec` finds fonts by file name (`\setmainfont{FreeSerif.otf}`),
  not by family name (`\setmainfont{DejaVu Serif}`).
- The toolbar has been tried on Linux only: not yet on Windows or macOS, with a real AltGr keyboard,
  or with a screen reader.
- There are no installers yet. Live sessions need a relay you run yourself; a relay's address is
  typed into the Share window each time.
- Comments travel with *Sync* on a Git ref of their own; this has not yet been tried between two
  real machines.
- Signing in to GitHub from a source build needs a GitHub OAuth app's client ID in the
  `ABSTRACT_TEX_GITHUB_CLIENT_ID` environment variable; without one, the app says so.
- Pasting from Excel and Google Sheets has been tried with their clipboards as documented, not yet with
  the programs themselves; dropping pictures from Finder or Explorer has not been tried.
- Screen-reader support has been checked by reading the markup, and on the start screen by reading
  the accessible tree on Linux; not yet with a screen reader.
- The start screen, text size and colours have been tried on Linux; Windows and macOS not yet. A `.zip`
  must be an ordinary one: no password, and stored or deflated.

---

## What Abstract-Tex is not

These are deliberate choices, not missing features:

- **Not WYSIWYG.** Source on one side, PDF on the other.
- **Not a TeX distribution.** It bundles one engine and uses the ones you already have; it does
  not manage packages.
- **Not a cloud service.** Nothing is stored anywhere but your machine and a Git remote you
  choose. The live-session relay passes messages along and keeps none.
- **Not a replacement for Zotero or Git.** It works with both.
- **Not for mobile.**

---

## Libraries

Two parts of Abstract-Tex are standalone Rust crates under the MIT licence, so other TeX tools
can use them:

- [`texlog`](crates/texlog): parses a TeX `.log` into diagnostics with a file, a line, a
  plain-language explanation and, when the correction cannot be wrong, a fix.
- [`texbib`](crates/texbib): parses BibTeX and BibLaTeX files without losing anything as written,
  with bibliography checks and optional DOI, arXiv and ISBN lookup.

Both are ready for crates.io but not yet published there.

---

## Development

`pnpm verify` runs the full test gate: Rust tests and clippy, `svelte-check`, and Vitest. CI runs
it on Linux, Windows and macOS for every push. Build details, the repository layout, the
architecture and the development plan are in [DEVELOPMENT.md](DEVELOPMENT.md).

Bug reports and suggestions are welcome as
[GitHub issues](https://github.com/verocai-vrc/Abstract-Tex/issues); there are templates for both.
To contribute code, read [CONTRIBUTING.md](CONTRIBUTING.md).

---

## License

Abstract-Tex is licensed under the [GNU Affero General Public License v3.0](LICENSE). The
`texlog` and `texbib` crates are licensed under MIT; see the `LICENSE` file in each crate.
