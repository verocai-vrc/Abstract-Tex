# Manual smoke script — `fixtures/paper`

Rung 4 of the verification ladder. Run after any loop that touches the
compile loop, the editor, or the PDF pane. Each section is a flow from `DESIGN.md` §6.

Launch:

```
pnpm tauri dev                       # then Open, Choose a folder…, and pick fixtures/paper
ABSTRACT_TEX_OPEN="$PWD/fixtures/paper" pnpm tauri dev    # opens it on start (bash / CI)
$env:ABSTRACT_TEX_OPEN="$PWD\fixtures\paper"; pnpm tauri dev   # PowerShell
```

On the maintainer's machine Tectonic needs the DNS workaround the first time a package is
fetched: run `python scripts/dev-proxy.py` and set `HTTPS_PROXY=http://127.0.0.1:3128`.

## §0 From launch to a saved PDF (S17)

On a machine where the app has never run, or with `XDG_CONFIG_HOME` and `XDG_DATA_HOME` pointing at empty
folders.

1. Start with no folder. The window says *Welcome to Abstract*: five templates, and no recent documents.
2. Press *Essay*. Type a title and your name. The page says where it will be kept. Press *Create*: no
   folder is asked for, the essay opens, and the first placeholder is selected.
3. While the first PDF is made the right-hand pane says so and, on a cold cache, that parts of LaTeX are
   being fetched. Pulling the network then says that the first PDF needs the internet, once.
4. Type. *Save PDF…* asks where; the name is the title. When it is saved, *Open it* shows it.
5. Quit, start again: *Carry on* has the essay and the focus. Enter opens it. `Ctrl Shift H` shows Home
   over it, Esc goes back with the cursor where it was.
6. *Open* → *Choose a file…*: a `.tex` in a folder of its own opens it; a chapter opens its thesis; one in
   Downloads offers *Copy and open*; a `.zip` is unpacked; a `.docx` gets a sentence and *New document*.
   *Choose a folder…* on Downloads is refused with a sentence.
7. Rename the document's folder while the app is shut: its row says it is not there, and *Find it…*
   mends it.
8. *Text and colours*: 200% in a 1366 × 768 window shows one pane at a time, nothing scrolls sideways,
   and the PDF keeps its place. Both high-contrast looks. It is all there after a restart.
9. Every page with the keyboard alone: Tab reaches everything, the ring is always in sight, Esc goes back.

## §0b The toolbar (S18)

On a copy of the essay template, at 1366 × 768.

1. Select a word, press **B**: `\textbf{…}` around it, bold in the text. Press it again: gone. `Ctrl Z`
   after three presses goes back one press at a time.
2. In a paragraph, choose *Heading 1 (Section)* in the list that says *Normal text*. In a thesis the
   same place says *Heading 1 (Chapter)*.
3. *More* → *Cite*, type a DOI and Enter: `~\cite{…}` after the word, `references.bib` made, and one
   sentence says so.
4. *More* → *Comment* on a selected word: the comment is listed, *kept on this computer*.
5. *More* → *Page*: Times, 12, 1.5. *Use these*: one sentence; the PDF is in Times with no missing
   character; `Ctrl Z` in `main.tex` puts the settings back.
6. `F10`: the ring is on Undo. `End`, `Enter` opens *More*; arrows and `Enter` choose; `Esc` gives the
   focus back.
7. 150% and 200% (*Text and colours*): what does not fit is in *More*, and *More* stays inside the
   window and scrolls. Both high-contrast looks.
8. A selected heading, then the bulleted list: "Put the cursor in a paragraph, or on an empty line."

## §0c Pictures and tables (S19)

The exit demo, on a copy of the essay template, at 1366 × 768, by someone who has only used Word.

1. In the first paragraph, *Picture* → *From a file…*, a photo from the phone's folder: a `figure` after
   the paragraph, the cursor in its caption, a small picture under the `\includegraphics` line, the file
   in `figures/`. Type a caption.
2. *Picture* on its line → *Small picture*: `width=0.5\linewidth`, and the PDF agrees.
3. Copy a 4 × 3 range with a header in LibreOffice Calc (or Excel), paste it after the next paragraph:
   a table with three rules, the number columns on the right, the cursor in its caption. Type one.
4. In its second row, *Table* → *Row below*, *Column right*, then *Delete column*: the table as before
   plus one empty row.
5. *Cross-reference* to the picture and to the table: *Figure 1* and *Table 1* in the PDF.
6. *Save PDF…*. Both high-contrast looks and 200%: the small picture, the grid and its lines readable.
7. Rename the photo in the folder: the small picture says the file is not there; rename it back.

## §0d PDF controls, word count, lost letters (S20)

The exit demo, on a copy of `fixtures/thesis`, at 1366 × 768, by someone who has only used Word. Walked under Xvfb
in S20.9; the demo with a real person is the maintainer's.

1. Open the copy. The status bar says *1,511 words*; under the PDF: *Page 1 of 8*, −, *Fit width* (shown as a
   percentage) and +. The scroll bar beside the pages is drawn without the mouse over it.
2. Click the page box, type 5, Enter: page 5. Open the size list, choose *150%*: the place in the middle of the pane
   stays put. `Ctrl −` and `Ctrl +` with the PDF clicked step down and up; `Ctrl 0` is *Fit width* again.
3. In `sections/introduction.tex`, select the first paragraph: *94 of 1,511 words*. Press the count: words,
   characters with and without spaces, pages 8, and the four chapters with their words. `Esc` closes it.
4. At the end of that paragraph type ` After Kāne.` After the rebuild: *1 warning*, "The letter ā is missing from
   the PDF", and ā underlined in the text. Click the warning in *Problems*: the cursor goes to it. The bar under the
   PDF is still there, at page 5 and 150%.
5. *Page* → *Letters* → *Palatino* → *Use these*. After the rebuild: no warning, no underline, and Kāne in the PDF.
   *1,511 words* has not moved: the line *Page* wrote is in the preamble, which is not counted.
6. 200% text in both high-contrast looks: the bar fits and its targets are large; the count window fits and its list
   scrolls. Keyboard only: from the *PDF* switch, Tab reaches the activity bar, then the page box, −, the size list
   (Enter opens it, arrows choose, Enter takes one, and the focus is back on it) and +, before any link in the PDF.

## §1 First run and the write loop (S1.10, v0.1 exit)

1. The tree shows `main.tex` with a `root` badge; the editor shows it highlighted; the status
   bar shows `Tectonic 0.17.0`.
2. Within a few seconds the PDF appears on the right. Status bar: `PDF ready in N.Ns`.
3. Change a word in the abstract. Stop typing. The status bar shows `Making the PDF…` after about
   0.7 s and the PDF updates without flashing or jumping to the top.
4. Scroll the PDF to page 3, edit again: the PDF stays on page 3 after the rebuild.

## §2 External change and conflict (S2.1)

1. In another editor, change a word in `main.tex` and save. The change appears in Abstract-Tex's
   editor without the cursor jumping, and a rebuild starts.
2. Type in Abstract-Tex and, within 0.7 s, save a different change from the other editor. A red
   bar appears: *changed on disk while you had unsaved edits*. Nothing was merged.
3. *Load from disk* replaces the buffer with the disk version; *Keep mine* writes the buffer
   over the disk version. Either way the bar goes away and a build runs.

## §3 Compile feedback (S2.2)

1. Delete the `\end{document}` line's closing brace. Within a second the drawer opens with
   `1 error stopped the build` and the message, \end is missing its closing brace. TeX reports this
   one only at the end of the file and names neither file nor line, so the card is filed under
   `main.tex` at its last line (`place_unlocated_errors`); its explanation says the culprit is earlier.
   The PDF pane still shows the last good PDF.
2. Click the error: the cursor lands on the last line of `main.tex`.
3. *Raw log* shows the log; *Hide raw output* hides it. The raw log is never shown by default.
4. Restore the brace: the drawer closes on the next successful build.
5. Delete `.abstract-tex/` (or use a document with a package not yet cached) so Tectonic fetches
   packages on the next build (on a machine with a warm cache, start the app with
   `XDG_CACHE_HOME` pointing at an empty folder instead of deleting your real cache). While it
   runs, the status bar's `Making the PDF… N.Ns` grows a `· Downloading <file>` suffix that changes as
   each file arrives — never a spinner frozen on the same text for the whole fetch. A cold first
   build took 117 s and fetched about 40 MB on the Linux machine (10 Nov 2026).

## §4 Keyboard (S2.4)

1. `Ctrl S` writes immediately (dirty dot disappears). `F5` saves and updates the PDF. `Ctrl O`
   shows the Open page of the start screen, and Esc goes back. `Ctrl Z` undoes your edit but never an external change.
2. Each of those works with the editor focused, with the file tree focused (click a row first),
   and with the PDF pane focused. Pressing `F5` once inside the editor starts exactly one
   build — watch the status bar's generation not tick twice.
3. `Ctrl P` opens the file list with the input focused. With nothing typed, open tabs come first.
   Type `res` in a project with `sections/results.tex`: it rises to the top with the matched
   letters bold. `↓` `↑` move the selection, `Enter` opens the file in a tab and closes the list,
   `Esc` or `Ctrl P` again closes it without opening anything. Clicking outside also closes it.

## §5 The Problems drawer (S2.7, S6.2, S6.3)

Open `fixtures/broken` instead.

1. The build fails and the drawer opens with **`_ used outside maths`** under a `main.tex`
   heading, marked ERROR, with two sentences about subscripts and maths mode — not `Missing $
   inserted`. The status bar says `1 error`. TeX's own words appear only after clicking *Raw log*.
2. A red dot sits in the gutter beside line 5; hovering it shows the title. Type a blank line
   above it: the dot moves down with its line.
3. Click the card: the cursor lands on line 5. Open a second tab, click the card again: the root
   file's tab comes to the front first, then the cursor moves.
4. Click the card's own *Raw log*: the drawer switches to the transcript, scrolled to
   `! Missing $ inserted.` with those words highlighted, not to the top of the file. *Back to
   explanations* returns to the card. Fix nothing, press `F5`, and while the raw view is still
   open watch it change to the new build's log (the date line at the top is the easiest tell).
5. Click **Escape as `\_`** (S6.2): line 5 changes to `\_` and the build reruns. The fixture has
   three mistakes, so it does not succeed: the card for `\textbold` (line 7) takes its place.
   `Ctrl Z` puts the `_` back as a single undo step.
6. Back in `fixtures/paper`, add `\cite{nosuch}` and build: the PDF still appears, the drawer
   stays closed (the build succeeded), and the status bar shows `PDF ready in N.Ns · 1 warning`.
   Clicking it opens the drawer with an amber card marked WARNING: **`nosuch` is cited but not in
   the bibliography**.
7. Trigger an error the catalog does not know (e.g. `\hspace{99999pt}`): the card has a dashed
   border and says Abstract-Tex has no explanation yet, quoting TeX — still never the raw log.
8. Grouping and filtering (S6.3) need more than one file: open a fresh copy of `fixtures/thesis`
   (no `.abstract-tex/build` yet), add a line with a bare `_` to the end of
   `sections/background.tex`, and build. The error halts the run before the pass that resolves
   cross-references, so on a first build every `\ref` is also an undefined-reference warning —
   six of them, four in `background` and two in `introduction`; a build directory that already
   holds `.aux` files from a clean build shows fewer or none, which is TeX, not the drawer. The
   drawer shows a `sections/background.tex` heading first (its ERROR card, then that chapter's
   WARNING cards by line), then a `sections/introduction.tex` heading. The header chips read
   `All 7 · 1 error · 6 warnings · This file`. Click `1 error`: only the one card remains, the
   headings keep their order. Click `6 warnings`: the error card goes, and `background` is still
   above `introduction`. With `sections/introduction.tex` as the active tab click *This file*:
   only its heading remains; switch to `preamble.tex` and the body says `Nothing reported in
   preamble.tex. 7 problems are in other files.` with a *Show all* button.
9. Gutter routing (S6.3): with the thesis build above, `sections/introduction.tex`'s tab shows
   amber dots on its own two lines and no red one; `sections/background.tex`'s shows the red dot
   on its last line; `main.tex` shows none.
10. With the drawer closed, `Ctrl K` → `Show raw log` opens it straight onto the transcript;
    `Show or hide the problems` opens and closes the drawer from the keyboard.

## §6 Multi-document tabs (S2.3)

`fixtures/paper` is one file, so use the `+` in the sidebar to create a second one (e.g.
`notes.tex`): type the name into the field that appears and press Enter (Esc cancels). Any project
with two or more files works the same way.

1. With `main.tex` open, open the second file from the tree: a second tab appears next to it,
   and the second file becomes active.
2. Type in the second tab's buffer without waiting for the 700 ms save, then click back to the
   first tab: the second tab still shows a dirty dot, and switching to it and back does not
   reset or reload its text — it never touched disk.
3. With unsaved edits in *both* tabs, press `F5`: the status bar shows `Making the PDF…`, and both
   files land on disk (check the second file's mtime, or open it in another editor) even though
   only one of them was the active tab.
4. Click a tab's `×` to close it while it has an unsaved edit: the edit is written to disk first
   (no silent loss), the tab disappears, and the remaining tab becomes active.
