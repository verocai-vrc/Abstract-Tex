//! The rule catalog (DESIGN.md §5.2): TeX's message in, a sentence a person can act on out.
//!
//! Owns: recognising a small set of known failures and explaining them in complete sentences.
//! It must never read a file, spawn anything, or know about the editor — text in, data out —
//! so this crate can be published on its own under MIT (S6.5).
//!
//! **Six rule ids of about forty (S2.6's five errors, one split into two ids), landed early in
//! sprint 2 so the v0.1 demo could show an explanation instead of a raw log (SPRINTS.md §2)
//! rather than waiting for the sprint the rule catalog otherwise belongs to.** `Rule` is the
//! matcher-plus-explanation-plus-optional-fix shape every entry in `CATALOG` implements
//! (S5.5); `FnRule` is the one implementation this crate needs today, wrapping the plain
//! functions each of these six rules already had. A future rule with no logic at all — a fixed
//! prefix and a fixed sentence, no dynamic content — would implement `Rule` directly instead,
//! as pure data with no `fn`. *Applying* a fix is still not here — this crate only ever
//! describes one, per its own "never read a file" rule above — S6.2 is the frontend's
//! `OpenDocument.applyFix` (`src/lib/document.ts`), which does the actual find/replace through
//! the CRDT once it has real source text to search.
//!
//! **S5.6: [`diagnostics`] is rebuilt on [`crate::tokenizer`] and [`crate::resolver`], not
//! [`crate::quick_errors`].** `located_errors`/`located_warnings` below walk
//! [`crate::tokenizer::tokenize`]'s unwrapped, classified lines the same way `quick_errors` and
//! the old `undefined_reference_warnings` used to walk raw ones, but each also asks
//! [`crate::resolver::open_files`] which file was open at that line — which is what lets
//! [`Diagnostic::file`] be a real answer instead of always `None`. `crate::quick_errors` itself
//! is untouched, still the plain raw scan `lib.rs`'s own module doc describes.
//!
//! A rule never guesses. If no rule matches, the diagnostic still appears with TeX's own words
//! rather than being dropped, because an unexplained error the author can see beats a silent
//! one — but it is marked `rule: None` so the drawer can tell the two apart.

use crate::resolver::{file_at, open_files, stack_at};
use crate::tokenizer::{tokenize, LineKind, LogLine};
use crate::QuickError;

/// How much the author should care. Sprint 2 needs only these two.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    /// The build stopped, or produced a PDF that is wrong in a way TeX noticed.
    Error,
    /// The build finished, but something in it is not what the author meant.
    Warning,
}

/// One explained problem, ready for the drawer. This is what the frontend renders; it never
/// sees a log line (DESIGN.md §2, "never show a raw log by default").
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    /// A short noun phrase naming the mistake: "Underscore used outside maths".
    pub title: String,
    /// Complete sentences saying what happened and what to do. Never TeX's own wording.
    pub explanation: String,
    /// TeX's `l.NN` claim, which is frequently approximate and sometimes absent.
    pub line: Option<u32>,
    /// The file open when this diagnostic was printed, resolved by [`crate::resolver::open_files`]
    /// against the log's own `(`/`)` trail — `None` only for a log with no file open at all at
    /// that point (the very first few lines, or a diagnostic after everything has closed, as
    /// `emergency-stop`'s fixture captures). An extensionless `\input` still resolves to its
    /// *parent* file rather than itself; `resolver.rs`'s own module doc names this as a real,
    /// irreducible limit of text-only resolution, not a bug in this field.
    pub file: Option<String>,
    /// Every file that was open when this diagnostic was printed, outermost first — the resolver's
    /// whole stack, of which `file` is the last entry. Empty exactly when `file` is `None`.
    ///
    /// `file` alone is not enough when a package raises the error: `babel.sty` is the innermost
    /// file open, but it is not one the author can open, and `main.tex`, which is, sits just
    /// beneath it. This crate cannot tell the two apart (it never reads the file tree, and an
    /// extension is a guess), so it hands over the stack and lets a caller that holds the project's
    /// file list pick the innermost entry the project has. The line number in `line` belongs to the
    /// innermost file, not to whichever entry the caller picks.
    pub open_files: Vec<String>,
    /// Whether the build stopped here or merely noticed something.
    pub severity: Severity,
    /// The rule that recognised this, or `None` when nothing in the catalog matched and
    /// `explanation` is a fallback built from TeX's own message.
    pub rule: Option<&'static str>,
    /// TeX's original message, kept for the "raw log" affordance and for support reports.
    pub raw_message: String,
    /// A safe, unambiguous edit the drawer can offer as a button, or `None` — most rules have no
    /// automatic fix (DESIGN.md §5.2's own rule: only offer one when the correction cannot be
    /// wrong). *Applying* it is S6.2's job; this crate only describes one.
    pub fix: Option<Fix>,
    /// The letter a `lost-letter` warning is about, so the editor can find where it is written and
    /// underline it (S20.7): TeX gives no line for it. `None` for every other diagnostic, and then left
    /// out of the JSON altogether, so no other rule's fixture changes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub letter: Option<String>,
}

/// One unambiguous edit, named the way DESIGN.md §5.2's own worked example does: "Escape as
/// `\_`". `find`/`replace` are literal substrings, not byte offsets — this crate never reads the
/// `.tex` source (`lib.rs`'s own rule), so it has no position to give, only the text either side
/// of the change. The caller, which does have the source line (the file, plus this diagnostic's
/// `line`), finds `find` on that line and replaces it with `replace`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fix {
    /// Shown on the button, e.g. "Escape as \_".
    pub description: String,
    /// The literal text to look for on the diagnostic's own line. Chosen by each rule so that it
    /// cannot match anything but the mistake — if it could, the rule offers no fix at all.
    pub find: String,
    /// What to put in its place.
    pub replace: String,
}

/// What every entry in `CATALOG` must be able to do: recognise a message, explain it, and
/// optionally offer a [`Fix`]. `fix` defaults to `None` because that is the common case —
/// DESIGN.md §5.2 is explicit that most rules have nothing safe to offer.
///
/// `CATALOG` holds these as *trait objects* (`&dyn Rule`, a fat pointer of data plus a vtable
/// of these three methods) rather than one concrete type, because not every rule S6.1 adds will
/// need the same shape: some will be pure data (a fixed prefix, a fixed sentence, no logic at
/// all), others will need real code the way `explain_missing_dollar` does (picking between
/// "subscript" and "superscript"). A trait lets both kinds sit in the same slice; today
/// `FnRule` is the only implementation this crate needs, since none of its six rules are simple
/// enough yet to be pure data.
trait Rule {
    /// Stable identifier, used by tests and shown to nobody.
    fn id(&self) -> &'static str;
    fn severity(&self) -> Severity;
    /// Does this rule recognise the message? Cheap; called for every rule until one says yes.
    fn matches(&self, error: &QuickError) -> bool;
    /// Build the title and the sentences. Only called for the rule that matched.
    fn explain(&self, error: &QuickError) -> (String, String);
    fn fix(&self, error: &QuickError) -> Option<Fix> {
        let _ = error;
        None
    }
}

/// A `Rule` built from plain functions — what every rule in this catalog is today.
/// `fn(&QuickError) -> bool` is a *function pointer*, not a closure: every one of these is
/// written with no captured state, so a `FnRule` value needs no allocation and can be built
/// straight inside the `const` `CATALOG` slice below.
struct FnRule {
    id: &'static str,
    severity: Severity,
    matches: fn(&QuickError) -> bool,
    explain: fn(&QuickError) -> (String, String),
    /// `None` for every rule below except `missing-dollar`, the one case in this catalog where
    /// the fix is unambiguous enough to offer automatically.
    fix: Option<fn(&QuickError) -> Option<Fix>>,
}

impl Rule for FnRule {
    fn id(&self) -> &'static str {
        self.id
    }

    fn severity(&self) -> Severity {
        self.severity
    }

    fn matches(&self, error: &QuickError) -> bool {
        (self.matches)(error)
    }

    fn explain(&self, error: &QuickError) -> (String, String) {
        (self.explain)(error)
    }

    fn fix(&self, error: &QuickError) -> Option<Fix> {
        self.fix.and_then(|f| f(error))
    }
}

/// The catalog, tried in order. Order matters only where two matchers could both fire; keep the
/// more specific rule first.
const CATALOG: &[&dyn Rule] = &[
    &FnRule {
        id: "undefined-control-sequence",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Undefined control sequence"),
        explain: explain_undefined_control_sequence,
        fix: None,
    },
    &FnRule {
        id: "missing-dollar",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Missing $ inserted"),
        explain: explain_missing_dollar,
        fix: Some(fix_missing_dollar),
    },
    &FnRule {
        id: "unbalanced-braces",
        severity: Severity::Error,
        // `File ended while scanning use of \cmd` is the wording XeTeX actually produces for an
        // unclosed argument — `Runaway argument?` is printed *above* it without a `!`, so it
        // never reaches us as a message at all. Captured from the fixture, not guessed.
        matches: |e| {
            e.message.starts_with("Missing } inserted")
                || e.message.starts_with("Too many }'s")
                || e.message.starts_with("File ended while scanning")
                || e.message.contains("ended before") && e.message.contains("was complete")
        },
        explain: explain_unbalanced_braces,
        fix: None,
    },
    &FnRule {
        id: "file-not-found",
        severity: Severity::Error,
        matches: |e| e.message.contains("not found") && e.message.contains("File "),
        explain: explain_file_not_found,
        fix: None,
    },
    &FnRule {
        id: "undefined-reference",
        severity: Severity::Warning,
        matches: |e| e.message.starts_with("Reference ") && e.message.contains("undefined"),
        explain: explain_undefined_reference,
        fix: None,
    },
    &FnRule {
        id: "undefined-citation",
        severity: Severity::Warning,
        matches: |e| e.message.starts_with("Citation ") && e.message.contains("undefined"),
        explain: explain_undefined_citation,
        fix: None,
    },
    // S6.1: rules 7–15 of DESIGN.md §5.2's "about forty" — common structural mistakes with no
    // package involved. Package-specific rules (babel/hyperref/tikz/xcolor/fontspec) and the two
    // box-warning rules follow in their own loops. Each ships with a fixture captured from a real
    // Tectonic 0.17.0 run, the same discipline S2.6/S5.2/S5.4 already leaned on;
    // `fixtures/README.md` names what each exercises.
    &FnRule {
        id: "misplaced-alignment-tab",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Misplaced alignment tab character"),
        explain: explain_misplaced_alignment_tab,
        fix: Some(fix_misplaced_alignment_tab),
    },
    &FnRule {
        id: "extra-alignment-tab",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Extra alignment tab has been changed to"),
        explain: explain_extra_alignment_tab,
        fix: None,
    },
    &FnRule {
        id: "undefined-environment",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: Environment") && e.message.contains("undefined"),
        explain: explain_undefined_environment,
        fix: None,
    },
    &FnRule {
        id: "mismatched-environment",
        severity: Severity::Error,
        // Checked before `missing-begin-document` below only by convention, not necessity — the
        // two prefixes (`\begin{` vs `Missing \begin{document}`) never both match one message.
        matches: |e| e.message.starts_with("LaTeX Error: \\begin{") && e.message.contains("ended by \\end{"),
        explain: explain_mismatched_environment,
        fix: None,
    },
    &FnRule {
        id: "missing-begin-document",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: Missing \\begin{document}"),
        explain: explain_missing_begin_document,
        fix: None,
    },
    &FnRule {
        id: "illegal-unit-of-measure",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Illegal unit of measure"),
        explain: explain_illegal_unit_of_measure,
        fix: Some(fix_illegal_unit_of_measure),
    },
    &FnRule {
        id: "missing-number",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Missing number, treated as zero"),
        explain: explain_missing_number,
        fix: None,
    },
    &FnRule {
        id: "double-subscript",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Double subscript"),
        explain: explain_double_script,
        fix: None,
    },
    &FnRule {
        id: "double-superscript",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Double superscript"),
        explain: explain_double_script,
        fix: None,
    },
    // S6.1: rules 16–20, the package-specific failures DESIGN.md §5.2 names — "the ten most
    // common package-specific failures from babel, biblatex, hyperref and tikz". `biblatex`
    // itself needs `biber`, a second binary this project does not yet bundle or invoke
    // (DESIGN.md §4.1 only names Tectonic's own bundled engine); its rules are left for whichever
    // loop wires biber in, rather than guessed at without a real capture to check against.
    &FnRule {
        id: "pgfkeys-unknown-key",
        severity: Severity::Error,
        // tikz's own option parser. DESIGN.md §5.2 names tikz explicitly as one of the four
        // packages this catalog's package-specific rules should cover.
        matches: |e| {
            e.message
                .starts_with("Package pgfkeys Error: I do not know the key")
        },
        explain: explain_pgfkeys_unknown_key,
        fix: None,
    },
    &FnRule {
        id: "unknown-key-value-option",
        severity: Severity::Error,
        // `kvsetkeys` is the key-value parser `\hypersetup` (hyperref) and several other packages
        // share, so the message itself never names hyperref — the explanation says so rather than
        // guessing which package's options the author meant.
        matches: |e| e.message.starts_with("Package kvsetkeys Error: Undefined key"),
        explain: explain_unknown_key_value_option,
        fix: None,
    },
    &FnRule {
        id: "babel-unknown-language",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Package babel Error: Unknown option"),
        explain: explain_babel_unknown_language,
        fix: None,
    },
    &FnRule {
        id: "undefined-color",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Package xcolor Error: Undefined color"),
        explain: explain_undefined_color,
        fix: None,
    },
    &FnRule {
        id: "font-not-found",
        severity: Severity::Error,
        // fontspec is XeTeX/LuaTeX-only, but this project's bundled engine (`abstract-tex-engine`,
        // DESIGN.md §4.1) is XeTeX, so this is a real, reachable failure here, not a hypothetical.
        matches: |e| e.message.starts_with("Package fontspec Error: The font "),
        explain: explain_font_not_found,
        fix: None,
    },
    // S9.8: `minted` (and `svg`, `pythontex`, …) run a program while the document builds, which
    // an engine allows only with shell escape on. The caller decides whether to offer turning it
    // on; this crate only says what happened, and never suggests it is harmless.
    &FnRule {
        id: "shell-escape-required",
        severity: Severity::Error,
        matches: |e| {
            let lower = e.message.to_lowercase();
            e.message.starts_with("Package ")
                && (lower.contains("shell-escape") || lower.contains("shell escape"))
        },
        explain: explain_shell_escape_required,
        fix: None,
    },
    // S6.1: rules 21–22, DESIGN.md §5.2's "overfull boxes" — see `box_warnings` below for why
    // these need their own scan rather than `located_errors`/`located_warnings`.
    &FnRule {
        id: "overfull-box",
        severity: Severity::Warning,
        matches: |e| e.message.starts_with("Overfull \\hbox"),
        explain: explain_box,
        fix: None,
    },
    &FnRule {
        id: "underfull-box",
        severity: Severity::Warning,
        matches: |e| e.message.starts_with("Underfull \\hbox"),
        explain: explain_box,
        fix: None,
    },
    // S6.1: rules 23–27, general mistakes common enough to be worth a rule on their own — none of
    // them package-specific, and none needing a package this catalog did not already load in an
    // earlier fixture. `misplaced-alignment-tab` on down were common structural mistakes; these are
    // a second pass at the same category, found by testing more real documents against the bundled
    // engine rather than assuming the first pass's list was exhaustive.
    &FnRule {
        id: "command-already-defined",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: Command") && e.message.contains("already defined"),
        explain: explain_command_already_defined,
        fix: None,
    },
    &FnRule {
        id: "missing-item",
        severity: Severity::Error,
        matches: |e| {
            e.message
                .starts_with("LaTeX Error: Something's wrong--perhaps a missing \\item")
        },
        explain: explain_missing_item,
        fix: None,
    },
    &FnRule {
        id: "invalid-column-type",
        severity: Severity::Error,
        matches: |e| {
            e.message
                .starts_with("LaTeX Error: Illegal character in array arg")
        },
        explain: explain_invalid_column_type,
        fix: None,
    },
    &FnRule {
        id: "caption-outside-float",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: \\caption outside float"),
        explain: explain_caption_outside_float,
        fix: None,
    },
    &FnRule {
        id: "fragile-command-in-moving-argument",
        severity: Severity::Error,
        // The message names an internal command (`\@sect`, `\@caption`, ...) that the author never
        // typed, not the fragile command that actually caused it — `trailing_command` on the
        // `l.NN` context line is what recovers something the author will recognise, the same
        // technique `explain_unbalanced_braces` already uses for a different message shape.
        matches: |e| e.message.starts_with("Argument of") && e.message.contains("has an extra }"),
        explain: explain_fragile_command_in_moving_argument,
        fix: Some(fix_fragile_command_in_moving_argument),
    },
    // S6.1: rules 28–36, a third pass over common real mistakes — structural (a stray `\\`, a
    // duplicate `\documentclass`, `\include` nested inside `\include`), amsmath- and
    // graphicx-specific, and one more preamble-ordering mistake alongside `missing-begin-document`.
    &FnRule {
        id: "line-end-with-nothing-before-it",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: There's no line here to end"),
        explain: explain_line_end_with_nothing_before_it,
        fix: None,
    },
    &FnRule {
        id: "include-cannot-be-nested",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: \\include cannot be nested"),
        explain: explain_include_cannot_be_nested,
        fix: Some(fix_include_cannot_be_nested),
    },
    &FnRule {
        id: "amsmath-erroneous-nesting",
        severity: Severity::Error,
        matches: |e| {
            e.message
                .starts_with("Package amsmath Error: Erroneous nesting of equation structures")
        },
        explain: explain_amsmath_erroneous_nesting,
        fix: None,
    },
    &FnRule {
        id: "counter-too-large",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: Counter too large"),
        explain: explain_counter_too_large,
        fix: None,
    },
    &FnRule {
        id: "display-math-wrong-delimiter",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("Display math should end with $$"),
        explain: explain_display_math_wrong_delimiter,
        fix: Some(fix_display_math_wrong_delimiter),
    },
    &FnRule {
        id: "duplicate-documentclass",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: Two \\documentclass"),
        explain: explain_duplicate_documentclass,
        fix: Some(fix_duplicate_documentclass),
    },
    &FnRule {
        id: "image-not-found",
        severity: Severity::Error,
        // graphicx's own wording never says "File ... not found", so this does not overlap with
        // `file-not-found`'s matcher above.
        matches: |e| e.message.starts_with("Unable to load picture or PDF file"),
        explain: explain_image_not_found,
        fix: None,
    },
    &FnRule {
        id: "verb-unterminated",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("LaTeX Error: \\verb ended by end of line"),
        explain: explain_verb_unterminated,
        fix: Some(fix_verb_unterminated),
    },
    &FnRule {
        id: "preamble-only-command",
        severity: Severity::Error,
        // The message never names the command; `trailing_command` on the `l.NN` context line does,
        // the same technique `explain_fragile_command_in_moving_argument` above already uses.
        matches: |e| e.message.starts_with("LaTeX Error: Can be used only in preamble"),
        explain: explain_preamble_only_command,
        fix: None,
    },
    // BibTeX's own wording, from the `.blg` (E3, `blg.rs`). These never overlap with the rules
    // above: nothing TeX prints starts "I couldn't open style file" or "Repeated entry".
    &FnRule {
        id: "bibtex-style-not-found",
        severity: Severity::Error,
        matches: |e| e.message.starts_with("I couldn't open style file "),
        explain: explain_bibtex_style_not_found,
        fix: None,
    },
    &FnRule {
        id: "bibtex-repeated-entry",
        severity: Severity::Warning,
        matches: |e| e.message == "Repeated entry",
        explain: explain_bibtex_repeated_entry,
        fix: None,
    },
    &FnRule {
        id: "bibtex-no-citations",
        // A warning, not an error as BibTeX counts it: a draft with a `\bibliography` line and
        // nothing cited yet is an ordinary state, and the PDF is not wrong, only without a list.
        severity: Severity::Warning,
        matches: |e| e.message.starts_with("I found no \\citation commands"),
        explain: explain_bibtex_no_citations,
        fix: None,
    },
];

/// Explain everything in a log: the `!` errors, plus the warnings that mean the PDF is wrong.
///
/// This is the only entry point the app should call. `tokenize` and `open_files` each run once
/// and are shared between the error scan and the warning scan below, rather than each repeating
/// its own pass over the log.
pub fn diagnostics(log: &str) -> Vec<Diagnostic> {
    let lines = tokenize(log);
    let stacks = open_files(&lines);
    let mut found: Vec<Diagnostic> = located_errors(&lines, &stacks).iter().map(explain).collect();
    found.extend(located_warnings(&lines, &stacks).iter().map(explain));
    found.extend(box_warnings(&lines, &stacks).iter().map(explain));
    found.extend(lost_letters(&lines, &stacks));
    found
}

/// Walks `lines` for `LineKind::Error`, the same shape `crate::quick_errors` scans for on raw
/// text, but resolves each one's `file` against `stacks` (index-aligned with `lines`, from
/// [`open_files`]) and reads the `l.NN` marker off an already-unwrapped logical line instead of a
/// raw physical one — which is what fixes a message like `tikz-unknown-key`'s own capture, whose
/// raw `quick_errors` scan truncated mid-word at the 79-column wrap (SPRINTS.md's S5.4 outcome
/// names this exact fixture as the one waiting on this loop).
fn located_errors(lines: &[LogLine], stacks: &[Vec<String>]) -> Vec<QuickError> {
    let mut errors = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let LineKind::Error(message) = &lines[i].kind else {
            i += 1;
            continue;
        };
        let mut error = QuickError {
            message: message.trim().to_string(),
            line: None,
            context: None,
            file: file_at(stacks, i).map(str::to_string),
            open_files: stack_at(stacks, i),
        };

        // TeX prints the `l.NN` marker within the next few lines; stop looking at the next `!`
        // or after a generous window, whichever comes first — mirrors `crate::quick_errors`'s
        // own search, just over tokenized lines instead of raw ones.
        let mut looked = 0;
        let mut j = i + 1;
        while j < lines.len() && looked <= 12 {
            if matches!(lines[j].kind, LineKind::Error(_)) {
                break;
            }
            if let LineKind::LineMarker { line, context } = &lines[j].kind {
                error.line = Some(*line);
                let ctx = context.trim();
                if !ctx.is_empty() {
                    error.context = Some(ctx.to_string());
                }
                j += 1;
                break;
            }
            j += 1;
            looked += 1;
        }
        errors.push(error);
        i = j;
    }
    errors
}

/// LaTeX reports undefined `\ref`s and `\cite`s as warnings, not `!` errors, so [`located_errors`]
/// never sees them — but a paper full of bold `??` marks is exactly the kind of thing an author
/// wants told to their face. Deliberately narrow, the same way the scan this replaced was: only
/// `Reference `…undefined` and `Citation `…undefined`, whichever warning banner carried them.
fn located_warnings(lines: &[LogLine], stacks: &[Vec<String>]) -> Vec<QuickError> {
    lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| {
            let LineKind::Warning { message } = &line.kind else {
                return None;
            };
            if !message.contains("undefined") {
                return None;
            }
            if !message.starts_with("Reference ") && !message.starts_with("Citation ") {
                return None;
            }
            Some(QuickError {
                message: message.trim().to_string(),
                line: input_line_number(message),
                context: None,
                file: file_at(stacks, i).map(str::to_string),
                open_files: stack_at(stacks, i),
            })
        })
        .collect()
}

/// `Overfull \hbox (...)`/`Underfull \hbox (...)` — TeX's own layout warnings, printed with
/// neither a leading `!` nor a `Warning: ` banner (DESIGN.md §5.2 names "overfull boxes" as one
/// of this catalog's rules, but the tokenizer's `LineKind::Warning` can never see one: `classify`
/// only recognises `Warning: ` prefixes, and this is a wholly different, older diagnostic
/// category TeX prints on its own `Text` lines). Only `\hbox`; `\vbox` is real but rarer and not
/// covered here — a fixture-driven addition for whoever hits one, the same way this catalog's
/// other rules were each grown from a real capture rather than guessed ahead of one.
fn box_warnings(lines: &[LogLine], stacks: &[Vec<String>]) -> Vec<QuickError> {
    lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| {
            if !matches!(line.kind, LineKind::Text) {
                return None;
            }
            if !line.text.starts_with("Overfull \\hbox") && !line.text.starts_with("Underfull \\hbox") {
                return None;
            }
            Some(QuickError {
                message: line.text.clone(),
                line: box_line_number(&line.text),
                context: None,
                file: file_at(stacks, i).map(str::to_string),
                open_files: stack_at(stacks, i),
            })
        })
        .collect()
}

/// The rule that reads TeX's `Missing character` lines (S20.7). A `const` beside its scan, not a
/// [`CATALOG`] entry: the catalog explains one message as one diagnostic, and this rule makes one
/// diagnostic of many lines (every loss of one letter in one file).
pub const LOST_LETTER: &str = "lost-letter";

/// One `Missing character` line, read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LostLetter {
    /// The letter that was left out.
    pub letter: char,
    /// TeX's name for the font, never shown: `ec-qtmr`, `[texgyretermes-regular.otf]/OT:…`.
    pub font: String,
}

/// `Missing character: There is no “ ("201C) in font ec-qtmr!` → the letter and the font. The code in
/// brackets is read rather than the letter before it, because it is the same whatever the log's
/// encoding did to the letter: `"201C` is TeX's hexadecimal, `U+4E2D` Unicode's. An older engine
/// writes no brackets (`There is no ” in font ec-qtmr!`), and then the letter is the one character
/// there. Anything else is not read.
pub fn read_lost_letter(text: &str) -> Option<LostLetter> {
    let rest = text.strip_prefix("Missing character: There is no ")?;
    let at = rest.rfind(" in font ")?;
    let (what, font) = (&rest[..at], &rest[at + " in font ".len()..]);
    let font = font.trim_end().strip_suffix('!')?.to_string();
    let from_code = what
        .strip_suffix(')')
        .and_then(|inside| inside.rfind(" (").map(|open| &inside[open + 2..]))
        .and_then(|code| {
            let hex = code.strip_prefix('"').or_else(|| code.strip_prefix("U+"))?;
            char::from_u32(u32::from_str_radix(hex, 16).ok()?)
        });
    let letter = match from_code {
        Some(letter) => letter,
        None => {
            let mut characters = what.chars();
            let only = characters.next()?;
            if characters.next().is_some() {
                return None;
            }
            only
        }
    };
    Some(LostLetter { letter, font })
}

/// Files TeX reads that repeat what is written elsewhere: a heading in the table of contents, a
/// caption in the list of figures or tables. A loss there is a loss of the same letter that is
/// reported where the heading or caption is written; counting it again would double every warning.
const REPEATED_ELSEWHERE: [&str; 3] = [".toc", ".lof", ".lot"];

/// Every `Missing character` line, grouped: one warning per letter per file, in the order each was
/// first lost. Losses in `nullfont` are TeX's when it is not setting text at all (beamer writes one
/// that nobody can fix), so they are never the author's.
fn lost_letters(lines: &[LogLine], stacks: &[Vec<String>]) -> Vec<Diagnostic> {
    // (letter, file) → (how often, the index of its first line). A `Vec` and not a map: the order of
    // first appearance is the order shown, and there are a handful of groups at most.
    let mut groups: Vec<((char, Option<String>), usize, usize)> = Vec::new();
    for (index, line) in lines.iter().enumerate() {
        if !matches!(line.kind, LineKind::Text) {
            continue;
        }
        let Some(lost) = read_lost_letter(&line.text) else {
            continue;
        };
        if lost.font == "nullfont" {
            continue;
        }
        let file = file_at(stacks, index).map(str::to_string);
        let repeated = file.as_deref().is_some_and(|file| {
            let lower = file.to_lowercase();
            REPEATED_ELSEWHERE.iter().any(|ending| lower.ends_with(ending))
        });
        if repeated {
            continue;
        }
        let key = (lost.letter, file);
        match groups.iter_mut().find(|group| group.0 == key) {
            Some(group) => group.1 += 1,
            None => groups.push((key, 1, index)),
        }
    }
    groups
        .into_iter()
        .map(|((letter, file), times, first)| {
            let in_references = file.as_deref().is_some_and(|file| {
                let file = file.to_lowercase();
                // BibTeX's list, or the one the app writes itself for a document in one of its styles.
                file.ends_with(".bbl") || file.ends_with("abstract-references.tex")
            });
            let (title, explanation) = explain_lost_letter(letter, times, in_references);
            Diagnostic {
                title,
                explanation,
                line: None,
                file,
                open_files: stack_at(stacks, first),
                severity: Severity::Warning,
                rule: Some(LOST_LETTER),
                raw_message: lines[first].text.clone(),
                fix: None,
                letter: Some(letter.to_string()),
            }
        })
        .collect()
}

/// A character that shows nothing when printed: it is named by its number instead.
fn is_invisible(letter: char) -> bool {
    letter.is_whitespace()
        || matches!(
            letter,
            '\u{AD}' | '\u{200B}'..='\u{200F}' | '\u{2060}' | '\u{FEFF}'
        )
}

fn how_often(times: usize) -> String {
    match times {
        1 => "once".to_string(),
        2 => "twice".to_string(),
        _ => format!("{times} times"),
    }
}

fn explain_lost_letter(letter: char, times: usize, in_references: bool) -> (String, String) {
    let (title, named) = if is_invisible(letter) {
        let number = format!("U+{:04X}", u32::from(letter));
        (
            format!("An invisible character ({number}) is missing from the PDF"),
            format!("the invisible character {number}"),
        )
    } else {
        (
            format!("The letter {letter} is missing from the PDF"),
            letter.to_string(),
        )
    };
    let often = how_often(times);
    let explanation = if in_references {
        format!(
            "The font has no {named}, so it was left out of the list of references {often}. Choose a font that has it \
             in Page › Letters."
        )
    } else {
        format!(
            "The font has no {named}, so it was left out of the PDF {often}. Choose a font that has it in \
             Page › Letters."
        )
    };
    (title, explanation)
}

/// `... in paragraph at lines 3--4` or `... detected at line 3` — the two shapes a box warning's
/// own line reference takes, captured from two real logs (`overfull-hbox`'s own paragraph case,
/// `underfull-hbox`'s single-line `detected at` case). The *first* number in either shape is
/// where the paragraph or box that triggered the warning starts.
fn box_line_number(text: &str) -> Option<u32> {
    let after = text.split("at line").nth(1)?;
    let digits: String = after
        .trim_start_matches('s')
        .trim_start()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().ok()
}

/// Run one raw error through the catalog.
pub fn explain(error: &QuickError) -> Diagnostic {
    for rule in CATALOG {
        if rule.matches(error) {
            let (title, explanation) = rule.explain(error);
            return Diagnostic {
                title,
                explanation,
                line: error.line,
                file: error.file.clone(),
                open_files: error.open_files.clone(),
                severity: rule.severity(),
                rule: Some(rule.id()),
                raw_message: error.message.clone(),
                fix: rule.fix(error),
                letter: None,
            };
        }
    }
    // The long tail. S13.2 sends these to a model; until then the author at least sees that
    // something went wrong, and where, without having to open the log.
    Diagnostic {
        title: "TeX reported an error".to_string(),
        explanation: format!(
            "There is no explanation for this one yet. TeX said: \"{}\". \
             The raw log has the surrounding output.",
            error.message.trim_end_matches('.')
        ),
        line: error.line,
        file: error.file.clone(),
        open_files: error.open_files.clone(),
        severity: Severity::Error,
        rule: None,
        raw_message: error.message.clone(),
        fix: None,
        letter: None,
    }
}

/// `… undefined on input line 42.` → `Some(42)`. The warning carries its own line number in
/// prose rather than as an `l.NN` marker.
fn input_line_number(text: &str) -> Option<u32> {
    let after = text.split("on input line ").nth(1)?;
    let digits: String = after.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// The quoted name in a message like ``Reference `fig:setup' on page 3 undefined``. TeX quotes
/// with a backtick and a straight apostrophe, never a matching pair.
fn quoted_name(text: &str) -> Option<&str> {
    let start = text.find('`')? + 1;
    let end = text[start..].find('\'')? + start;
    Some(&text[start..end])
}

/// The quoted name in a message like `Unknown option 'nosuchlanguage'` — a *matching* pair of
/// straight apostrophes, the shape LaTeX3-based error macros (`babel`, `pgfkeys`) use, distinct
/// from `quoted_name`'s backtick-then-apostrophe TeX convention above. Kept as its own function
/// rather than a shared one parameterised over the two quote characters: with only three real
/// captured callers between them, the two are one obvious line apart, not worth a shared helper.
fn single_quoted_name(text: &str) -> Option<&str> {
    let start = text.find('\'')? + 1;
    let end = text[start..].find('\'')? + start;
    Some(&text[start..end])
}

/// The quoted name in a message like `The font "NoSuchFont" cannot be found` — `fontspec`'s own
/// quoting, a matching pair of double quotes.
fn double_quoted_name(text: &str) -> Option<&str> {
    let start = text.find('"')? + 1;
    let end = text[start..].find('"')? + start;
    Some(&text[start..end])
}

/// The part of an `l.NN` context line that is a literal substring of the source line. TeX prints
/// the source up to the error point, but only the last `half_error_line` (50) characters of it:
/// anything before that is replaced by `...`, so a fix that used the whole context as its `find`
/// would search the source for a string containing three dots that were never there. Everything
/// *after* the `...` is intact, and it is the only anchor a fix may use. `broken-underscore`'s
/// fixture had shown the `...` since S2.6; the torture walk (S6.4) showed a fix breaking on it.
fn intact_tail(context: &str) -> &str {
    context.strip_prefix("...").unwrap_or(context)
}

/// How many characters at the end of the context a fix anchors on.
const ANCHOR_CHARACTERS: usize = 24;

/// The last [`ANCHOR_CHARACTERS`] characters of what TeX had read on the line, trailing blanks
/// removed. TeX's context ends exactly where it stopped, so this is the culprit *and the words just
/// before it*, which is what lets the caller find that spot on the source line rather than the
/// first place the same symbol happens to appear (review finding R5.14). Cut on a character
/// boundary, never inside one.
fn anchor_tail(context: &str) -> &str {
    let context = intact_tail(context).trim_end();
    let start = context
        .char_indices()
        .rev()
        .nth(ANCHOR_CHARACTERS - 1)
        .map_or(0, |(index, _)| index);
    &context[start..]
}

/// The command TeX choked on. It prints the source up to the offending token on the `l.NN`
/// line, so the *last* control sequence on that line is the one it could not digest.
fn trailing_command(context: Option<&String>) -> Option<String> {
    let context = context?;
    let start = context.rfind('\\')?;
    let name: String = context[start + 1..]
        .chars()
        .take_while(|c| c.is_ascii_alphabetic())
        .collect();
    if name.is_empty() {
        return None;
    }
    Some(format!("\\{name}"))
}

fn explain_undefined_control_sequence(error: &QuickError) -> (String, String) {
    match trailing_command(error.context.as_ref()) {
        Some(command) => (
            format!("{command} is not a command TeX knows"),
            format!(
                "TeX reached {command} and had no definition for it. Either it is a typo for a \
                 command that does exist, or it comes from a package this document does not load \
                 yet — check the spelling first, then the \\usepackage lines in your preamble."
            ),
        ),
        None => (
            "An unknown command".to_string(),
            "TeX reached a command it has no definition for. Either it is a typo, or it comes \
             from a package this document does not load yet."
                .to_string(),
        ),
    }
}

/// The character that broke maths mode, and its name — the two shapes this crate recognises.
/// Shared between the explanation (`explain_missing_dollar`) and the fix
/// ([`fix_missing_dollar`]) so the two can never end up naming different symbols for the same
/// error.
fn detect_math_symbol(context: &str) -> Option<(&'static str, &'static str)> {
    // The context ends at the token TeX could not take, so the symbol is the *last* character. A
    // `_` somewhere earlier on the line (inside `\ref{sec_intro}`, say) is not the culprit.
    match anchor_tail(context).chars().last() {
        Some('_') => Some(("_", "subscript")),
        Some('^') => Some(("^", "superscript")),
        _ => None,
    }
}

fn explain_missing_dollar(error: &QuickError) -> (String, String) {
    // Naming the actual character the author typed is the whole difference between this and
    // TeX's own message, which names a `$` they did not type (DESIGN.md §5.2).
    let context = error.context.as_deref().unwrap_or("");
    let Some((symbol, name)) = detect_math_symbol(context) else {
        return (
            "A maths symbol used outside maths".to_string(),
            "This line uses a character that only means something inside maths mode, so TeX \
             tried to open maths mode for you and then gave up. Wrap the mathematical part of \
             the line in $…$."
                .to_string(),
        );
    };
    (
        format!("{symbol} used outside maths"),
        format!(
            "`{symbol}` means \"{name}\" and only works inside maths mode. This line is ordinary \
             text, so TeX tried to open maths mode for you and gave up. Wrap the mathematical \
             part in $…$ — or, if you meant a literal {symbol}, write \\{symbol}."
        ),
    )
}

/// The one unambiguous fix in this catalog so far: escaping the literal symbol TeX choked on.
/// The explanation's *other* suggestion — "wrap the mathematical part in $…$" — is not offered as
/// a button: this crate never reads the `.tex` source (`lib.rs`'s own rule), so it has no way to
/// know where the mathematical part *starts*, only where the symbol that broke it is. DESIGN.md
/// §5.2's own design rule is exactly this: a fix may only be automatic when it cannot be wrong,
/// and escaping one known character always qualifies where guessing a span does not.
fn fix_missing_dollar(error: &QuickError) -> Option<Fix> {
    let context = error.context.as_deref().unwrap_or("");
    let (symbol, _name) = detect_math_symbol(context)?;
    // The anchor ends in the symbol; the replacement is the same words with that one symbol escaped.
    let anchor = anchor_tail(context);
    Some(Fix {
        description: format!("Escape as \\{symbol}"),
        find: anchor.to_string(),
        replace: format!("{}\\{symbol}", &anchor[..anchor.len() - symbol.len()]),
    })
}

fn explain_unbalanced_braces(error: &QuickError) -> (String, String) {
    if error.message.starts_with("Too many }'s") {
        return (
            "One closing brace too many".to_string(),
            "There is a } here with no { to match it. Usually a brace was deleted from the \
             opening side of a command's argument, or one was typed twice at the end."
                .to_string(),
        );
    }
    // "File ended while scanning use of \emph ." and "Paragraph ended before \emph was
    // complete." both name the command whose argument ran away, which is far more useful than
    // the line number — TeX only notices at the end of the file or paragraph, so `l.NN`, when
    // there is one at all, points at the end of the runaway rather than at its start.
    match trailing_command(Some(&error.message)) {
        Some(command) => (
            format!("{command} is missing its closing brace"),
            format!(
                "The argument to {command} was opened with {{ and never closed, so TeX kept \
                 collecting text until it ran out. Look for the {command} whose argument is \
                 missing its }} — it is earlier in the file than any line number reported here."
            ),
        ),
        None => (
            "A brace was never closed".to_string(),
            "A { was opened and the group it started never ended, so TeX ran past the end of \
             the argument it was collecting. The mistake is earlier than the line reported \
             here: look for a command whose argument is missing its closing }."
                .to_string(),
        ),
    }
}

fn explain_file_not_found(error: &QuickError) -> (String, String) {
    let name = quoted_name(&error.message).unwrap_or("that file");
    // What the rule cannot see is which engine built this, so a package's advice says what happens
    // with each kind (review finding R5.15).
    let explanation = if name.ends_with(".cls") {
        format!(
            "This document asks for the class `{name}`, and the engine could not find it. Check the \
             name in `\\documentclass{{...}}` for a typo; a class a journal or a university supplied \
             has to be a file next to your main file, because it is not part of a TeX installation."
        )
    } else if name.ends_with(".sty") || !name.contains('.') {
        format!(
            "This document asks for `{name}`, and the engine could not find it. If it is a \
             package, check the name for a typo. The bundled engine downloads packages on demand, so \
             a correctly spelled one is fetched the next time you build with a network connection; a \
             TeX installed on this computer needs the package installed first (with TeX Live, \
             `tlmgr install` and the package's name)."
        )
    } else {
        format!(
            "This document includes `{name}`, and it is not where TeX looked. Check the spelling \
             and the path — it is resolved relative to the folder holding the main file, not the \
             file that includes it."
        )
    };
    (format!("`{name}` could not be found"), explanation)
}

fn explain_undefined_reference(error: &QuickError) -> (String, String) {
    let name = quoted_name(&error.message).unwrap_or("a label");
    (
        format!("`{name}` is referenced but never defined"),
        format!(
            "Nothing in this document calls \\label{{{name}}}, so the reference printed as ?? \
             in the PDF. Check the spelling against the \\label you meant, and remember that a \
             \\label must come *after* the \\caption inside a figure or table."
        ),
    )
}

fn explain_undefined_citation(error: &QuickError) -> (String, String) {
    let name = quoted_name(&error.message).unwrap_or("a key");
    (
        format!("`{name}` is cited but not in the bibliography"),
        format!(
            "No entry with the key `{name}` was found in this project's .bib files, so the \
             citation printed as [?] in the PDF. Check the key for a typo, and make sure the \
             .bib file holding it is listed in \\bibliography or \\addbibresource."
        ),
    )
}

fn explain_misplaced_alignment_tab(_error: &QuickError) -> (String, String) {
    (
        "`&` used outside a table".to_string(),
        "`&` is reserved for separating columns inside `tabular`, `align` and similar \
         environments; TeX ran into one outside any of those. If you meant a literal ampersand, \
         write `\\&` instead."
            .to_string(),
    )
}

/// The second unambiguous fix in this catalog, and the same shape as [`fix_missing_dollar`]:
/// escaping the one character TeX choked on. The explanation above already promises exactly
/// this edit ("write `\&` instead"), so offering it as a button rather than only prose is no
/// more of a guess than the sentence already was.
fn fix_misplaced_alignment_tab(error: &QuickError) -> Option<Fix> {
    // The context ends at the `&` TeX stopped on; an escaped `\&` earlier on the line is not it.
    let anchor = anchor_tail(error.context.as_deref()?);
    let before = anchor.strip_suffix('&')?;
    Some(Fix {
        description: "Escape as \\&".to_string(),
        find: anchor.to_string(),
        replace: format!("{before}\\&"),
    })
}

fn explain_extra_alignment_tab(_error: &QuickError) -> (String, String) {
    (
        "More columns than this row declared".to_string(),
        "This row has more `&`-separated entries than the environment's column specification \
         allows, so TeX gave up on the row early rather than guess where it should have ended. \
         Count the `&`s in this row against the `{...}` column spec (or `\\begin{tabular}`'s own \
         argument), and check the row above it for a missing `\\\\` that would make two rows read \
         as one."
            .to_string(),
    )
}

/// `LaTeX Error: Environment nosuchenv undefined.` → `Some("nosuchenv")`.
fn environment_name(message: &str) -> Option<&str> {
    let start = message.find("Environment ")? + "Environment ".len();
    let rest = &message[start..];
    let end = rest.find(" undefined")?;
    Some(&rest[..end])
}

fn explain_undefined_environment(error: &QuickError) -> (String, String) {
    let name = environment_name(&error.message).unwrap_or("that environment");
    (
        format!("`{name}` is not an environment TeX knows"),
        format!(
            "There is no `\\begin{{{name}}}`/`\\end{{{name}}}` pair defined anywhere this \
             document loads. Check the spelling, or check whether it comes from a package this \
             document does not `\\usepackage` yet."
        ),
    )
}

/// `\begin{itemize} on input line 3 ended by \end{enumerate}.` →
/// `Some(("itemize", "enumerate"))`.
fn mismatched_environment_names(message: &str) -> Option<(&str, &str)> {
    let open_start = message.find("\\begin{")? + "\\begin{".len();
    let open_end = message[open_start..].find('}')? + open_start;
    let close_start = message.find("\\end{")? + "\\end{".len();
    let close_end = message[close_start..].find('}')? + close_start;
    Some((&message[open_start..open_end], &message[close_start..close_end]))
}

fn explain_mismatched_environment(error: &QuickError) -> (String, String) {
    match mismatched_environment_names(&error.message) {
        Some((open, close)) => {
            let opened_at = input_line_number(&error.message)
                .map(|n| format!(" on line {n}"))
                .unwrap_or_default();
            (
                format!("`{open}` was closed with `\\end{{{close}}}`"),
                format!(
                    "`\\begin{{{open}}}`{opened_at} was still open when TeX reached \
                     `\\end{{{close}}}`, so the two do not match. Either `\\end{{{open}}}` is \
                     missing before this point, or this `\\end{{{close}}}` should read \
                     `\\end{{{open}}}`."
                ),
            )
        }
        None => (
            "An environment was closed with the wrong name".to_string(),
            "A `\\begin{...}` was still open when TeX reached an `\\end{...}` that did not match \
             it. Check that every environment in between is closed in the order it was opened."
                .to_string(),
        ),
    }
}

fn explain_missing_begin_document(_error: &QuickError) -> (String, String) {
    (
        "Content appears before `\\begin{document}`".to_string(),
        "TeX reached ordinary text or a command that only makes sense inside the document body \
         before it saw `\\begin{document}`. Check that `\\begin{document}` is present and that \
         nothing meant for the body — a stray word, a `\\section`, a package's own output — sits \
         above it in the preamble."
            .to_string(),
    )
}

/// TeX's own message names the exact unit it substituted at runtime — "(pt inserted)" — so
/// appending that same unit to the bare number this crate can already see in `context` is not a
/// guess, only a text version of the recovery TeX already performed. Declines whenever the
/// argument is not purely a number: a unit that is merely misspelled (`\vspace{1xy}`) is a
/// different, ambiguous mistake — this crate cannot know whether `xy` should become `pt`, `cm`
/// or something else — so it gets an explanation, not a button, matching DESIGN.md §5.2's own
/// rule that a fix may only be offered when the correction cannot be wrong.
fn fix_illegal_unit_of_measure(error: &QuickError) -> Option<Fix> {
    if !error.message.contains("pt inserted") {
        return None;
    }
    let context = error.context.as_deref()?;
    let open = context.rfind('{')?;
    let close = open + context[open..].find('}')?;
    let value = &context[open + 1..close];
    if value.is_empty()
        || !value
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == '-' || c == '+')
    {
        return None;
    }
    // Anchored on the command and its argument (`\vspace{1}`), through the closing brace.
    let anchor = anchor_tail(&context[..=close]);
    let before_brace = anchor.strip_suffix('}')?;
    Some(Fix {
        description: "Add pt".to_string(),
        find: anchor.to_string(),
        replace: format!("{before_brace}pt}}"),
    })
}

fn explain_illegal_unit_of_measure(_error: &QuickError) -> (String, String) {
    (
        "A length is missing its unit".to_string(),
        "TeX expected a length here — something like `1pt`, `2cm` or `0.5\\baselineskip` — and \
         found a plain number with no unit, so it assumed `pt` and kept going. Add a unit to the \
         value if `pt` is not what you meant."
            .to_string(),
    )
}

fn explain_missing_number(_error: &QuickError) -> (String, String) {
    (
        "A number was expected but the value is empty".to_string(),
        "TeX expected a number or a length here and found nothing usable, so it used 0. This is \
         usually an empty argument to a command that needs a value, such as `\\vspace{}` or a \
         counter set with no digits after it."
            .to_string(),
    )
}

fn explain_double_script(error: &QuickError) -> (String, String) {
    let (word, symbol) = if error.message.starts_with("Double superscript") {
        ("superscript", "^")
    } else {
        ("subscript", "_")
    };
    (
        format!("Two {word}s on the same base"),
        format!(
            "TeX only allows one `{symbol}` directly on a base, and this line has two — \
             `x{symbol}1{symbol}2` does not say whether the second `{symbol}` attaches to `x` or \
             to `1`. If both parts belong in one {word} together, group them: \
             `x{symbol}{{1,2}}`. If a `{symbol}` was meant as ordinary text rather than a script, \
             wrap it in `\\text{{}}` instead."
        ),
    )
}

fn explain_pgfkeys_unknown_key(error: &QuickError) -> (String, String) {
    let key = single_quoted_name(&error.message).unwrap_or("that key");
    (
        format!("`{key}` is not a tikz/pgf option TeX knows"),
        format!(
            "tikz did not recognise the option `{key}`. Check the spelling against tikz's own \
             documentation, and check whether it comes from a tikz library — \
             `\\usetikzlibrary{{...}}` — this document does not load yet."
        ),
    )
}

fn explain_unknown_key_value_option(error: &QuickError) -> (String, String) {
    let key = quoted_name(&error.message).unwrap_or("that key");
    (
        format!("`{key}` is not an option TeX knows"),
        format!(
            "An option named `{key}` was passed to `\\hypersetup`, or to another package's own \
             key-value configuration, that the package does not recognise — `kvsetkeys` is the \
             shared parser several packages use for their own options, so this message does not \
             say which one. Check the spelling against that package's documentation."
        ),
    )
}

fn explain_babel_unknown_language(error: &QuickError) -> (String, String) {
    let language = single_quoted_name(&error.message).unwrap_or("that language");
    (
        format!("`{language}` is not a language babel knows"),
        format!(
            "babel was asked to load the language `{language}`, and either the name is \
             misspelled or this installation has no language file for it. Check the spelling \
             against babel's own list of supported language names."
        ),
    )
}

fn explain_undefined_color(error: &QuickError) -> (String, String) {
    let name = quoted_name(&error.message).unwrap_or("that colour");
    (
        format!("`{name}` is not a colour xcolor knows"),
        format!(
            "No colour named `{name}` has been defined, so xcolor could not use it. Check the \
             spelling, define it first with `\\definecolor{{{name}}}{{...}}{{...}}`, or load a \
             colour set that already defines it, such as `\\usepackage[dvipsnames]{{xcolor}}`."
        ),
    )
}

fn explain_font_not_found(error: &QuickError) -> (String, String) {
    let name = double_quoted_name(&error.message).unwrap_or("that font");
    (
        format!("`{name}` is not a font this engine can find"),
        format!(
            "fontspec asked for a font named `{name}`, and the engine could not find it under \
             that name. Check the spelling against the font's exact name (not its filename), and \
             make sure it is actually installed for this engine to see rather than only present \
             in another application."
        ),
    )
}

fn explain_shell_escape_required(error: &QuickError) -> (String, String) {
    // "Package minted Error: …" → "minted".
    let package = error
        .message
        .strip_prefix("Package ")
        .and_then(|rest| rest.split_whitespace().next())
        .unwrap_or("A package");
    // minted is by far the most common case, so it gets the name of the program it runs.
    let program = if package == "minted" {
        "Pygments (the program that colours the code)"
    } else {
        "another program"
    };
    (
        format!("`{package}` needs to run a program while the document builds"),
        format!(
            "`{package}` works by running {program} on this computer during the build. The engine \
             only allows that with shell escape turned on, and it is off by default for a reason: with it on, the document can \
             run any command at all. Turn it on only for a document you trust, or remove \
             `{package}` to build without it."
        ),
    )
}

fn explain_box(error: &QuickError) -> (String, String) {
    if error.message.starts_with("Overfull") {
        (
            "A line runs past the margin".to_string(),
            "TeX could not break this line without stretching the spacing too far, so it let the \
             line run past the right margin instead. Often harmless for a single long word — a \
             URL, an identifier — but check the PDF at this line: rephrasing, a manual hyphen \
             (`\\-`), or `\\sloppy` nearby usually fixes it if it is visible."
                .to_string(),
        )
    } else {
        (
            "A line is stretched looser than usual".to_string(),
            "TeX had too little material to fill this line at its normal word spacing, so the \
             words are spread out more than usual to reach the margin. Common in a narrow column \
             or right after a forced line break; check the PDF at this line if the spacing looks \
             odd."
                .to_string(),
        )
    }
}

/// `LaTeX Error: Command \maketitle already defined.` → `Some("\maketitle")`.
fn already_defined_command(message: &str) -> Option<&str> {
    let start = message.find("Command ")? + "Command ".len();
    let rest = &message[start..];
    let end = rest.find(" already defined")?;
    Some(&rest[..end])
}

fn explain_command_already_defined(error: &QuickError) -> (String, String) {
    let name = already_defined_command(&error.message).unwrap_or("This command");
    (
        format!("{name} is already defined"),
        format!(
            "`\\newcommand` only ever defines a name once, and {name} was already defined — by \
             this document class, by a package it loads, or by an earlier `\\newcommand` of your \
             own. Use `\\renewcommand` instead if you meant to change what {name} does, or pick a \
             name that is not already taken."
        ),
    )
}

fn explain_missing_item(_error: &QuickError) -> (String, String) {
    (
        "Content appears before the first \\item".to_string(),
        "Inside `itemize`, `enumerate` and `description`, everything must belong to an `\\item` — \
         TeX found something (text, or a command) before the environment's first `\\item`. Add \
         one before it, or check for a missing `\\item` higher up in the list."
            .to_string(),
    )
}

fn explain_invalid_column_type(_error: &QuickError) -> (String, String) {
    (
        "An unknown column type in a table spec".to_string(),
        "The `{...}` column specification for this `tabular` (or `array`) has a character TeX \
         does not recognise as a column type. The built-in ones are `l`, `c`, `r`, `p{width}` and \
         `|` for a vertical rule; anything else — a typo, or a column type from a package this \
         document does not load — triggers this."
            .to_string(),
    )
}

fn explain_caption_outside_float(_error: &QuickError) -> (String, String) {
    (
        "`\\caption` used outside a figure or table".to_string(),
        "`\\caption` only works inside a float environment such as `figure` or `table` (or \
         another environment built to support it). If this is a custom box or a subfigure, wrap \
         it in `figure`/`table`, or use `\\captionof` from the `caption` package if it genuinely \
         cannot be a float."
            .to_string(),
    )
}

fn explain_fragile_command_in_moving_argument(error: &QuickError) -> (String, String) {
    match trailing_command(error.context.as_ref()) {
        Some(command) => (
            format!("{command} cannot be used here directly"),
            format!(
                "This line is inside a \"moving argument\" — one LaTeX also writes somewhere else, \
                 such as a section title into the table of contents, or a caption into the list of \
                 figures — and {command} does something LaTeX cannot safely redo in that second \
                 place. Either write `\\protect{command}` right before it, or give the outer \
                 command (`\\section`, `\\caption`, ...) a plain-text short version in its optional \
                 argument: `\\section[short title]{{full title with {command}{{...}}}}`."
            ),
        ),
        None => (
            "A command here cannot be used inside this argument".to_string(),
            "This line is inside a \"moving argument\" — one LaTeX also writes somewhere else, \
             such as a section title into the table of contents, or a caption into the list of \
             figures — and something in it does not work safely there. Try `\\protect` right \
             before whichever command is causing this."
                .to_string(),
        ),
    }
}

/// `\protect` right before the recovered command is the explanation's own worked suggestion
/// above, and [`trailing_command`] is the same helper the explanation already trusts to name
/// that command correctly — so the fix can share its answer rather than re-deriving it. `None`
/// when no command could be recovered at all (the explanation's own fallback branch): offering
/// nothing is honest there, since there is no command name to insert `\protect` before.
fn fix_fragile_command_in_moving_argument(error: &QuickError) -> Option<Fix> {
    let command = trailing_command(error.context.as_ref())?;
    // From the command to where TeX stopped, so it is *that* occurrence, not an earlier one.
    let context = intact_tail(error.context.as_deref()?).trim_end();
    let from_command = &context[context.rfind('\\')?..];
    Some(Fix {
        description: format!("Add \\protect before {command}"),
        find: from_command.to_string(),
        replace: format!("\\protect{from_command}"),
    })
}

/// BibTeX looked for the style named by `\bibliographystyle` and found no such `.bst`.
fn explain_bibtex_style_not_found(error: &QuickError) -> (String, String) {
    let name = error
        .message
        .strip_prefix("I couldn't open style file ")
        .unwrap_or("")
        .trim()
        .trim_end_matches(".bst");
    (
        format!("`{name}` is not a bibliography style BibTeX can find"),
        format!(
            "The `\\bibliographystyle{{{name}}}` line names a style file, `{name}.bst`, that is \
             neither in the project folder nor in this TeX installation, so BibTeX could not format \
             the bibliography and it will be empty. Check the spelling against a style you know \
             exists (`plain`, `unsrt`, `alpha` and `abbrv` come with every installation), or put the \
             `.bst` file the journal gave you next to your `.tex` files."
        ),
    )
}

/// Two entries share one key, so BibTeX kept the first and skipped this one. `context` is the
/// `@article{a` BibTeX printed, which holds the type and the key.
fn explain_bibtex_repeated_entry(error: &QuickError) -> (String, String) {
    let key = error
        .context
        .as_deref()
        .and_then(|context| context.split_once('{'))
        .map(|(_, key)| key.trim())
        .filter(|key| !key.is_empty());
    let file = error.file.as_deref().unwrap_or("the bibliography");
    match key {
        Some(key) => (
            format!("`{key}` is defined twice in the bibliography"),
            format!(
                "{file} has more than one entry with the key `{key}`. BibTeX keeps the first and \
                 skips this one, so every `\\cite{{{key}}}` shows the first entry, whichever you \
                 meant. Give one of them a different key and cite that one where you want it."
            ),
        ),
        None => (
            "An entry is defined twice in the bibliography".to_string(),
            format!(
                "{file} has two entries with the same key. BibTeX keeps the first and skips the \
                 second, so a `\\cite` of that key shows the first, whichever you meant. Give one \
                 of them a different key."
            ),
        ),
    }
}

/// BibTeX found no `\cite` (or `\nocite`) anywhere in the document it was asked about.
fn explain_bibtex_no_citations(_error: &QuickError) -> (String, String) {
    (
        "Nothing in the document is cited".to_string(),
        "BibTeX found no `\\cite` or `\\nocite` in the document, so it had nothing to look up and \
         the bibliography is empty. Cite something with `\\cite{key}`, or add `\\nocite{*}` to list \
         every entry in your `.bib` file, or remove the `\\bibliography` line until you have \
         something to cite."
            .to_string(),
    )
}

/// A fix was considered here and rejected, not merely skipped: TeX's own `l.NN` marker for this
/// message points at the line *after* the stray `\\`, since TeX only notices the empty line once
/// it starts reading the next one — `no-line-to-end`'s own fixture pins `\\` on line 3 but a
/// diagnostic `line` of 4. A [`Fix`] can only edit the line the diagnostic names (`lib.rs`'s own
/// rule: no byte offset, no source access), so a fix offered here would look for `\\` on the
/// *wrong* line and silently do nothing — not wrong, but not honest either. Left `None` until a
/// diagnostic can carry a corrected line for this specific shape.
fn explain_line_end_with_nothing_before_it(_error: &QuickError) -> (String, String) {
    (
        "A line break with nothing on the line yet".to_string(),
        "`\\\\` starts a new line, and TeX found one right at the start of a paragraph — there \
         was nothing on the current line for it to end. This usually means an extra `\\\\` was \
         left behind after moving or deleting text; delete it, or use `\\vspace{...}` instead if \
         the point was only to add space."
            .to_string(),
    )
}

fn explain_include_cannot_be_nested(_error: &QuickError) -> (String, String) {
    (
        "`\\include` used inside another `\\include`".to_string(),
        "`\\include` may only be called from the main document, never from a file that was \
         itself brought in with `\\include`. Change the inner one to `\\input` instead — \
         `\\input` has no such restriction and works from any file."
            .to_string(),
    )
}

/// The one edit the explanation already names: swap `\include` for `\input` on the line that
/// failed. Command-name-only, not context-dependent — the substitution is the same regardless of
/// which file is being included, unlike [`fix_fragile_command_in_moving_argument`], which needs
/// `context` to know *which* command to protect.
fn fix_include_cannot_be_nested(_error: &QuickError) -> Option<Fix> {
    // With the brace, so it cannot be read as the start of `\includegraphics`, `\includeonly` or
    // `\includepdf`, which also begin with `\include` (review finding R5.14).
    Some(Fix {
        description: "Change to \\input".to_string(),
        find: "\\include{".to_string(),
        replace: "\\input{".to_string(),
    })
}

fn explain_amsmath_erroneous_nesting(_error: &QuickError) -> (String, String) {
    (
        "One display-maths environment opened inside another".to_string(),
        "amsmath environments such as `align`, `gather` and `equation` cannot be nested inside \
         each other, or inside `$$...$$`/`\\[...\\]`. Close the outer one before opening a new \
         one, or use one of amsmath's own multi-line tools — `aligned`, `cases`, `split` — inside \
         a single environment instead of nesting two separate ones."
            .to_string(),
    )
}

/// No fix here, deliberately: "use `\arabic` instead" changes what the reader sees — a letter
/// reference becomes a number — which is exactly DESIGN.md §5.2's own disqualifying example
/// ("you probably meant a different command" does not qualify, only an edit that cannot be
/// wrong). Swapping the counter format is a real suggestion, offered as prose above, not a
/// button.
fn explain_counter_too_large(_error: &QuickError) -> (String, String) {
    (
        "A counter's value is too large for this format".to_string(),
        "`\\alph`/`\\Alph` can only represent 1 through 26 (there are only 26 letters), and \
         `\\roman`/`\\Roman` have a similar practical limit — the counter being printed here has \
         climbed past what the chosen format can show. Use `\\arabic` for this counter instead, \
         or check why it has reached such a large value."
            .to_string(),
    )
}

fn explain_display_math_wrong_delimiter(_error: &QuickError) -> (String, String) {
    (
        "Display maths opened and closed with different delimiters".to_string(),
        "This line opened display maths with `\\[` (or `$$`) and closed it with a single `$` \
         instead — TeX pairs `\\[` with `\\]`, and `$$` with `$$`; the two styles cannot mix. \
         Close with whichever delimiter opened it."
            .to_string(),
    )
}

/// Only offered when `context` makes the opener certain: TeX's message never says which
/// delimiter opened the formula, so a fix that assumed `\[` on a `$$`-opened display would be a
/// guess, not an edit that cannot be wrong. `context` is the line up to the error (S5.1), so
/// `\[` visible on its intact part, and a single trailing `$` rather than a `$$`, is real
/// evidence rather than an assumption — and when the line was long enough for TeX to truncate
/// `\[` away behind `...`, the evidence is gone and so is the fix.
fn fix_display_math_wrong_delimiter(error: &QuickError) -> Option<Fix> {
    let line = intact_tail(error.context.as_deref()?);
    if !line.contains("\\[") || !line.ends_with('$') || line.ends_with("$$") {
        return None;
    }
    Some(Fix {
        description: "Close with \\]".to_string(),
        find: line.to_string(),
        replace: format!("{}\\]", &line[..line.len() - 1]),
    })
}

fn explain_duplicate_documentclass(_error: &QuickError) -> (String, String) {
    (
        "`\\documentclass` appears twice".to_string(),
        "A document may only declare its class once, and TeX found a second `\\documentclass` \
         (or `\\documentstyle`). Delete the extra one — a common cause is pasting a second \
         preamble in by accident."
            .to_string(),
    )
}

/// Comments the duplicate line out rather than deleting it outright: reversible with one
/// keystroke, and it does not need the class name or options to be safe — unlike a literal
/// whole-line delete, whose exact argument text this crate never fully sees (`context` is
/// truncated at the `l.NN` split point, the same limitation [`fix_missing_dollar`]'s own doc
/// comment names for a different message shape). Handles `\documentstyle` too, since the
/// message names both as the same mistake.
fn fix_duplicate_documentclass(error: &QuickError) -> Option<Fix> {
    let context = intact_tail(error.context.as_deref()?).trim_end();
    // The last one on the line is the second class TeX objected to.
    let at = ["\\documentclass", "\\documentstyle"]
        .iter()
        .filter_map(|command| context.rfind(command))
        .max()?;
    let from_command = &context[at..];
    Some(Fix {
        description: "Comment out this line".to_string(),
        find: from_command.to_string(),
        replace: format!("% {from_command}"),
    })
}

fn explain_image_not_found(error: &QuickError) -> (String, String) {
    let name = single_quoted_name(&error.message).unwrap_or("that file");
    (
        format!("`{name}` could not be loaded as an image"),
        format!(
            "`\\includegraphics` asked for `{name}`, and `graphicx` could not find or read it. \
             Check the spelling and the path — it is resolved relative to the folder holding the \
             main file — and that the file is a format this engine can read (PDF, PNG or JPEG)."
        ),
    )
}

fn explain_verb_unterminated(_error: &QuickError) -> (String, String) {
    (
        "`\\verb` has no closing delimiter".to_string(),
        "`\\verb|...|` needs the same character on both sides, on the same line — TeX reached the \
         end of the line before finding the matching one. Add the closing delimiter, or use the \
         `verbatim` environment instead if the text needs to span multiple lines."
            .to_string(),
    )
}

/// The closing delimiter is whatever character followed `\verb` (or `\verb*`) — TeX's own
/// syntax, not a guess — so doubling it onto the end of the line is the one edit that can only
/// close the argument, never change what it contains. `find` is the line from `\verb` to its end
/// rather than a short token: there is no fixed substring to anchor on here, only "append at the
/// end", and [`fix_display_math_wrong_delimiter`] above uses the same end-of-line anchor for the
/// same reason. From `\verb`, not from the start of the context: `\verb` usually sits mid-sentence
/// (`invoked as \verb|tectonic ...`), and on a long line the start of the context is TeX's `...`
/// — the torture walk's chapter 15 found the first version of this fix anchored on that.
fn fix_verb_unterminated(error: &QuickError) -> Option<Fix> {
    let line = intact_tail(error.context.as_deref()?);
    let from_verb = &line[line.rfind("\\verb")?..];
    let after_verb = from_verb
        .strip_prefix("\\verb*")
        .or_else(|| from_verb.strip_prefix("\\verb"))?;
    let delimiter = after_verb.chars().next()?;
    Some(Fix {
        description: format!("Close with {delimiter}"),
        find: from_verb.to_string(),
        replace: format!("{from_verb}{delimiter}"),
    })
}

fn explain_preamble_only_command(error: &QuickError) -> (String, String) {
    match trailing_command(error.context.as_ref()) {
        Some(command) => (
            format!("{command} can only be used before `\\begin{{document}}`"),
            format!(
                "{command} only works in the preamble — the part of the file before \
                 `\\begin{{document}}` — and TeX reached it after the document had already \
                 begun. Move this line above `\\begin{{document}}`."
            ),
        ),
        None => (
            "This command can only be used in the preamble".to_string(),
            "TeX reached a command that only works before `\\begin{document}` — the part of the \
             file before it — after the document had already begun. Move it above \
             `\\begin{document}`."
                .to_string(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lost(log: &str) -> Vec<Diagnostic> {
        diagnostics(log)
            .into_iter()
            .filter(|d| d.rule == Some(LOST_LETTER))
            .collect()
    }

    #[test]
    fn reads_the_letter_from_its_code_in_either_spelling() {
        assert_eq!(
            read_lost_letter(r#"Missing character: There is no “ ("201C) in font ec-qtmr!"#),
            Some(LostLetter {
                letter: '“',
                font: "ec-qtmr".into()
            })
        );
        assert_eq!(
            read_lost_letter(
                "Missing character: There is no 中 (U+4E2D) in font [texgyretermes-regular.otf]/OT:script=latn;language=dflt;mapping=tex-text;!"
            )
            .map(|l| l.letter),
            Some('中')
        );
        assert_eq!(
            read_lost_letter(r#"Missing character: There is no ( ("28) in font cmr10!"#).map(|l| l.letter),
            Some('(')
        );
        assert_eq!(
            read_lost_letter("Missing character: There is no ” in font ec-qtmr!").map(|l| l.letter),
            Some('”')
        );
        assert_eq!(
            read_lost_letter("Missing character: There is no ab in font ec-qtmr!"),
            None
        );
        assert_eq!(read_lost_letter("Missing character: garbage"), None);
    }

    #[test]
    fn one_warning_per_letter_per_file_with_how_often() {
        let log = "(./main.tex\nMissing character: There is no “ (\"201C) in font ec-qtmr!\nMissing character: There is no “ (\"201C) in font ec-qtmr!\n(./chapters/two.tex\nMissing character: There is no “ (\"201C) in font ec-qtmr!\n)\nMissing character: There is no “ (\"201C) in font ec-qtmr!\n)\n";
        let found = lost(log);
        assert_eq!(found.len(), 2, "{found:#?}");
        assert_eq!(found[0].file.as_deref(), Some("./main.tex"));
        assert!(
            found[0].explanation.contains("3 times"),
            "{}",
            found[0].explanation
        );
        assert_eq!(found[1].file.as_deref(), Some("./chapters/two.tex"));
        assert!(found[1].explanation.contains("once"), "{}", found[1].explanation);
        assert_eq!(found[0].line, None);
        assert_eq!(found[0].severity, Severity::Warning);
    }

    #[test]
    fn says_once_and_twice() {
        let one = "(./main.tex\nMissing character: There is no ł (\"142) in font ec-qtmr!\n)\n";
        let two = "(./main.tex\nMissing character: There is no ł (\"142) in font ec-qtmr!\nMissing character: There is no ł (\"142) in font ec-qtmr!\n)\n";
        assert!(lost(one)[0].explanation.contains("left out of the PDF once."));
        assert!(lost(two)[0].explanation.contains("left out of the PDF twice."));
        assert_reads_like_a_sentence(&lost(one)[0]);
    }

    #[test]
    fn never_reports_nullfont() {
        assert!(
            lost("(./main.tex\nMissing character: There is no 5 (\"35) in font nullfont!\n)\n").is_empty()
        );
    }

    #[test]
    fn skips_what_the_table_of_contents_repeats() {
        let in_toc =
            "(./main.tex (./main.toc\nMissing character: There is no “ (\"201C) in font ec-qtmb!\n))\n";
        assert!(lost(in_toc).is_empty());
        let in_main = "(./main.tex (./main.toc\nMissing character: There is no “ (\"201C) in font ec-qtmb!\n)\nMissing character: There is no “ (\"201C) in font ec-qtmb!\n)\n";
        assert_eq!(lost(in_main).len(), 1);
    }

    #[test]
    fn a_loss_in_the_apps_generated_reference_list_says_so_too() {
        let log = "(./main.tex (./abstract-references.tex\nMissing character: There is no ł (\"142) in font ec-qtmr!\n))\n";
        let found = lost(log);
        assert!(
            found[0]
                .explanation
                .starts_with("The font has no ł, so it was left out of the list of references"),
            "{}",
            found[0].explanation
        );
    }

    #[test]
    fn a_reference_list_loss_says_so() {
        let log = "(./main.tex (./main.bbl\nMissing character: There is no ł (\"142) in font ec-qtmr!\n))\n";
        let found = lost(log);
        assert!(
            found[0]
                .explanation
                .starts_with("The font has no ł, so it was left out of the list of references"),
            "{}",
            found[0].explanation
        );
    }

    #[test]
    fn names_an_invisible_character_by_its_number() {
        let log = "(./main.tex\nMissing character: There is no \u{200B} (U+200B) in font ec-qtmr!\n)\n";
        assert_eq!(
            lost(log)[0].title,
            "An invisible character (U+200B) is missing from the PDF"
        );
    }

    #[test]
    fn the_letter_travels_with_the_warning_and_only_with_it() {
        let log = "(./main.tex\nMissing character: There is no “ (\"201C) in font ec-qtmr!\n)\n";
        let json = serde_json::to_value(&lost(log)[0]).unwrap();
        assert_eq!(json["letter"], "“");
        let other = Diagnostic {
            letter: None,
            ..lost(log)[0].clone()
        };
        assert!(serde_json::to_value(&other).unwrap().get("letter").is_none());
    }

    /// Run a log through the whole path and return the diagnostic the named rule produced.
    fn diagnostic_from(log: &str, rule_id: &str) -> Diagnostic {
        let found = diagnostics(log);
        found
            .into_iter()
            .find(|d| d.rule == Some(rule_id))
            .unwrap_or_else(|| panic!("no `{rule_id}` diagnostic in that log"))
    }

    /// Every explanation is shown to a person, so it must read like prose, not like a log line.
    fn assert_reads_like_a_sentence(diagnostic: &Diagnostic) {
        assert!(!diagnostic.title.is_empty(), "a diagnostic must have a title");
        assert!(
            diagnostic.explanation.ends_with('.'),
            "explanations are complete sentences: {:?}",
            diagnostic.explanation
        );
        assert!(
            diagnostic.explanation.split_whitespace().count() >= 12,
            "an explanation of a dozen words or fewer is a log line with punctuation: {:?}",
            diagnostic.explanation
        );
    }

    // Review finding R5.14. A fix's `find` is looked for on the diagnosed line, so one that is a bare
    // symbol or command is applied to the first one on the line, not to the one TeX stopped at. TeX's
    // context ends exactly at the culprit, so every fix anchors on the end of the context.
    #[test]
    fn the_underscore_fix_is_anchored_where_tex_stopped() {
        let log = "! Missing $ inserted.\n<inserted text> \n                $\nl.4 ...wn in Section~\\ref{sec_intro}, the value a_\n                                                  n grows.\n";
        let d = diagnostic_from(log, "missing-dollar");
        let fix = d.fix.expect("an underscore at the end of the context has a fix");
        let line = "As shown in Section~\\ref{sec_intro}, the value a_n grows.";
        assert_eq!(
            line.replacen(&fix.find, &fix.replace, 1),
            "As shown in Section~\\ref{sec_intro}, the value a\\_n grows.",
            "{fix:?}"
        );
        assert!(
            line.matches(&fix.find).count() == 1,
            "the anchor must be unique on the line: {fix:?}"
        );
    }

    #[test]
    fn the_symbol_named_is_the_one_tex_stopped_on_not_any_in_the_context() {
        // An underscore earlier on the line, and a caret as the culprit.
        let log = "! Missing $ inserted.\n<inserted text> \n                $\nl.4 See \\ref{sec_intro} then x^\n                       2 grows.\n";
        let d = diagnostic_from(log, "missing-dollar");
        assert_eq!(d.title, "^ used outside maths");
        assert!(d.fix.expect("a fix").replace.ends_with("\\^"));
    }

    #[test]
    fn a_missing_dollar_that_stops_on_something_else_names_no_symbol_and_offers_no_fix() {
        let log = "! Missing $ inserted.\n<inserted text> \n                $\nl.4 See \\ref{sec_intro} and \\alpha\n                  more.\n";
        let d = diagnostic_from(log, "missing-dollar");
        assert_eq!(d.title, "A maths symbol used outside maths");
        assert!(d.fix.is_none());
    }

    #[test]
    fn the_ampersand_fix_escapes_the_bare_one_not_an_escaped_one_earlier() {
        let log = "! Misplaced alignment tab character &.\nl.7 Tom \\& Jerry &\n                  Co.\n";
        let d = diagnostic_from(log, "misplaced-alignment-tab");
        let fix = d.fix.expect("a fix");
        let line = "Tom \\& Jerry & Co.";
        assert_eq!(
            line.replacen(&fix.find, &fix.replace, 1),
            "Tom \\& Jerry \\& Co.",
            "{fix:?}"
        );
    }

    #[test]
    fn the_unit_fix_adds_pt_to_the_argument_tex_stopped_at() {
        let log = "! Illegal unit of measure (pt inserted).\n<to be read again> \n                   \\relax \nl.9 \\textbf{1} then \\vspace{1}\n              \n";
        let d = diagnostic_from(log, "illegal-unit-of-measure");
        let fix = d.fix.expect("a fix");
        let line = "\\textbf{1} then \\vspace{1}";
        assert_eq!(
            line.replacen(&fix.find, &fix.replace, 1),
            "\\textbf{1} then \\vspace{1pt}",
            "{fix:?}"
        );
    }

    #[test]
    fn the_nested_include_fix_cannot_match_includegraphics() {
        let log = "! LaTeX Error: \\include cannot be nested.\n\nSee the LaTeX manual or LaTeX Companion for explanation.\nType  H <return>  for immediate help.\n ...                                              \nl.3 \\include{b}\n";
        let d = diagnostic_from(log, "include-cannot-be-nested");
        let fix = d.fix.expect("a fix");
        assert!(!"\\includegraphics{a}".contains(&fix.find), "{fix:?}");
        assert!("\\include{b}".contains(&fix.find), "{fix:?}");
    }

    #[test]
    fn rule_1_undefined_control_sequence_names_the_command() {
        let log = "! Undefined control sequence.\nl.12 \\textbold\n              {Introduction}\n";
        let d = diagnostic_from(log, "undefined-control-sequence");
        assert_eq!(d.title, "\\textbold is not a command TeX knows");
        assert_eq!(d.line, Some(12));
        assert_eq!(d.severity, Severity::Error);
        assert!(d.explanation.contains("\\usepackage"), "{}", d.explanation);
        assert_reads_like_a_sentence(&d);
    }

    #[test]
    fn rule_1_survives_a_log_with_no_usable_context() {
        let log = "! Undefined control sequence.\n";
        let d = diagnostic_from(log, "undefined-control-sequence");
        assert_eq!(d.title, "An unknown command");
        assert_eq!(d.line, None);
        assert_reads_like_a_sentence(&d);
    }

    #[test]
    fn rule_2_missing_dollar_names_the_underscore_the_author_typed() {
        // The case from DESIGN.md §5.2, whose whole point is that TeX's own message names a `$`
        // the author never typed.
        let log = "! Missing $ inserted.\n<inserted text>\n                $\nl.87 The sample size n_\n";
        let d = diagnostic_from(log, "missing-dollar");
        assert_eq!(d.title, "_ used outside maths");
        assert_eq!(d.line, Some(87));
        assert!(d.explanation.contains("subscript"), "{}", d.explanation);
        assert!(
            !d.explanation.contains("Missing $"),
            "must not parrot TeX: {}",
            d.explanation
        );
        assert_reads_like_a_sentence(&d);
    }

    #[test]
    fn rule_2_recognises_a_superscript_too() {
        let log = "! Missing $ inserted.\nl.9 the 3^\n";
        let d = diagnostic_from(log, "missing-dollar");
        assert_eq!(d.title, "^ used outside maths");
        assert!(d.explanation.contains("superscript"), "{}", d.explanation);
    }

    #[test]
    fn rule_2_offers_the_escape_fix_for_an_underscore() {
        let log = "! Missing $ inserted.\nl.87 The sample size n_\n";
        let d = diagnostic_from(log, "missing-dollar");
        let fix = d.fix.expect("an underscore has an unambiguous escape fix");
        assert_eq!(fix.description, "Escape as \\_");
        // Anchored on the words before it, so it finds *this* underscore on the line (R5.14).
        assert_eq!(fix.find, "The sample size n_");
        assert_eq!(fix.replace, "The sample size n\\_");
    }

    #[test]
    fn rule_2_offers_the_escape_fix_for_a_superscript_too() {
        let log = "! Missing $ inserted.\nl.9 the 3^\n";
        let d = diagnostic_from(log, "missing-dollar");
        let fix = d.fix.expect("a superscript has an unambiguous escape fix too");
        assert_eq!(fix.find, "the 3^");
        assert_eq!(fix.replace, "the 3\\^");
    }

    #[test]
    fn rule_2_offers_no_fix_when_neither_symbol_is_recognised() {
        // The same case `explain_missing_dollar` falls back to its generic wording for: no `_`
        // or `^` in the context line, so there is no symbol to escape.
        let log = "! Missing $ inserted.\nl.3 something else entirely\n";
        let d = diagnostic_from(log, "missing-dollar");
        assert_eq!(d.fix, None);
    }

    #[test]
    fn only_eight_rules_offer_a_fix_in_this_catalog() {
        // DESIGN.md §5.2's own rule: a fix may only be automatic when the correction cannot be
        // wrong. S6.2 went looking for candidates among the other twenty-eight and tested each
        // one rather than assuming — every entry below names the specific reason it disqualifies,
        // the same "test it, don't guess it" discipline S6.1's own closing note already used for
        // rejected rule candidates.
        for (log, rule_id) in [
            // Two candidate fixes (a typo, or a missing \usepackage), not one — DESIGN.md's own
            // disqualifying example.
            ("! Undefined control sequence.\nl.12 \\textbold\n", "undefined-control-sequence"),
            // No known position for the missing brace.
            ("! Missing } inserted.\nl.5 x\n", "unbalanced-braces"),
            // Needs a real file on disk this crate never reads or creates.
            ("! LaTeX Error: File `nosuch.sty' not found.\n", "file-not-found"),
            // Needs a real label this crate cannot invent.
            ("LaTeX Warning: Reference `x' on page 1 undefined on input line 1.\n", "undefined-reference"),
            // Needs a real key this crate cannot invent.
            ("LaTeX Warning: Citation `x' on page 1 undefined on input line 1.\n", "undefined-citation"),
            // The explanation itself names two different valid fixes — "either the missing
            // \end{itemize} is missing before this point, or this \end{enumerate} should read
            // \end{itemize}" — genuinely ambiguous, not merely undecided.
            (
                "! LaTeX Error: \\begin{itemize} on input line 3 ended by \\end{enumerate}.\nl.5 \\end{enumerate}\n",
                "mismatched-environment",
            ),
            // `x_1_2` does not say whether the grouping should be `x_{1_2}`, `x_{1,2}` or
            // `x_{12}` — three different real edits, not one.
            ("! Double subscript.\nl.3 x_1_2\n", "double-subscript"),
            // Rename the command, or use \renewcommand — two different fixes for two different
            // intentions this crate cannot tell apart.
            ("! LaTeX Error: Command \\maketitle already defined.\n", "command-already-defined"),
            // DESIGN.md's own disqualifying example, verbatim: "use \arabic instead" changes what
            // the reader sees. See this rule's own explain_counter_too_large doc comment.
            ("! LaTeX Error: Counter too large.\n", "counter-too-large"),
        ] {
            let d = diagnostic_from(log, rule_id);
            assert_eq!(d.fix, None, "{rule_id} should not offer a fix");
        }
    }

    #[test]
    fn rule_3_unbalanced_braces_covers_the_wordings_tex_actually_uses() {
        for message in [
            "! Missing } inserted.",
            "! Too many }'s.",
            "! File ended while scanning use of \\emph .",
            "! Paragraph ended before \\textbf was complete.",
        ] {
            let log = format!("{message}\nl.5 x\n");
            let d = diagnostic_from(&log, "unbalanced-braces");
            assert_reads_like_a_sentence(&d);
        }
    }

    #[test]
    fn rule_3_tells_the_two_directions_apart() {
        let too_many = diagnostic_from("! Too many }'s.\nl.5 x\n", "unbalanced-braces");
        let unclosed = diagnostic_from("! Missing } inserted.\nl.5 x\n", "unbalanced-braces");
        assert_ne!(
            too_many.title, unclosed.title,
            "a stray closing brace is not the same mistake as an unclosed one"
        );
    }

    #[test]
    fn rule_4_file_not_found_quotes_the_name_and_explains_on_demand_fetching() {
        let log = "! LaTeX Error: File `nosuch.sty' not found.\n";
        let d = diagnostic_from(log, "file-not-found");
        assert_eq!(d.title, "`nosuch.sty` could not be found");
        assert!(
            d.explanation.contains("downloads packages on demand"),
            "{}",
            d.explanation
        );
        assert_reads_like_a_sentence(&d);
    }

    /// The five rules, each against a log a real Tectonic 0.17.0 run produced. Hand-written log
    /// excerpts are a test of the matcher against my idea of TeX; these are a test against TeX.
    /// Three of the rules above were wrong until these fixtures were captured.
    mod captured_from_a_real_engine {
        use super::*;

        #[test]
        fn undefined_control_sequence() {
            let log = include_str!("../fixtures/undefined-control-sequence/main.log");
            let d = diagnostic_from(log, "undefined-control-sequence");
            assert_eq!(d.title, "\\textbold is not a command TeX knows");
            assert_eq!(d.line, Some(4));
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn missing_dollar() {
            // Captured in S1.11; its `l.5` context is wrapped at 79 columns and truncated with a
            // leading `...`, and the rule must still name the underscore.
            let log = include_str!("../fixtures/broken-underscore/main.log");
            let d = diagnostic_from(log, "missing-dollar");
            assert_eq!(d.title, "_ used outside maths");
            assert_eq!(d.line, Some(5));
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn unbalanced_braces() {
            // XeTeX prints `Runaway argument?` with no `!` and only then the real error, which
            // carries no `l.NN` marker at all — hence no line number, and hence an explanation
            // that leans on the command name instead of pretending to know where to look.
            let log = include_str!("../fixtures/unbalanced-braces/main.log");
            let d = diagnostic_from(log, "unbalanced-braces");
            assert_eq!(d.title, "\\emph is missing its closing brace");
            assert_eq!(d.line, None);
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn file_not_found() {
            // Tectonic doubles the bang on this one: `! ! LaTeX Error: File ... not found..`
            let log = include_str!("../fixtures/missing-package/main.log");
            let d = diagnostic_from(log, "file-not-found");
            assert_eq!(d.title, "`nosuchpackage.sty` could not be found");
            assert!(
                d.explanation.contains("downloads packages on demand"),
                "{}",
                d.explanation
            );
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn undefined_reference_and_citation() {
            let log = include_str!("../fixtures/undefined-reference/main.log");
            let reference = diagnostic_from(log, "undefined-reference");
            assert_eq!(reference.title, "`fig:setup` is referenced but never defined");
            assert_eq!(reference.line, Some(4));

            let citation = diagnostic_from(log, "undefined-citation");
            assert_eq!(citation.title, "`knuth1984` is cited but not in the bibliography");
            assert_eq!(citation.line, Some(4));

            // This log also holds `There were undefined references.` and an `Empty
            // 'thebibliography' environment` warning. Neither is a thing the author can act on
            // separately, and repeating the same problem three times is noise.
            assert_eq!(diagnostics(log).len(), 2, "{:#?}", diagnostics(log));
        }
    }

    /// S6.1: rules 7–15, each against a fixture captured from a real Tectonic 0.17.0 run the same
    /// way as the six rules above — `fixtures/README.md` names what each document does to trigger
    /// its error.
    mod s6_1_captured_from_a_real_engine {
        use super::*;

        #[test]
        fn misplaced_alignment_tab() {
            let log = include_str!("../fixtures/misplaced-alignment-tab/main.log");
            let d = diagnostic_from(log, "misplaced-alignment-tab");
            assert_eq!(d.line, Some(3));
            assert_eq!(
                d.fix,
                Some(Fix {
                    description: "Escape as \\&".to_string(),
                    find: "Salt &".to_string(),
                    replace: "Salt \\&".to_string(),
                })
            );
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn extra_alignment_tab() {
            let log = include_str!("../fixtures/extra-alignment-tab/main.log");
            let d = diagnostic_from(log, "extra-alignment-tab");
            assert_eq!(d.line, Some(4));
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn undefined_environment() {
            let log = include_str!("../fixtures/undefined-environment/main.log");
            let d = diagnostic_from(log, "undefined-environment");
            assert_eq!(d.title, "`nosuchenv` is not an environment TeX knows");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn mismatched_environment_names_the_opener_and_the_closer() {
            let log = include_str!("../fixtures/mismatched-environment/main.log");
            let d = diagnostic_from(log, "mismatched-environment");
            assert_eq!(d.title, "`itemize` was closed with `\\end{enumerate}`");
            // The `l.NN` marker points at the mismatched `\end`, not the `\begin` that opened it —
            // the explanation names both, since only one of the two is where the marker landed.
            assert_eq!(d.line, Some(5));
            assert!(d.explanation.contains("line 3"), "{}", d.explanation);
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn missing_begin_document() {
            let log = include_str!("../fixtures/missing-begin-document/main.log");
            let d = diagnostic_from(log, "missing-begin-document");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn illegal_unit_of_measure() {
            let log = include_str!("../fixtures/illegal-unit-of-measure/main.log");
            let d = diagnostic_from(log, "illegal-unit-of-measure");
            assert_eq!(
                d.fix,
                Some(Fix {
                    description: "Add pt".to_string(),
                    find: "\\vspace{1}".to_string(),
                    replace: "\\vspace{1pt}".to_string(),
                })
            );
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn illegal_unit_of_measure_declines_when_the_argument_already_has_letters_in_it() {
            // A misspelled unit (`\vspace{1xy}`) is a different, ambiguous mistake — this crate
            // cannot know whether `xy` should become `pt`, `cm`, or something else.
            let log = "! Illegal unit of measure (pt inserted).\nl.3 \\vspace{1xy}\n";
            let d = diagnostic_from(log, "illegal-unit-of-measure");
            assert_eq!(d.fix, None);
        }

        #[test]
        fn missing_number_treated_as_zero() {
            let log = include_str!("../fixtures/missing-number-treated-as-zero/main.log");
            let d = diagnostic_from(log, "missing-number");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn double_subscript_and_superscript_are_told_apart() {
            let subscript = diagnostic_from(
                include_str!("../fixtures/double-subscript/main.log"),
                "double-subscript",
            );
            assert!(subscript.explanation.contains('_'), "{}", subscript.explanation);
            let superscript = diagnostic_from(
                include_str!("../fixtures/double-superscript/main.log"),
                "double-superscript",
            );
            assert!(
                superscript.explanation.contains('^'),
                "{}",
                superscript.explanation
            );
            assert_ne!(subscript.explanation, superscript.explanation);
        }

        #[test]
        fn pgfkeys_unknown_key_names_the_tikz_option() {
            let log = include_str!("../fixtures/tikz-unknown-key/main.log");
            let d = diagnostic_from(log, "pgfkeys-unknown-key");
            assert_eq!(d.title, "`/tikz/nosuchoption` is not a tikz/pgf option TeX knows");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn unknown_key_value_option_does_not_claim_it_is_hyperrefs_fault_specifically() {
            // The real message comes from `kvsetkeys`, the shared parser `\hypersetup` and other
            // packages' own option handling both use — it never names hyperref itself, so neither
            // should the explanation.
            let log = include_str!("../fixtures/hyperref-unknown-key/main.log");
            let d = diagnostic_from(log, "unknown-key-value-option");
            assert_eq!(d.title, "`nosuchoption` is not an option TeX knows");
            assert!(d.explanation.contains("hypersetup"), "{}", d.explanation);
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn babel_unknown_language() {
            let log = include_str!("../fixtures/babel-unknown-language/main.log");
            let d = diagnostic_from(log, "babel-unknown-language");
            assert_eq!(d.title, "`nosuchlanguage` is not a language babel knows");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn undefined_color() {
            let log = include_str!("../fixtures/undefined-color/main.log");
            let d = diagnostic_from(log, "undefined-color");
            assert_eq!(d.title, "`nosuchcolor` is not a colour xcolor knows");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn font_not_found() {
            let log = include_str!("../fixtures/font-not-found/main.log");
            let d = diagnostic_from(log, "font-not-found");
            assert_eq!(
                d.title,
                "`ThisFontDoesNotExistAnywhere` is not a font this engine can find"
            );
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn overfull_and_underfull_boxes_are_warnings_not_errors() {
            let overfull =
                diagnostic_from(include_str!("../fixtures/overfull-hbox/main.log"), "overfull-box");
            assert_eq!(overfull.severity, Severity::Warning);
            assert_eq!(overfull.line, Some(3));
            assert_reads_like_a_sentence(&overfull);

            // This capture holds both directions from one real log: a fixed-width `\hbox` around
            // a single character is underfull itself, and also overfull once TeX tries to typeset
            // the rest of the paragraph around it.
            let log = include_str!("../fixtures/underfull-hbox/main.log");
            let underfull = diagnostic_from(log, "underfull-box");
            assert_eq!(underfull.severity, Severity::Warning);
            assert_eq!(underfull.line, Some(3));
            assert_reads_like_a_sentence(&underfull);
            assert_eq!(diagnostics(log).len(), 2, "{:#?}", diagnostics(log));
        }

        #[test]
        fn command_already_defined_names_the_command() {
            let log = include_str!("../fixtures/command-already-defined/main.log");
            let d = diagnostic_from(log, "command-already-defined");
            assert_eq!(d.title, "\\maketitle is already defined");
            assert!(d.explanation.contains("\\renewcommand"), "{}", d.explanation);
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn missing_item() {
            let log = include_str!("../fixtures/missing-item/main.log");
            let d = diagnostic_from(log, "missing-item");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn invalid_column_type() {
            let log = include_str!("../fixtures/invalid-column-type/main.log");
            let d = diagnostic_from(log, "invalid-column-type");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn caption_outside_float() {
            let log = include_str!("../fixtures/caption-outside-float/main.log");
            let d = diagnostic_from(log, "caption-outside-float");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn fragile_command_in_moving_argument_names_the_footnote_not_the_internal_sect_command() {
            // The real message says `\@sect`, LaTeX's own internal sectioning command — never
            // typed by the author, and not what `trailing_command`'s `l.NN` context read finds.
            let log = include_str!("../fixtures/footnote-in-moving-arg/main.log");
            let d = diagnostic_from(log, "fragile-command-in-moving-argument");
            assert_eq!(d.title, "\\footnote cannot be used here directly");
            assert!(!d.explanation.contains("@sect"), "{}", d.explanation);
            assert!(d.explanation.contains("\\protect\\footnote"), "{}", d.explanation);
            assert_eq!(
                d.fix,
                Some(Fix {
                    description: "Add \\protect before \\footnote".to_string(),
                    find: "\\footnote{a note}}".to_string(),
                    replace: "\\protect\\footnote{a note}}".to_string(),
                })
            );
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn line_end_with_nothing_before_it() {
            let log = include_str!("../fixtures/no-line-to-end/main.log");
            let d = diagnostic_from(log, "line-end-with-nothing-before-it");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn include_cannot_be_nested_resolves_to_the_file_it_actually_happened_in() {
            // main.tex includes outer.tex, which tries to \include inner.tex — the error fires
            // while outer.tex is open, before inner.tex ever opens, so `file` should name the
            // middle file, not main.tex or inner.tex.
            let log = include_str!("../fixtures/include-nested/main.log");
            let d = diagnostic_from(log, "include-cannot-be-nested");
            assert_eq!(d.file.as_deref(), Some("outer.tex"));
            assert_eq!(
                d.fix,
                Some(Fix {
                    description: "Change to \\input".to_string(),
                    find: "\\include{".to_string(),
                    replace: "\\input{".to_string(),
                })
            );
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn amsmath_erroneous_nesting() {
            let log = include_str!("../fixtures/amsmath-erroneous-nesting/main.log");
            let d = diagnostic_from(log, "amsmath-erroneous-nesting");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn counter_too_large() {
            let log = include_str!("../fixtures/counter-too-large/main.log");
            let d = diagnostic_from(log, "counter-too-large");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn display_math_wrong_delimiter() {
            let log = include_str!("../fixtures/bad-math-delimiter/main.log");
            let d = diagnostic_from(log, "display-math-wrong-delimiter");
            assert_eq!(
                d.fix,
                Some(Fix {
                    description: "Close with \\]".to_string(),
                    find: "\\[ x = 1 $".to_string(),
                    replace: "\\[ x = 1 \\]".to_string(),
                })
            );
            assert_reads_like_a_sentence(&d);
        }

        /// Same shape as `verb_unterminated_anchors_on_the_intact_tail_of_a_truncated_context`:
        /// the `...` TeX prints for a long line is not part of the source and must not be in
        /// `find`. When `\[` itself is behind the dots the opener is no longer certain, so no fix.
        // The real log from the torture walk: the line that opens chapter 14 is exactly 79
        // characters wide, so the error under it used to be read as its continuation and lost,
        // leaving "The build failed" with no card at all.
        #[test]
        fn an_error_straight_after_a_full_width_file_line_is_still_found_in_that_file() {
            let opener = ") (sections/13-caption-outside-float) (sections/14-display-math-wrong-delimiter";
            assert_eq!(opener.chars().count(), 79);
            let log = format!(
                "{opener}\n! Display math should end with $$.\n<to be read again> \n                    \nl.4 \\[ t_{{95}} < 2 $\n                    \nOutput written on main.xdv (1 page, 2376 bytes).\n"
            );
            let found = diagnostics(&log);
            assert_eq!(found.len(), 1, "{found:?}");
            assert_eq!(found[0].line, Some(4));
            assert_eq!(
                found[0].file.as_deref(),
                Some("sections/14-display-math-wrong-delimiter")
            );
        }

        #[test]
        fn display_math_wrong_delimiter_anchors_on_the_intact_tail_of_a_truncated_context() {
            let with_opener = "! Display math should end with $$.\n\
                               <to be read again> \n   \\par \n\
                               l.4 ...ntences before the formula \\[ t_{95} < 2 $\n\
                                                                             \n";
            let d = diagnostic_from(with_opener, "display-math-wrong-delimiter");
            assert_eq!(
                d.fix.map(|f| f.find),
                Some("ntences before the formula \\[ t_{95} < 2 $".to_string())
            );

            let opener_cut_off = with_opener.replace(
                "...ntences before the formula \\[",
                "...before the formula, no opener visible,",
            );
            let d = diagnostic_from(&opener_cut_off, "display-math-wrong-delimiter");
            assert_eq!(d.fix, None);
        }

        #[test]
        fn display_math_wrong_delimiter_declines_when_the_opener_is_not_certain() {
            // The message never says which delimiter opened the formula; without a visible `\[`
            // on the same line, guessing one would risk turning a `$$`-opened display into a
            // mismatched one instead of a matched one.
            let log = "! Display math should end with $$.\nl.3 x = 1 $\n";
            let d = diagnostic_from(log, "display-math-wrong-delimiter");
            assert_eq!(d.fix, None);
        }

        #[test]
        fn duplicate_documentclass() {
            let log = include_str!("../fixtures/two-documentclass/main.log");
            let d = diagnostic_from(log, "duplicate-documentclass");
            assert_eq!(
                d.fix,
                Some(Fix {
                    description: "Comment out this line".to_string(),
                    find: "\\documentclass{".to_string(),
                    replace: "% \\documentclass{".to_string(),
                })
            );
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn image_not_found_names_the_file() {
            let log = include_str!("../fixtures/graphicx-not-found/main.log");
            let d = diagnostic_from(log, "image-not-found");
            assert_eq!(d.title, "`nosuchimage.png` could not be loaded as an image");
            assert_reads_like_a_sentence(&d);
        }

        #[test]
        fn verb_unterminated() {
            let log = include_str!("../fixtures/verb-end-of-line/main.log");
            let d = diagnostic_from(log, "verb-unterminated");
            assert_eq!(
                d.fix,
                Some(Fix {
                    description: "Close with |".to_string(),
                    find: "\\verb|unterminated".to_string(),
                    replace: "\\verb|unterminated|".to_string(),
                })
            );
            assert_reads_like_a_sentence(&d);
        }

        /// The torture walk's chapter 15 (S6.4): `\verb` mid-sentence on a line long enough for
        /// TeX to print only its tail, behind `...`. The first version of this fix anchored on
        /// the whole context, dots included, and so found nothing to close.
        #[test]
        fn verb_unterminated_anchors_on_the_intact_tail_of_a_truncated_context() {
            let log = "! LaTeX Error: \\verb ended by end of line.\n\n\
                       See the LaTeX manual or LaTeX Companion for explanation.\n\
                       Type  H <return>  for immediate help.\n ...                                              \n\
                       \nl.3 ...oked as \\verb|tectonic --keep-logs main.tex\n\
                                                                       \n";
            let d = diagnostic_from(log, "verb-unterminated");
            assert_eq!(
                d.fix,
                Some(Fix {
                    description: "Close with |".to_string(),
                    find: "\\verb|tectonic --keep-logs main.tex".to_string(),
                    replace: "\\verb|tectonic --keep-logs main.tex|".to_string(),
                })
            );
        }

        #[test]
        fn preamble_only_command_names_usepackage_not_a_generic_placeholder() {
            let log = include_str!("../fixtures/package-after-begin-document/main.log");
            let d = diagnostic_from(log, "preamble-only-command");
            assert!(d.title.contains("\\usepackage"), "{}", d.title);
            assert_reads_like_a_sentence(&d);
        }
    }

    // Review finding R5.15. The advice depended on an engine the rule cannot see: "downloads packages on
    // demand" is true of the bundled Tectonic and false of a system TeX, and a missing class was sent
    // through the "document includes" branch.
    #[test]
    fn rule_4_a_missing_package_says_what_happens_with_each_kind_of_engine() {
        let log = "! LaTeX Error: File `nosuch.sty' not found.\n";
        let d = diagnostic_from(log, "file-not-found");
        assert!(
            d.explanation
                .contains("bundled engine downloads packages on demand"),
            "{}",
            d.explanation
        );
        assert!(d.explanation.contains("tlmgr install"), "{}", d.explanation);
        assert!(
            !d.explanation.contains("an engine like Tectonic"),
            "{}",
            d.explanation
        );
    }

    #[test]
    fn rule_4_a_missing_class_is_a_class_not_an_included_file() {
        let log = "! LaTeX Error: File `journal.cls' not found.\n";
        let d = diagnostic_from(log, "file-not-found");
        assert_eq!(d.title, "`journal.cls` could not be found");
        assert!(d.explanation.contains("\\documentclass"), "{}", d.explanation);
        assert!(
            d.explanation.contains("next to your main file"),
            "{}",
            d.explanation
        );
        assert!(!d.explanation.contains("includes"), "{}", d.explanation);
        assert_reads_like_a_sentence(&d);
    }

    #[test]
    fn rule_4_treats_a_missing_chapter_differently_from_a_missing_package() {
        let log = "! LaTeX Error: File `chapters/intro.tex' not found.\n";
        let d = diagnostic_from(log, "file-not-found");
        assert!(
            d.explanation.contains("relative to the folder"),
            "{}",
            d.explanation
        );
        assert!(
            !d.explanation.contains("package"),
            "a .tex include is not a package: {}",
            d.explanation
        );
    }

    #[test]
    fn rule_5_undefined_reference_is_a_warning_with_its_own_line_number() {
        let log = "LaTeX Warning: Reference `fig:setup' on page 3 undefined on input line 42.\n";
        let d = diagnostic_from(log, "undefined-reference");
        assert_eq!(d.title, "`fig:setup` is referenced but never defined");
        assert_eq!(d.line, Some(42));
        assert_eq!(d.severity, Severity::Warning);
        assert!(
            d.explanation.contains("??"),
            "say what the author will see in the PDF: {}",
            d.explanation
        );
        assert_reads_like_a_sentence(&d);
    }

    #[test]
    fn rule_5_undefined_citation_points_at_the_bib_file() {
        let log = "LaTeX Warning: Citation `knuth1984' on page 1 undefined on input line 7.\n";
        let d = diagnostic_from(log, "undefined-citation");
        assert_eq!(d.title, "`knuth1984` is cited but not in the bibliography");
        assert_eq!(d.severity, Severity::Warning);
        assert!(d.explanation.contains("addbibresource"), "{}", d.explanation);
    }

    #[test]
    fn other_latex_warnings_are_not_swept_up() {
        let log = "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.\n\
                   LaTeX Font Warning: Font shape `OT1/cmr/bx/sc' undefined on input line 5.\n";
        assert!(
            diagnostics(log).is_empty(),
            "only undefined refs and cites, for now"
        );
    }

    #[test]
    fn an_unmatched_error_still_reaches_the_author() {
        let log = "! Dimension too large.\nl.30 \\hspace{99999pt}\n";
        let found = diagnostics(log);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].rule, None);
        assert_eq!(found[0].line, Some(30));
        // Never silently dropped, and never presented as if we understood it.
        assert!(
            found[0].explanation.contains("Dimension too large"),
            "{}",
            found[0].explanation
        );
        assert!(
            found[0].explanation.contains("no explanation for this one yet"),
            "{}",
            found[0].explanation
        );
    }

    #[test]
    fn errors_and_warnings_from_one_log_come_back_together() {
        let log = "! Undefined control sequence.\nl.12 \\textbold\n\
                   LaTeX Warning: Citation `smith2020' on page 1 undefined on input line 30.\n";
        let found = diagnostics(log);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].severity, Severity::Error);
        assert_eq!(found[1].severity, Severity::Warning);
    }

    /// S5.6: `diagnostics` now resolves `file` for real, on the fixture built for exactly this —
    /// three files deep, with an unrecognised extensionless wrapper (`outer`) in the middle that
    /// must not stop resolution of the real file nested inside it. `resolver.rs`'s own test
    /// already proved `file_at` gets this right at the `open_files` layer; this proves it survives
    /// all the way through the rule catalog to a `Diagnostic`.
    #[test]
    fn a_diagnostic_three_files_deep_resolves_to_its_own_file_not_a_wrapper_or_the_root() {
        let log = include_str!("../fixtures/nested-include/main.log");
        let d = diagnostic_from(log, "undefined-control-sequence");
        assert_eq!(d.file.as_deref(), Some("chapters/inner"));
    }

    /// The documented limit, not a bug: a diagnostic inside a bare extensionless `\input` resolves
    /// to its *parent* file, because nothing in the log's own text distinguishes `(plainchapter`
    /// from an incidental parenthetical (`resolver.rs`'s own module doc). The real
    /// `bare-input-no-extension` fixture captures the shape but not an error inside it, so this
    /// combines two real captured shapes — a bare extensionless open and a real error message —
    /// into one hand-built log, the same way several rules above already do for a case no single
    /// real capture exercises in full.
    #[test]
    fn a_diagnostic_inside_a_bare_extensionless_input_resolves_to_its_parent() {
        let log = "(main.tex\n(plainchapter\n! Undefined control sequence.\nl.1 \\undefinedcmd\n)\n)\n";
        let d = diagnostic_from(log, "undefined-control-sequence");
        assert_eq!(d.file.as_deref(), Some("main.tex"));
    }

    /// A log with no file ever open at the point a diagnostic fires — the real shape
    /// `emergency-stop`'s fixture captures (every open file closes cleanly before the fatal
    /// error prints) — must not panic and must report `file: None` rather than guess.
    #[test]
    fn a_diagnostic_with_nothing_open_on_the_stack_reports_no_file_rather_than_guessing() {
        let log = include_str!("../fixtures/emergency-stop/main.log");
        let found = diagnostics(log);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].file, None);
        assert_eq!(found[0].open_files, Vec::<String>::new());
    }

    /// E1 (design interview, 2 Oct 2026). `file` is only the innermost entry of the resolver's
    /// stack, which is a package's own file whenever the package raised the error — and a package
    /// file is not one the author can open. The whole stack goes out so that the caller, which
    /// holds the include graph, can pick the innermost file the project actually has.
    #[test]
    fn a_diagnostic_carries_every_file_that_was_open_outermost_first() {
        let log = "(main.tex\n(chapters/a.tex\n(pkg.sty\n! Undefined control sequence.\nl.1 \\x\n";
        let d = diagnostic_from(log, "undefined-control-sequence");
        assert_eq!(
            d.open_files,
            vec![
                "main.tex".to_string(),
                "chapters/a.tex".to_string(),
                "pkg.sty".to_string()
            ]
        );
        assert_eq!(
            d.file.as_deref(),
            Some("pkg.sty"),
            "`file` stays the innermost entry"
        );
    }

    /// The real capture that prompted E1: babel raises the error from inside `babel.sty`, so
    /// `file` is the package, and `main.tex` is the only file in the stack the author owns.
    #[test]
    fn a_package_error_keeps_the_authors_file_underneath_the_package_in_the_stack() {
        let log = include_str!("../fixtures/babel-unknown-language/main.log");
        let d = diagnostic_from(log, "babel-unknown-language");
        assert_eq!(d.file.as_deref(), Some("babel.sty"));
        assert_eq!(d.open_files.first().map(String::as_str), Some("main.tex"));
        assert_eq!(d.open_files.last().map(String::as_str), Some("babel.sty"));
    }

    /// A warning is placed by the same stack as an error, and its diagnostics carry it too.
    #[test]
    fn a_warning_carries_the_open_files_too() {
        let log =
            "(main.tex\n(chapters/a.tex\nLaTeX Warning: Citation `k' on page 1 undefined on input line 3.\n";
        let found = diagnostics(log);
        assert_eq!(
            found[0].open_files,
            vec!["main.tex".to_string(), "chapters/a.tex".to_string()]
        );
    }
}
