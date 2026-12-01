# Clipboard fixtures (S19.11)

A 4 × 3 range with a header row, a decimal comma (`1,5`), a percentage and a cell with a line break, as each
spreadsheet puts it on the clipboard: `*.txt` is its `text/plain`, `*.html` its `text/html`.

None of these was copied from the program itself: there was no LibreOffice, Excel or Google Sheets on the machine
they were made on (30 November 2026). They are written from each program's clipboard format as documented and as
seen in their published samples: Calc's `body,div,table,thead` style block and LF line ends; Excel's
`ProgId Excel.Sheet`, CRLF line ends and `mso-data-placement:same-cell`; Google Sheets'
`<google-sheets-html-origin>` and no line end after the last row. To be recorded from the real programs in
Sprint 23, on Windows.
