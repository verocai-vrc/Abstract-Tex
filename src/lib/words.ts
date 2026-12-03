// Every sentence of the start screen (S17.4), in one place and in English, so that a translation has
// one file to translate. Plain strings, and functions where something is filled in. No component of
// the start screen has words of its own (`src/components/start.test.ts` sees to it).
//
// Who reads these: people who have only used Word. The thing they work on is a *document*; the folder
// it is kept in is small print. Nothing here says project, repository or compile.

import type { Reason } from './editor/format/reader';
import type { AlignChoice, NamedFormat, SizeChoice } from './format-controller.svelte';
import type { Heading } from './editor/format/heading';
import type { Colours, UnpackRefusal, Writing } from './ipc';

export const words = {
  appName: 'Abstract',
  /** The name of the list down the left, for a screen reader. */
  startNavigation: 'Start',

  pages: { home: 'Home', new: 'New', open: 'Open', look: 'Text and colours', help: 'Help' },

  // The two buttons at the end of the top bar (S18.2), and what the key and the palette call them.
  updatePdf: 'Update PDF',
  problems: 'Problems',

  // The toolbar (S18.4). A button, its tooltip and its line in the palette have one name.
  // CodeMirror's find and replace (S18.16), as `EditorState.phrases`: its own English, in ours.
  find: {
    Find: 'Find',
    Replace: 'Replace with',
    next: 'Next',
    previous: 'Previous',
    all: 'Select all',
    'match case': 'Match case',
    regexp: 'Pattern',
    'by word': 'Whole words',
    replace: 'Replace',
    'replace all': 'Replace all',
    close: 'Close',
    'current match': 'found now',
    'replaced $ matches': 'Replaced $ times',
    'replaced match on line $': 'Replaced on line $',
    'Go to line': 'Go to line',
    go: 'Go',
    'on line': 'on line',
  } as Record<string, string>,
  // The Comments panel (S14.3c; S18.15 for a document with no Git).
  comments: {
    title: 'Comments',
    add: 'Comment on the selected text',
    newComment: 'New comment',
    placeholder: 'Write a comment…',
    comment: 'Comment',
    save: 'Comment',
    cancel: 'Cancel',
    noDocument: 'Open a document to see its comments.',
    reading: 'Reading comments…',
    none: 'No comments yet. Select some words and press Comment.',
    resolved: (count: number) => `Resolved (${count})`,
    refresh: 'Refresh',
    resolve: 'Resolve',
    reopen: 'Reopen',
    keptHere: 'These comments are kept on this computer. They are not sent to anyone.',
  },
  cite: {
    lookingUp: 'Looking the reference up…',
    made: (file: string) => `The first reference is in ${file}, a new file, and the list of references now ends the document.`,
    madeOnly: (file: string) => `The first reference is in ${file}, a new file. Name it in the document with \\bibliography{references}.`,
  },
  /** The one list of problems and its counters (S21.9). */
  problemList: {
    kinds: { pdf: 'PDF', references: 'References', writing: 'Writing' },
    /** A counter's words for a screen reader: "2 problems with the PDF". */
    counter: (count: number, kind: string) => `${count} ${count === 1 ? 'problem' : 'problems'}: ${kind}`,
    all: 'All',
    smallThings: (count: number) => `Small things (${count})`,
    smallThingsWhy: 'LaTeX noticed these, but they do not change what the PDF says.',
    noReferenceProblems: 'Nothing is wrong with the references.',
    noPdfProblems: 'Nothing is wrong with the PDF.',
    unlink: 'Unlink',
    next: 'Go to the next problem',
    previous: 'Go to the problem before',
    nothingLeft: 'Nothing left to fix or fill in.',
    noneOf: (kind: string) => `No problems of this kind: ${kind}.`,
  },
  /** The document's reference style (S21.7). */
  references: {
    styleTitle: 'Which style does your university or journal ask for?',
    styles: {
      abnt: { name: 'ABNT', example: 'Brazil: (Silva, 2019)' },
      apa: { name: 'APA 7', example: '(Silva, 2019)' },
      ieee: { name: 'IEEE', example: 'numbered: [1]' },
    },
    keepOwn: "Keep the document's own",
    later: 'You can change it later in References.',
    continue: 'Continue',
    cancel: 'Cancel',
    styleSet: (name: string) => `The document now uses the ${name} style. Its settings were changed to print it.`,
    notChanged:
      "The document's settings could not be changed to print that style, so nothing was changed. Save the document, then choose Cite again.",
    /** A style the file cannot print for this document: it uses a citation command the styles lack. */
    styleCannot: (commands: string) =>
      `This document uses ${commands}, which the styles here cannot print yet. Its references stay as they are.`,
    /** Under a citation or a cross-reference that leads nowhere (S21.10). */
    marks: {
      noReference: (key: string) => `No reference called ${key}. Find it by its DOI, or choose one of your references.`,
      noLabel: (label: string) => `Nothing is labelled ${label}.`,
      findByDoi: 'Find by DOI…',
      chooseReference: 'Choose another reference…',
      chooseLabel: 'Choose a label…',
      /** On a mark in the PDF (S21.11). */
      goToText: 'Go to the text',
      moved: 'That citation has changed since. Point at it again.',
    },
    /** *Find by DOI…* (S21.10). */
    findTitle: (key: string) => `Find ${key} by its DOI`,
    findField: 'DOI, ISBN or arXiv number',
    findExample: 'for example 10.1590/S0102-311X2019000100001',
    findWhy: (key: string) => `Abstract looks it up online when you choose Find, and adds it to your references as ${key}.`,
    find: 'Find',
    notAnIdentifier: 'This is not a DOI, an ISBN or an arXiv number.',
    added: (key: string) => `${key} is now in your references.`,
    hadIt: (key: string, existing: string) => `Your references have it already, as ${existing}. The citation now names ${existing} instead of ${key}.`,
    /** *Cite* and *Cross-reference* opened on one that leads nowhere: what the choice will do. */
    replacing: (name: string) => `Your choice takes the place of ${name}.`,
  },
  /** Pictures coming into a document (S19.3). */
  pictures: {
    chooseTitle: 'Choose a picture',
    pictures: 'Pictures',
    everyFile: 'Every file',
    added: (written: string) => `Added ${written}. Write its caption between the braces.`,
    live: 'The other person will see it once they have the file.',
    oneAtATime: 'Pictures are pasted one at a time: this was the first.',
    onlyPictures: 'Only pictures can be dropped into the text.',
    /** Under an `\\includegraphics` line (S19.8). */
    named: (written: string) => `Picture: ${written}`,
    notThere: (written: string) => `${written} is not in the document's folder.`,
    cannotShow: (written: string) => `${written} can't be shown here.`,
    elsewhere: (written: string) => `${written} is in the document's folder. Put it in where you want it from Picture.`,
    failed: {
      kind: "Abstract can't use this kind of picture. Save it as PNG or PDF, then add it again.",
      tooLarge: 'That picture is over 100 MB, too large to keep with a document. Make it smaller, then add it again.',
      read: "That picture could not be read. Check that it is still where it was, then try again.",
      write: "The picture could not be copied into the document's folder. Check that there is room on the disk.",
      noDocument: 'Open a document first.',
      other: 'The picture could not be added.',
    },
  },
  format: {
    toolbar: 'Formatting',
    more: 'More',
    hide: 'Hide the toolbar',
    show: 'Show the toolbar',
    goTo: 'Go to the toolbar',
    /** A button's tooltip: its name, with its key or with why it is grey. */
    tooltip: (name: string, key: string | undefined) => (key ? `${name} (${key})` : name),
    greyTooltip: (name: string, why: string) => `${name}. ${why}`,
    names: {
      undo: 'Undo',
      redo: 'Redo',
      bold: 'Bold',
      italic: 'Italics',
      underline: 'Underline',
      superscript: 'Superscript',
      subscript: 'Subscript',
      smallCaps: 'Small capitals',
      typewriter: 'Typewriter',
      clear: 'Clear formatting',
      headingNumber: 'Heading without a number',
      bullets: 'Bulleted list',
      numbers: 'Numbered list',
      quotation: 'Quotation',
      strike: 'Strikethrough',
      link: 'Link',
      footnote: 'Footnote',
      pageBreak: 'Page break',
      contents: 'Table of contents',
      'formula:line': 'Formula in the line',
      'formula:own': 'Formula on a line of its own',
      'formula:numbered': 'Numbered formula',
      signs: 'Symbols…',
      cite: 'Cite',
      reference: 'Cross-reference',
      comment: 'Comment',
      find: 'Find',
      page: 'Page',
      'picture:file': 'Picture from a file…',
      'picture:small': 'Small picture',
      'picture:medium': 'Medium picture',
      'picture:full': 'Picture as wide as the text',
      'picture:replace': 'Replace the picture…',
      'table:size': 'Table…',
      'table:rowAbove': 'Row above',
      'table:rowBelow': 'Row below',
      'table:columnLeft': 'Column left',
      'table:columnRight': 'Column right',
      'table:deleteRow': 'Delete row',
      'table:deleteColumn': 'Delete column',
    } satisfies Record<NamedFormat, string> as Record<NamedFormat, string>,
    formula: 'Formula',
    picture: 'Picture',
    /** S19.9: the Table menu, its grid and its window. */
    table: 'Table',
    tableOther: 'Other size…',
    sheetTooBig: 'Pasted as text: a table can have at most 200 rows and 20 columns.',
    tableGrid: 'Table size',
    tableSize: (rows: number, columns: number) => `${rows} × ${columns}`,
    tableSizeSaid: (rows: number, columns: number) => `${rows} by ${columns}`,
    tableWindow: {
      title: 'Table',
      rows: 'Rows',
      columns: 'Columns',
      limits: 'Up to 200 rows and 20 columns. Over 40 rows, the table breaks across pages.',
      insert: 'Insert table',
      cancel: 'Cancel',
    },
    citeWindow: {
      title: 'Cite',
      search: 'Find a reference, or type its DOI, arXiv number or ISBN',
      searchExample: 'For example silva 2019, or 10.1000/xyz123',
      none: 'No reference matches. A DOI, an arXiv number or an ISBN is looked up when you press Enter.',
      empty: 'The document has no references yet. Type a DOI, an arXiv number or an ISBN and press Enter.',
      close: 'Close',
      how: 'How',
      parens: 'In parentheses',
      name: 'Name in the sentence',
      page: 'Page',
      pageHint: 'optional',
    },
    referenceWindow: {
      title: 'Cross-reference',
      search: 'Find a heading, figure, table or formula',
      searchExample: 'For example method, or map',
      reading: 'Reading the document…',
      none: 'Nothing matches.',
      empty: 'The document has no numbered headings, figures or tables with a caption, or numbered formulas yet.',
      unread: (files: string) => `Not read, so not listed: ${files}.`,
      moved: 'That place in the document has changed since the list was read. Open Cross-reference again.',
      kinds: { part: 'Part', chapter: 'Chapter', section: 'Section', figure: 'Figure', table: 'Table', formula: 'Formula' },
      close: 'Close',
    },
    pageWindow: {
      title: 'Page',
      whole: 'Whole document',
      reading: 'Reading the document…',
      noRoot: 'This folder has no main file, so it has no page to set.',
      unread: "The document's page could not be read. Try Page again.",
      failed: "Nothing was changed: the document's page could not be read. Try Page again.",
      letters: 'Letters',
      asItHas: 'As the document has it',
      noneTaken: 'Its own (see below)',
      lettersNames: { times: 'Times', palatino: 'Palatino', helvetica: 'Helvetica' },
      size: 'Size',
      spacing: 'Spacing',
      spacingNames: { single: '1', oneAndAHalf: '1.5', double: '2' },
      paper: 'Paper',
      paperNames: { a4: 'A4', letter: 'Letter' },
      margins: 'Margins',
      sides: { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' },
      cm: 'cm',
      asTheClass: 'The usual margins for this kind of document',
      setIn: (file: string, line: number) => `Set in ${file}, line ${line}`,
      stranger: (file: string, line: number) =>
        `This kind of document lays out its own page, so Page leaves it alone. That is set in ${file}, line ${line}.`,
      setInRefused: (file: string, line: number) =>
        `Nothing was changed: ${file}, line ${line}, sets this its own way and would win. Change it there, or remove that line first.`,
      unreadable: (file: string) => `Nothing was changed: ${file} could not be read.`,
      noPlace: 'Nothing was changed: the settings have no safe place for a new line.',
      changed: (file: string) => `Nothing was changed: ${file} changed while the page was being set. Open Page and try again.`,
      done: (files: string) => `The page is set, in ${files}. Ctrl Z (⌘ Z on a Mac) in each file puts it back as it was.`,
      cancel: 'Cancel',
      use: 'Use these',
      close: 'Close',
    },
    signsWindow: {
      title: 'Symbols',
      search: 'Find a symbol by name',
      searchExample: 'For example alpha, arrow or less than',
      none: 'No symbol has that name.',
      close: 'Close',
      needs: 'Adds a line to the settings the first time.',
      groups: {
        greek: 'Greek letters',
        operators: 'Operators',
        relations: 'Relations',
        arrows: 'Arrows',
        sets: 'Sets and logic',
        text: 'Among words',
      },
    },
    size: 'Size',
    sizes: { small: 'Small', normal: 'Normal', large: 'Large', Large: 'Larger', LARGE: 'Largest' } satisfies Record<SizeChoice, string>,
    align: 'Align',
    aligns: { left: 'Left', centre: 'Centre', right: 'Right', rest: 'As the rest' } satisfies Record<AlignChoice, string>,
    linkWindow: {
      title: 'Link',
      address: 'Address',
      addressExample: 'For example www.example.org',
      shown: 'Text to show',
      shownEmpty: 'Leave it empty to show the address.',
      insert: 'Insert link',
      cancel: 'Cancel',
    },
    style: 'Style',
    styleIs: (name: string) => `Style: ${name}`,
    normalText: 'Normal text',
    headings: {
      part: 'Part',
      chapter: 'Chapter',
      section: 'Section',
      subsection: 'Subsection',
      subsubsection: 'Subsubsection',
      paragraph: 'Paragraph heading',
      subparagraph: 'Small paragraph heading',
      slide: 'New slide',
    } satisfies Record<Heading, string> as Record<Heading, string>,
    numberedHeading: (level: number, name: string) => `Heading ${level} (${name})`,
    /** A press needed a line among the document's settings. */
    added: (line: string) => `This needed one more line among the document’s settings, and it has been added: ${line}`,
    showLine: 'Show it',
    noPlace: (line: string) =>
      `This needs the line ${line} among the document’s settings, and no place was found for it. Nothing was changed.`,
    notAdded: (line: string) =>
      `This needs one more line among the document’s settings, and it could not be added. Write it above \\begin{document}: ${line}`,
    /** Why a press did nothing, or why its button is grey. */
    reasons: {
      noDocument: 'Open a document first.',
      onlyTex: 'This works in the text of a document, which is in a .tex file.',
      conflict: 'First choose which version of this file to keep.',
      selectWords: 'Select whole words inside one paragraph.',
      noWords: 'There are no words in the selection.',
      formula: 'This cannot be done inside a formula.',
      comment: 'This is a comment, which is not printed. Put the cursor in the text.',
      verbatim: 'This is printed letter by letter, without formatting. Put the cursor in the text.',
      name: 'This is part of a command. Put the cursor in the words it is for.',
      settings: 'Put the cursor below \\begin{document}.',
      after: 'Put the cursor above \\end{document}. What stands below it is not printed.',
      nothingToClear: 'There is no formatting here to take off.',
      noteInHeading: 'A heading cannot hold a footnote.',
      notHere: 'This cannot go inside a list, a table, a quotation or the like. Put the cursor outside it.',
      inFloat: 'A picture or a table cannot go inside another. Put the cursor outside this one.',
      inBox: 'A picture or a table cannot go inside a box or a table. Put the cursor after it.',
      noPicture: 'Put the cursor on a picture first: on its line, or in its caption.',
      noTable: 'Put the cursor in a row of a table first.',
      mergedCells: 'This column has merged cells. Change it by hand.',
      tableByHand: 'The columns of this table are written in a way Abstract-Tex cannot change. Change them by hand.',
      lastOne: 'A table keeps at least one row and one column.',
      columnsDiffer: 'The rows copied have a different number of cells from this table’s columns. Paste them outside the table, or add or delete a column first.',
      paragraph: 'Put the cursor in a paragraph, or on an empty line.',
      insideSlide: 'A heading goes between two slides. Put the cursor outside the slide.',
      noHeading: 'Put the cursor in a heading first.',
      noHeadings: 'A letter has no headings.',
      noSuchHeading: 'This kind of document has no such heading.',
      noContents: 'This kind of document has no table of contents.',
      hasContents: 'The document has a table of contents already.',
      inSlides: 'Slides have no pages to break. Make a new slide instead.',
      noFootnotes: 'A CV has no footnotes.',
      noReferences: 'A letter has no list of references.',
      byHand: 'The references here are written by hand at the end of the document. Cite one by typing \\cite{ and its name.',
      biblatex: 'The document is set up for biblatex but names no file of references. Add \\addbibresource{references.bib} to its settings first.',
      noEnd: 'The document has no \\end{document}, so there is nowhere to put its list of references.',
      citedHere: 'That reference is cited here already.',
    } satisfies Record<Reason, string> as Record<Reason, string>,
  },

  helpTitle: 'Help',
  help: [
    {
      question: 'Where are my documents?',
      answer:
        'On this computer, as ordinary files. Each document is a folder of its own, and the ones you start here go in a folder called Abstract-Tex, inside your Documents folder, unless you chose another place with “Change…” on the New page. “Show in folder”, beside a document on Home, opens the folder it is in.',
    },
    {
      question: 'How do I get a PDF, or print?',
      answer:
        'The PDF is made again each time you stop typing, and shown beside your text. “Save PDF…”, at the top of the window, puts a copy where you choose. Press “Open it” in the message that follows and your usual PDF program shows it; print it from there.',
    },
    {
      question: 'Is my work saved?',
      answer:
        'Yes. About a second after you stop typing, your words are in the file on this computer. There is nothing to press, though Ctrl S (⌘ S on a Mac) saves at once. A dot beside a file’s name is there until its last words are saved. If a file cannot be written, a message says so and Abstract keeps trying. There is no copy anywhere else unless you make one, so keep a copy of your documents as you would of any files.',
    },
    {
      question: 'How do I get back an earlier version?',
      answer:
        'A version is kept each time the document becomes a PDF. With the document open, press Ctrl K (⌘ K on a Mac), type “earlier version” and press Enter; or press Source Control, the second button down the left edge, and look under Snapshots. Press a version to read it. “Restore this file” puts that file back as it was, and the version it replaces is kept too.',
    },
    {
      question: 'How do I make text bold, or a heading?',
      answer:
        'Select the words and press B on the toolbar above your text, or Ctrl B (⌘ B on a Mac); I and U beside it make italics and underline. For a heading, put the cursor in the line and choose Heading 1, 2 or 3 in the list that says “Normal text”, near the left of the toolbar. More, at its right end, has the rest: strikethrough, symbols, a page break, the table of contents. If the toolbar is hidden, press Ctrl K (⌘ K on a Mac), type “show the toolbar” and press Enter.',
    },
    {
      question: 'How do I put in a picture?',
      answer:
        'Put the cursor in the paragraph it should follow, press “Picture” on the toolbar and choose “From a file…”. You can also paste a picture you copied, or drag picture files onto your text. A copy goes in the document’s folder, the picture appears under its paragraph with a caption to fill in, and a small picture shows it in your text. To make it smaller or larger, or to change it for another, put the cursor on its line and press “Picture” again.',
    },
    {
      question: 'How do I make a table?',
      answer:
        'Put the cursor in the paragraph it should follow, press “Table” on the toolbar and choose a size on the grid, or “Other size…”. Type the caption, then fill in the cells between the & signs; each row ends with \\\\. To add or delete a row or a column, put the cursor in the table and press “Table” again. A range copied in Excel, LibreOffice Calc or Google Sheets becomes a table when you paste it.',
    },
    {
      question: 'How do I change the letters, the size or the margins?',
      answer:
        'Press Page, at the right end of the toolbar. It shows the letters, the size, the spacing, the paper and the margins of the whole document as they are now. Change what you want and press “Use these”; the PDF is made again with them. Some kinds of document, such as slides or a CV, set some of these their own way, and Page says where.',
    },
    {
      question: 'How do I zoom the PDF or go to a page?',
      answer:
        'Use the bar under the PDF. Type a number in the “Page” box and press Enter to go there. The − and + buttons make the pages smaller or larger, and the list beside them has sizes such as 100% and “Fit width”, which fills the width of the pane. With the PDF clicked, Ctrl + and Ctrl − (⌘ on a Mac) do the same, Ctrl 0 goes back to “Fit width”, and Page Up, Page Down, Home and End move through the pages. Holding Ctrl while you turn the mouse wheel zooms on the place under the pointer.',
    },
    {
      question: 'How many words does my document have?',
      answer:
        'The count is at the bottom of the window, and it follows your typing. Select some text and it says how many of the words are in the selection. Press the count, or press Ctrl K (⌘ K on a Mac) and type “Word count”, for the words in each chapter, the characters with and without spaces, and the pages. Maths, citations, comments and the reference list are not counted.',
    },
    {
      question: 'Can I open a Word file?',
      answer:
        'No. Start a new document here, copy the text in Word, LibreOffice or Google Docs, and paste it in. Words and paragraphs come along; bold and italics, headings, footnotes, formulas, tables and pictures do not, and are made again here.',
    },
    {
      question: 'Why does the first PDF take minutes?',
      answer:
        'Abstract makes the PDF with LaTeX, which has thousands of parts, and fetches only the ones your document uses. The first time that is about 40 MB, and it needs the internet. They are kept, so from then on a PDF takes seconds and needs no internet, until a document uses a part that has not been fetched yet.',
    },
    {
      question: 'What leaves my computer?',
      answer:
        'Nothing you write, until you ask for it. Abstract fetches parts of LaTeX, so the server they come from can see which ones. The rest is sent only when you do something that sends it: signing in to GitHub, getting a document from a Git address or sending it there, sharing a document live, using the assistant (off until you set it up and switch it on), pasting the DOI, arXiv number or ISBN of a reference, which is looked up, opening a link, or reporting a problem. If you have signed in to GitHub, Abstract also asks GitHub whose account it is each time it starts, until you sign out. Abstract has no accounts of its own and counts nothing.',
    },
    {
      question: 'Where can I ask something else?',
      answer:
        'At github.com/verocai-vrc/Abstract-Tex/issues. Anyone can read what is asked there, so leave out what is in your document. Asking needs a GitHub account, which is free.',
    },
  ],

  /** Where the PDF will be, while the first one is made (S17.14). */
  firstPdf:
    'Getting your document ready. The first time, Abstract fetches the parts of LaTeX it needs: a few minutes and about 40 MB, once. You can start writing now.',
  /** Where the PDF will be, and in the status bar, while it is made. */
  makingPdf: 'Making the PDF…',
  firstPdfSoFar: (parts: number, seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    const time = minutes === 0 ? `${seconds} s` : `${minutes} min ${seconds % 60} s`;
    return `${parts === 1 ? '1 part' : `${parts} parts`} so far, ${time}`;
  },
  needsInternetOnce:
    'Your document is safe, but its first PDF needs the internet, once, to fetch the parts of LaTeX it uses. Abstract cannot reach it now.',
  tryAgain: 'Try again',

  /** Where there is room for one pane (S17.13). */
  panesLabel: 'What to show',
  panes: { files: 'Files', write: 'Write', pdf: 'PDF' },

  /** The word count in the status bar, and its window (S20.6). */
  wordCount: {
    status: ({ total, selected, one, wholeDocument }: { total: string; selected: string | null; one: boolean; wholeDocument: boolean }) =>
      (selected === null ? `${total} ${one ? 'word' : 'words'}` : `${selected} of ${total} words`) + (wholeDocument ? '' : ' in this file'),
    said: (label: string) => `Word count: ${label}`,
    title: 'Word count',
    words: 'Words',
    withSpaces: 'Characters (with spaces)',
    noSpaces: 'Characters (no spaces)',
    pages: 'Pages',
    noPages: '—',
    document: 'Document',
    thisFile: 'This file',
    selection: 'Selection',
    beforeFirstHeading: 'Before the first heading',
    notCounted: 'Maths, citations, comments and the reference list are not counted.',
    notRead: (files: string[]) =>
      files.length === 1 ? `${files[0]} could not be read, so its words are not counted.` : `${files.join(', ')} could not be read, so their words are not counted.`,
    notFollowed: (lines: string[]) =>
      lines.length === 1
        ? `The file brought in by ${lines[0]} is not counted: the count cannot follow it.`
        : `The files brought in by ${lines.join(', ')} are not counted: the count cannot follow them.`,
    close: 'Close',
    palette: 'Word count',
  },

  /** A letter left out of the PDF (S20.8), when its warning is clicked. */
  lostLetters: {
    notTyped: 'This letter is made by a command, not typed, so there is nothing to underline. Choose a font that has it in Page › Letters.',
    inReferences: 'This letter is in your list of references, not in the text, so there is nothing to underline. Choose a font that has it in Page › Letters.',
  },

  /** The bar under the PDF's pages (S20.3). */
  pdfBar: {
    page: 'Page',
    /** `pages` is already grouped for reading (`1,234`); before the first PDF is drawn there are none to say. */
    of: (pages: string) => `of ${pages}`,
    pageLabel: 'Page number',
    group: 'Pages and zoom',
    zoom: 'Zoom',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    zoomInTitle: 'Zoom in (Ctrl +)',
    zoomOutTitle: 'Zoom out (Ctrl −)',
    fitWidth: 'Fit width',
    wholePage: 'Whole page',
    percent: (percent: number) => `${percent}%`,
  },

  /** Over an open document: the way back to it. */
  backTo: (title: string) => `Back to ${title}`,
  /** Of the open document, whose own question is out of sight. */
  changedElsewhere: (file: string) =>
    `Something else changed ${file} while it had words of yours that are not saved. Go back to the document and choose which of the two to keep.`,
  /** Where the reason goes in "Could not save main.tex: …". */
  diskNotAnswering: 'the disk it is on is not answering',
  /** *Stop* was pressed while the open document was being saved. */
  stillBeingSaved: (files: string) =>
    `Nothing was opened. ${files} could not be saved yet: the disk is not answering. Your words are still in the document and will be saved when it does.`,
  openNow: 'Open now',

  savePdf: 'Save PDF…',
  savePdfTitle: 'Save the PDF',
  savingPdf: 'Getting the newest PDF ready to save…',
  savedPdf: (name: string, place: string) => `Saved ${name} in ${place}.`,
  savedOlderPdf: (name: string, place: string) =>
    `Saved ${name} in ${place}. It is an earlier version: your newest text could not be made into a PDF.`,
  noPdfForProblems: 'There is no PDF yet. Correct what the list of problems says first.',
  noPdf: 'There is no PDF yet, so nothing was saved.',
  pdfNotKept:
    'The PDF could not be saved: no copy of it could be kept in the document\'s folder. The disk may be full, or another program may be using that copy. Nothing was saved.',
  openIt: 'Open it',
  dismiss: 'Close this message',

  welcome: 'Welcome to Abstract',
  welcomeLine: 'Choose what you want to write. You get a finished-looking page to write over, and a PDF of it.',
  openOneYouHave: 'Open a document you already have',
  openButton: 'Open a document…',

  carryOn: 'Carry on',
  open: 'Open',
  startSomethingNew: 'Start something new',
  seeAll: (count: number) => `See all ${count}`,
  templatesCannotBeShown: 'The list of documents to start from could not be read.',

  recentDocuments: 'Recent documents',
  searchRecents: 'Search recent documents',
  search: 'Search',
  noRecentMatches: (query: string) => `No recent document matches “${query}”. Try fewer words.`,
  homeFolder: 'Home folder',
  notFound: 'Not found where it was. It may be on a drive that isn’t connected.',
  findIt: 'Find it…',
  showInFolder: 'Show in folder',
  takeOffList: 'Take off this list',
  nothingIsDeleted: 'Nothing is deleted.',
  clearList: 'Clear this list',
  clearListQuestion: (count: number) =>
    count === 1 ? 'Take the one document off this list? Nothing is deleted.' : `Take all ${count} documents off this list? Nothing is deleted.`,
  clearListYes: 'Yes, clear it',
  clearListNo: 'No, keep it',
  /** A row or card, said whole: title, where it is kept, when it was last used. */
  row: (title: string, place: string, when: string) => `${title}, ${place}, ${when}`,
  /** An action on one row: what it does, then to which document. */
  onDocument: (action: string, title: string) => `${action}: ${title}`,

  newTitle: 'New document',
  newTitleOf: (template: string) => `New document: ${template}`,
  searchTemplates: 'Search',
  searchTemplatesLabel: 'Search the kinds of document',
  kindOfDocument: 'Kind of document',
  noTemplateMatches: (query: string) => `Nothing matches “${query}”. Try fewer words.`,
  previewOf: (template: string) => `First page of: ${template}`,
  keptIn: 'Kept in',
  change: 'Change…',
  changePlaceTitle: 'Choose where to keep new documents',
  placeIsADocument: 'That folder is itself a document. Choose the folder it is in, or another one.',
  back: 'Back',
  create: 'Create',
  creating: 'Creating…',
  titleNeeded: (field: string) => `Fill in “${field}”. The document’s folder is named after it.`,

  openTitle: 'Open a document',
  chooseFile: 'Choose a file…',
  chooseFileHint: 'a .tex file, or a .zip (from Overleaf)',
  chooseFileTitle: 'Choose a document',
  documentFiles: 'Documents (.tex, .zip)',
  everyFile: 'Every file',
  chooseFolder: 'Choose a folder…',
  chooseFolderTitle: 'Choose a document’s folder',
  findItTitle: 'Choose the folder it is in now',
  chooseFolderHint: 'if your document is a folder of files',
  getFromGit: 'Get one from GitHub or another Git address…',

  cloneCancelled: (folder: string) =>
    `What you cancelled had been fetched by then. It is in ${folder}: open it from there, or delete that folder.`,
  cloneNotOpened: (folder: string) =>
    `The document was fetched, but another one was being opened. It is in ${folder}: open it from there.`,
  cloneFailed: (why: string) => `The document could not be fetched: ${why}`,

  comingFromWord:
    'Coming from Word? Abstract can’t open Word files. Start a new document and paste your text into it.',
  newDocument: 'New document',
  /** The first time in a session that text from a word processor was changed on its way in. */
  pastedFromWord:
    'Signs such as % were written the way LaTeX needs, and paragraphs were kept apart. Ctrl Z (⌘ Z on a Mac) puts the text back as you copied it.',

  looking: (name: string) => `Looking at ${name}…`,
  crowdedFolder: (folder: string) =>
    `${folder} holds many different things, so it can’t be opened as one document. Choose the folder of one document, or a .tex file.`,
  chooseAgain: 'Choose again…',
  noTex: (folder: string) =>
    `There is no .tex file in ${folder}, so there is nothing to make a PDF of yet.`,
  openAnyway: 'Open it anyway',
  /** What cannot be opened, and what to do about it. */
  refused: {
    word: 'That is a word processor’s file, and Abstract can’t open those. Start a new document, then copy your text there and paste it in.',
    pdf: 'That is a PDF, which can’t be edited. If you have the .tex file it was made from, choose that one.',
    otherArchive: 'That is an archive Abstract can’t unpack. Unpack it first (often: double-click it), then choose the folder.',
    otherFile: 'That is not a document Abstract can open. Choose a .tex file, or the folder it is in.',
    gone: 'It is not there any more. It may have been moved, renamed or deleted, or its drive is not connected.',
  },
  yourFolder: (name: string) => `your ${name} folder`,
  /** A `.tex` among other things. `folder` is where it is, `place` where a folder would be made. */
  strayQuestion: (file: string, folder: string, place: string, others: number) =>
    `${file} is in ${folder} with other things. Abstract keeps each document in a folder of its own. ` +
    `Make one in ${place} and copy ${file} there${
      others === 0 ? '' : others === 1 ? ', with the one file it uses' : `, with the ${others} files it uses`
    }? What is in ${folder} stays as it is.`,
  copyAndOpen: 'Copy and open',
  cancel: 'Cancel',
  /** Why a zip was not unpacked. Each is given the name it is about, though most are about none. */
  zipRefused: {
    notAZip: () => 'That zip is damaged, or is not really a zip. Download it again, or ask for it again.',
    locked: () => 'That zip needs a password, which Abstract can’t ask for. Unpack it first (often: double-click it), then choose the folder.',
    unsupported: () => 'That zip was made in a way Abstract can’t read. Unpack it first (often: double-click it), then choose the folder.',
    tooMany: () => 'That zip holds more than 20,000 files, too many for one document. If it is one, unpack it first, then choose the folder.',
    tooBig: () => 'That zip holds more than 2 GB, too much for one document. If it is one, unpack it first, then choose the folder.',
    unsafeName: (name: string) =>
      `That zip was not unpacked, because one thing in it can’t safely be written on this computer: “${name}”. Ask whoever made it for another.`,
    /** Without a name when they are the very same: then nothing says which. */
    sameName: (name: string) =>
      name
        ? `That zip was not unpacked, because two things in it have the same name but for capital letters: “${name}”. Ask whoever made it to rename one.`
        : 'That zip was not unpacked, because two things in it have the same name. Ask whoever made it to rename one.',
    noTex: () => 'There is no .tex file in that zip, so there is no document in it to open.',
    io: (name: string) =>
      `That zip could not be unpacked (${name}). The disk may be full, or the place for new documents may not be there.`,
  } satisfies Record<UnpackRefusal, (name: string) => string>,
  unpackingStopped: 'Unpacking was stopped.',
  /** A chosen file that is no part of the document the PDF is made from. */
  pdfShowsAnother: (main: string, chosen: string) =>
    `The PDF shows ${main}. ${chosen} is in the same folder, but is not part of that document.`,

  toolbarTitle: 'Toolbar',
  toolbarShown: 'Show the toolbar above the text',
  picturesTitle: 'Pictures in the text',
  picturesShown: 'Show a small picture under each line that puts one in',
  lookTitle: 'Text and colours',
  textSize: 'Text size',
  textSizeHint: 'Everything in the window gets larger. The PDF you save stays as it is.',
  percent: (size: number) => `${size}%`,
  coloursTitle: 'Colours',
  colours: {
    match: 'Match my computer',
    light: 'Light',
    dark: 'Dark',
    'contrast-light': 'High contrast, light',
    'contrast-dark': 'High contrast, dark',
  } satisfies Record<Colours, string>,

  writingTitle: 'Letters in the text',
  writingHint: 'Formulas and tables are always in typewriter letters. The PDF stays as it is.',
  writing: {
    reading: 'Reading letters',
    typewriter: 'Typewriter letters',
  } satisfies Record<Writing, string>,

  opening: (name: string) => `Opening ${name}…`,
  stop: 'Stop',
} as const;
