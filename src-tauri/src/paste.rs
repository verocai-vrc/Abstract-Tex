//! Paste-to-cite (S7.6, DESIGN.md §5.4: "the entry appears, deduplicated"): what happens once a
//! pasted string has been identified (`texbib::acquire::identify`) and its entry fetched
//! (`texbib::acquire::{doi, arxiv, isbn}`) — deciding whether it is already in the project's
//! bibliography, and if not, where and how it is written.
//!
//! Split from `commands.rs` the way `synctex.rs` is: this module holds everything that can be
//! tested without a network request or a real file — dedup and key generation take the already-
//! fetched [`texbib::Entry`] and the project's own [`crate::bibliography::BibliographyIndex`] as
//! plain data. Only the fetch itself (a real HTTP request) and the actual disk write are the
//! command's job, because pulling either into a unit test would mean faking a transport or a
//! filesystem this module has no reason to know about.

use texbib::Entry;

use crate::bibliography::{BibOrigin, BibliographyIndex, EntrySummary};

/// What pasting a recognised identifier resolves to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PasteOutcome {
    /// The identifier (or, failing that, the normalised title and year) already matches an entry
    /// in the index. Nothing is written; the existing key is what gets cited.
    Existing { key: String },
    /// No match. `bib_file` is the project-relative path of the `.bib` the entry should be
    /// appended to — the first one the index lists that is on disk and inside the project (the
    /// document's own, before any linked export), matching S7.2's own "first `.bib` file"
    /// convention nothing else in this codebase has needed until now. `keys_in_use` is every key
    /// already in the index, for [`render_new_entry`] to generate a unique one against once the
    /// caller has read `bib_file`'s current text.
    New {
        bib_file: String,
        keys_in_use: Vec<String>,
    },
    /// No match, and no `.bib` the document names or links, and the caller asked for one to be made
    /// (S18.13: the toolbar's Cite in a document with no bibliography yet). `bib_file` is
    /// `references.bib`, at the top of the project; [`add_to_file_made_for_it`] makes it, or adds to it
    /// when a file of that name is already there.
    NewFile { bib_file: String },
}

/// The file a document's first reference goes in, when there is no bibliography yet.
pub const FIRST_BIB_FILE: &str = "references.bib";

/// A pasted identifier resolved to nothing this app can act on: no `.bib` file to append to
/// (a document with none is not wrong, just not ready for this feature yet), or the resolved
/// title/year could not be told apart from every entry already in the file.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PasteError {
    /// The document names no `.bib` file at all — nowhere to put a new entry. A future loop
    /// could offer to create one; today the author is told plainly instead of one appearing
    /// silently in a place they never asked for.
    #[error(
        "this project has no .bib file yet — add \\bibliography{{...}} or \\addbibresource{{...}} first"
    )]
    NoBibFile,
    /// The document names a `.bib` that is not in the project folder yet, and no other file the
    /// document names exists. Appending to it failed in the operating system's own words, "No such
    /// file or directory", with no file name (review finding R8.16). Not created for the author:
    /// the file is theirs, and where it belongs is for them to say.
    #[error(
        "'{path}' is named in the document but is not in the project folder yet. Create it (an empty file will do) and paste again."
    )]
    BibFileNotCreated { path: String },
    /// Every `.bib` the document names is outside the project folder or a remote file, and this app
    /// writes only inside the project.
    #[error(
        "'{path}' is the only bibliography the document names, and Abstract-Tex does not write outside the project folder or to a remote file. Add a .bib file inside the project and name it with \\bibliography{{...}} or \\addbibresource{{...}}."
    )]
    BibFileNotInProject { path: String },
}

/// Decide what pasting `fetched` (an entry already resolved from a DOI/arXiv id/ISBN, with
/// `0..0` or real spans depending on its source — this function never reads a span) means against
/// `index`: an existing key to reuse, or the file to append a new one to (not yet rendered — that
/// needs that file's current text, which the caller has not necessarily read yet; see
/// [`render_new_entry`]).
///
/// Dedup order, per the card: an identifier match (DOI, then arXiv id, then ISBN — whichever the
/// fetched entry actually carries; a DOI-sourced entry has no `eprint` to match on and vice
/// versa) beats a title+year match, because two entries can legitimately share a title (a
/// preprint and its published version are the common case) but never legitimately share a DOI.
/// Title+year is the fallback for exactly that pair: an arXiv paste of something already in the
/// bibliography as its DOI-sourced journal version, where the two records carry no common
/// identifier field at all.
///
/// `create_bib` is whether a document with no bibliography at all may have one made for it. A file the
/// document names but that is not there is still said, not made: where it belongs is the author's.
pub fn resolve_paste(
    fetched: &Entry,
    index: &BibliographyIndex,
    create_bib: bool,
) -> Result<PasteOutcome, PasteError> {
    if let Some(hit) = find_by_identifier(fetched, index) {
        return Ok(PasteOutcome::Existing { key: hit.key.clone() });
    }
    if let Some(hit) = find_by_title_year(fetched, index) {
        return Ok(PasteOutcome::Existing { key: hit.key.clone() });
    }
    // The first file that is on disk and inside the project (`exists` is false for both a file that is
    // not there and one outside the project). The first one *listed* was used before, so a document that
    // named `refs.bib` before it existed, or a shared library outside the project ahead of its own file,
    // lost the paste to a failed write (review finding R8.16).
    if let Some(bib_file) = index.files.iter().find(|file| file.exists) {
        return Ok(PasteOutcome::New {
            bib_file: bib_file.path.clone(),
            keys_in_use: index.entries.iter().map(|entry| entry.key.clone()).collect(),
        });
    }
    // Nothing to write to. Say why for the first file the document names; a linked export that is not
    // on disk is not something the document names, so it does not change what is said.
    for file in &index.files {
        match file.origin {
            BibOrigin::Named { .. } => {
                return Err(PasteError::BibFileNotCreated {
                    path: file.path.clone(),
                })
            }
            BibOrigin::Outside { .. } => {
                return Err(PasteError::BibFileNotInProject {
                    path: file.path.clone(),
                })
            }
            BibOrigin::Linked => {}
        }
    }
    if create_bib {
        return Ok(PasteOutcome::NewFile {
            bib_file: FIRST_BIB_FILE.to_string(),
        });
    }
    Err(PasteError::NoBibFile)
}

/// A generated key and the whole new text of `bib_file`, once the caller has read it — the part
/// of [`PasteOutcome::New`] that needed a real file read and so could not happen inside
/// [`resolve_paste`] itself.
pub fn render_new_entry(fetched: &Entry, keys_in_use: &[String], bib_file_text: &str) -> (String, String) {
    let key = texbib::unique_key(fetched, keys_in_use);
    let mut keyed = fetched.clone();
    keyed.key = key.clone();
    (key, texbib::append_entry(bib_file_text, &keyed))
}

/// Append `fetched` to the `.bib` file at `absolute`: read it, render the new entry against
/// `keys_in_use`, and write it back atomically. Answers the key to cite.
///
/// One function for the read and the write, called inside a single hold of the project lock, so an
/// edit the editor saves to the same file cannot land between the two and be overwritten by a copy
/// read a moment before (review finding R4.4). It does **not** tell the watcher the write is its
/// own: the write used to be registered as an echo, which made the watcher drop the change, so a
/// tab holding that `.bib` was never reloaded and its next autosave wrote the stale buffer back,
/// deleting the pasted entry while the `\cite{key}` stayed. Unreported, the change reaches the open
/// tab the way any outside edit does: applied if the tab is clean, asked about if it is not.
pub fn append_new_entry(
    absolute: &std::path::Path,
    fetched: &Entry,
    keys_in_use: &[String],
) -> Result<String, String> {
    // `read_text`, not a bare `read_to_string`: it bounds the read, and it refuses a file that is not
    // UTF-8 with a sentence, which matters here because this function writes the whole file back (R7.8).
    let current = crate::project::read_text(absolute).map_err(|error| error.to_string())?;
    let (key, new_text) = render_new_entry(fetched, keys_in_use, &current);
    crate::project::write_atomically(absolute, &new_text).map_err(|error| error.to_string())?;
    Ok(key)
}

/// Add `fetched` to the file made for a document's first reference, making it if it is not there.
/// A file of that name that is there already is added to, never replaced, and the new key is not one
/// of its own: the document does not name it, so the index knows nothing of what it holds.
pub fn add_to_file_made_for_it(absolute: &std::path::Path, fetched: &Entry) -> Result<String, String> {
    let current = text_or_nothing(absolute)?;
    let (key, new_text) = render_new_entry(fetched, &keys_in(&current), &current);
    crate::project::write_atomically(absolute, &new_text).map_err(|error| error.to_string())?;
    Ok(key)
}

/// The text of the `.bib` file at `absolute`, or nothing when it is not there yet.
fn text_or_nothing(absolute: &std::path::Path) -> Result<String, String> {
    if absolute.exists() {
        crate::project::read_text(absolute).map_err(|error| error.to_string())
    } else {
        Ok(String::new())
    }
}

/// Every key the `.bib` text defines.
fn keys_in(bib_text: &str) -> Vec<String> {
    texbib::parse(bib_text)
        .items
        .iter()
        .filter_map(|item| match item {
            texbib::Item::Entry(entry) => Some(entry.key.clone()),
            _ => None,
        })
        .collect()
}

/// Add `fetched` to the `.bib` file at `absolute` under `key`, the key a citation already names (S21.10,
/// *Find by DOI…*): the citation is then right without its text being touched. The file is made when it is
/// not there. A key the file defines already is refused, never written twice: the reference the citation
/// wanted has come since the underline was drawn.
pub fn add_under_key(absolute: &std::path::Path, fetched: &Entry, key: &str) -> Result<(), String> {
    let current = text_or_nothing(absolute)?;
    if keys_in(&current).iter().any(|existing| existing == key) {
        return Err(format!("There is a reference called {key} already."));
    }
    let mut keyed = fetched.clone();
    keyed.key = key.to_string();
    crate::project::write_atomically(absolute, &texbib::append_entry(&current, &keyed))
        .map_err(|error| error.to_string())
}

/// The first existing entry whose DOI, arXiv `eprint`, or ISBN matches the one field `fetched`
/// itself carries — a DOI-sourced entry only ever has a `doi` to compare, an arXiv one only an
/// `eprint`, an ISBN one only an `isbn`, since each source builds exactly one of the three
/// (`texbib::acquire`'s three modules). Values on both sides are already normalised the same way
/// (`bibliography.rs`'s `doi_of`/`eprint_of`/`isbn_of` for the index, and the identifier passed
/// into `resolve_paste` is normalised before the entry is even fetched), so a plain `==` suffices
/// — no comparison-time re-normalisation to keep in sync with either source's own rules.
fn find_by_identifier<'a>(fetched: &Entry, index: &'a BibliographyIndex) -> Option<&'a EntrySummary> {
    if let Some(doi) = normalized_field(fetched, "doi") {
        // The index's DOIs went through `doi_key` (prefix removed, capitals folded); the fetched one
        // is run through it too, so a Zotero entry in capitals and doi.org's lower case are one paper.
        let doi = crate::bibliography::doi_key(&doi);
        return index
            .entries
            .iter()
            .find(|entry| entry.doi.as_deref() == Some(doi.as_str()));
    }
    if fetched.field("eprinttype").is_some_and(|field| {
        field
            .value
            .parts
            .iter()
            .any(|part| part_text(part).eq_ignore_ascii_case("arxiv"))
    }) {
        if let Some(eprint) = normalized_field(fetched, "eprint") {
            return index
                .entries
                .iter()
                .find(|entry| entry.eprint.as_deref() == Some(eprint.as_str()));
        }
    }
    if let Some(isbn) = normalized_field(fetched, "isbn") {
        return index
            .entries
            .iter()
            .find(|entry| entry.isbn.as_deref() == Some(isbn.as_str()));
    }
    None
}

/// A raw field's text, unnormalised — used only to build the identifier lookups above, which
/// already compare against pre-normalised index values, so the field itself is read as written.
fn normalized_field(entry: &Entry, name: &str) -> Option<String> {
    entry
        .field(name)
        .map(|field| field.value.parts.iter().map(part_text).collect())
}

fn part_text(part: &texbib::ValuePart) -> &str {
    match part {
        texbib::ValuePart::Braced(text) | texbib::ValuePart::Quoted(text) => text,
        texbib::ValuePart::Number(digits) => digits,
        texbib::ValuePart::Macro(name) => name,
    }
}

/// The first existing entry whose title and year both match `fetched`'s, comparing titles
/// case-insensitively after collapsing whitespace — a fallback for the pair of sources that share
/// no identifier field at all (see `resolve_paste`'s doc comment). Both fields must be present
/// and non-empty on both sides: an entry missing a year is not "the same paper regardless of
/// year," it is simply not enough to go on, and treating it as a match risks silently discarding
/// a real second reference with the same working title.
fn find_by_title_year<'a>(fetched: &Entry, index: &'a BibliographyIndex) -> Option<&'a EntrySummary> {
    let title = normalized_field(fetched, "title")
        .map(|t| collapse_and_lower(&t))
        .filter(|t| !t.is_empty())?;
    let year = normalized_field(fetched, "year").filter(|y| !y.is_empty())?;
    index.entries.iter().find(|entry| {
        let entry_title = entry.title.as_deref().map(collapse_and_lower).unwrap_or_default();
        entry_title == title && entry.year.as_deref() == Some(year.as_str())
    })
}

fn collapse_and_lower(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bibliography::{BibFile, BibOrigin, Problem};
    use texbib::{Field, Span, Value, ValuePart};

    fn zero_span() -> Span {
        Span { start: 0, end: 0 }
    }

    fn braced_field(name: &str, text: &str) -> Field {
        Field {
            span: zero_span(),
            name: name.to_string(),
            value_span: zero_span(),
            value: Value {
                parts: vec![ValuePart::Braced(text.to_string())],
            },
        }
    }

    fn fetched_entry(fields: Vec<Field>) -> Entry {
        Entry {
            span: zero_span(),
            entry_type: "online".to_string(),
            key: String::new(),
            key_span: zero_span(),
            fields,
        }
    }

    fn summary(
        key: &str,
        title: Option<&str>,
        year: Option<&str>,
        doi: Option<&str>,
        eprint: Option<&str>,
        isbn: Option<&str>,
    ) -> EntrySummary {
        EntrySummary {
            key: key.to_string(),
            entry_type: "article".to_string(),
            author: None,
            year: year.map(str::to_string),
            title: title.map(str::to_string),
            doi: doi.map(str::to_string),
            eprint: eprint.map(str::to_string),
            isbn: isbn.map(str::to_string),
            file: "refs.bib".to_string(),
            span: zero_span(),
        }
    }

    fn index_with(entries: Vec<EntrySummary>) -> BibliographyIndex {
        BibliographyIndex {
            files: vec![BibFile {
                path: "refs.bib".to_string(),
                exists: true,
                entry_count: entries.len(),
                problems: Vec::<Problem>::new(),
                origin: BibOrigin::Named {
                    file: "main.tex".to_string(),
                    line: 1,
                },
            }],
            entries,
            citations: Vec::new(),
            uses: Vec::new(),
            csl: Vec::new(),
            has_nocite_star: false,
            base_dir: std::path::PathBuf::new(),
        }
    }

    #[test]
    fn a_matching_doi_reuses_the_existing_key() {
        let fetched = fetched_entry(vec![
            braced_field("doi", "10.1109/tcbb.2019.000001"),
            braced_field("title", "A Paper"),
        ]);
        let index = index_with(vec![summary(
            "smith2019",
            Some("A Paper"),
            Some("2019"),
            Some("10.1109/tcbb.2019.000001"),
            None,
            None,
        )]);
        assert_eq!(
            resolve_paste(&fetched, &index, false).unwrap(),
            PasteOutcome::Existing {
                key: "smith2019".to_string()
            }
        );
    }

    fn named_bib(path: &str, exists: bool) -> BibFile {
        BibFile {
            path: path.to_string(),
            exists,
            entry_count: 0,
            problems: Vec::new(),
            origin: BibOrigin::Named {
                file: "main.tex".to_string(),
                line: 1,
            },
        }
    }

    fn outside_bib(path: &str) -> BibFile {
        BibFile {
            origin: BibOrigin::Outside {
                file: "main.tex".to_string(),
                line: 1,
            },
            ..named_bib(path, false)
        }
    }

    fn index_of_files(files: Vec<BibFile>) -> BibliographyIndex {
        BibliographyIndex {
            files,
            ..BibliographyIndex::default()
        }
    }

    fn a_paper() -> Entry {
        fetched_entry(vec![
            braced_field("title", "A Paper"),
            braced_field("year", "2024"),
        ])
    }

    // R8.16. `\bibliography{missing,refs}`: the first file listed is not there, and the paste went to it.
    #[test]
    fn a_new_entry_goes_to_the_first_bib_file_that_exists() {
        let index = index_of_files(vec![named_bib("missing.bib", false), named_bib("refs.bib", true)]);
        match resolve_paste(&a_paper(), &index, false).unwrap() {
            PasteOutcome::New { bib_file, .. } => assert_eq!(bib_file, "refs.bib"),
            other => panic!("expected New, got {other:?}"),
        }
    }

    // R8.16. The same for a first file outside the project, which this app never writes to.
    #[test]
    fn a_bib_file_outside_the_project_is_skipped_for_one_inside() {
        let index = index_of_files(vec![
            outside_bib("../shared/library.bib"),
            named_bib("refs.bib", true),
        ]);
        match resolve_paste(&a_paper(), &index, false).unwrap() {
            PasteOutcome::New { bib_file, .. } => assert_eq!(bib_file, "refs.bib"),
            other => panic!("expected New, got {other:?}"),
        }
    }

    // R8.16. A document that names `refs.bib` before there is one: a sentence that says which file and
    // what to do, not the operating system's "No such file or directory (os error 2)".
    #[test]
    fn a_named_bib_file_that_is_not_there_yet_is_a_sentence_naming_it() {
        let index = index_of_files(vec![named_bib("refs.bib", false)]);
        let error = resolve_paste(&a_paper(), &index, false).unwrap_err();
        assert_eq!(
            error,
            PasteError::BibFileNotCreated {
                path: "refs.bib".to_string()
            }
        );
        assert!(error.to_string().contains("'refs.bib'"), "{error}");
        assert!(!error.to_string().contains("os error"), "{error}");
    }

    #[test]
    fn a_document_naming_only_files_outside_the_project_is_told_why_nothing_is_written() {
        let index = index_of_files(vec![outside_bib("../shared/library.bib")]);
        let error = resolve_paste(&a_paper(), &index, false).unwrap_err();
        assert_eq!(
            error,
            PasteError::BibFileNotInProject {
                path: "../shared/library.bib".to_string()
            }
        );
    }

    // The index of a project whose only `.bib` reads `bib`, built the way the app builds it.
    fn index_of_bib(bib: &str) -> BibliographyIndex {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("main.tex"), "\\bibliography{refs}\n").unwrap();
        std::fs::write(dir.path().join("refs.bib"), bib).unwrap();
        crate::bibliography::build_index(dir.path(), std::path::Path::new("main.tex"), &[])
    }

    // R8.13. Zotero writes a DOI in the capitals the publisher printed; doi.org answers in lower case.
    // Compared as written, pasting a paper that was already in the file added it again under a new key.
    #[test]
    fn a_doi_in_other_capitals_still_reuses_the_existing_key() {
        let index = index_of_bib(
            "@article{zotero2015,\n  title = {A Paper},\n  doi = {10.1002/ANIE.201505580},\n}\n",
        );
        let fetched = fetched_entry(vec![
            braced_field("doi", "10.1002/anie.201505580"),
            braced_field("title", "A Paper"),
        ]);
        assert_eq!(
            resolve_paste(&fetched, &index, false).unwrap(),
            PasteOutcome::Existing {
                key: "zotero2015".to_string()
            }
        );
    }

    // R8.13, the other way round: the file has the lower-case DOI and the registry answers in capitals.
    #[test]
    fn a_fetched_doi_in_capitals_still_reuses_the_existing_key() {
        let index =
            index_of_bib("@article{typed2015,\n  title = {A Paper},\n  doi = {10.1002/anie.201505580},\n}\n");
        let fetched = fetched_entry(vec![
            braced_field("doi", "10.1002/ANIE.201505580"),
            braced_field("title", "A Paper"),
        ]);
        assert_eq!(
            resolve_paste(&fetched, &index, false).unwrap(),
            PasteOutcome::Existing {
                key: "typed2015".to_string()
            }
        );
    }

    // R8.14. A chapter that names its book with `crossref` took the book's DOI, and the chapter comes
    // first in this file: a paste of the book's own DOI was answered with the chapter's key.
    #[test]
    fn a_dois_owner_is_the_entry_that_has_it_not_a_chapter_that_names_it_with_crossref() {
        let index = index_of_bib(
            "@incollection{chapter, title = {A Chapter}, crossref = {book}}\n@book{book, title = {The Book}, doi = {10.1/book}}\n",
        );
        let fetched = fetched_entry(vec![
            braced_field("doi", "10.1/book"),
            braced_field("title", "The Book"),
        ]);
        assert_eq!(
            resolve_paste(&fetched, &index, false).unwrap(),
            PasteOutcome::Existing {
                key: "book".to_string()
            }
        );
    }

    #[test]
    fn a_matching_arxiv_eprint_reuses_the_existing_key() {
        let fetched = fetched_entry(vec![
            braced_field("eprint", "1706.03762"),
            braced_field("eprinttype", "arxiv"),
            braced_field("title", "Attention"),
        ]);
        let index = index_with(vec![summary(
            "vaswani2017",
            Some("Attention"),
            Some("2017"),
            None,
            Some("1706.03762"),
            None,
        )]);
        assert_eq!(
            resolve_paste(&fetched, &index, false).unwrap(),
            PasteOutcome::Existing {
                key: "vaswani2017".to_string()
            }
        );
    }

    #[test]
    fn a_matching_isbn_reuses_the_existing_key() {
        let fetched = fetched_entry(vec![
            braced_field("isbn", "9780262033848"),
            braced_field("title", "A Book"),
        ]);
        let index = index_with(vec![summary(
            "knuth1984",
            Some("A Book"),
            Some("1984"),
            None,
            None,
            Some("9780262033848"),
        )]);
        assert_eq!(
            resolve_paste(&fetched, &index, false).unwrap(),
            PasteOutcome::Existing {
                key: "knuth1984".to_string()
            }
        );
    }

    #[test]
    fn a_title_and_year_match_reuses_the_key_when_neither_side_has_an_identifier() {
        let fetched = fetched_entry(vec![
            braced_field("title", "  A   Great   Paper "),
            braced_field("year", "2019"),
        ]);
        let index = index_with(vec![summary(
            "smith2019a",
            Some("A Great Paper"),
            Some("2019"),
            None,
            None,
            None,
        )]);
        assert_eq!(
            resolve_paste(&fetched, &index, false).unwrap(),
            PasteOutcome::Existing {
                key: "smith2019a".to_string()
            }
        );
    }

    #[test]
    fn a_title_match_with_a_different_year_is_not_a_dedup_hit() {
        let fetched = fetched_entry(vec![
            braced_field("title", "A Great Paper"),
            braced_field("year", "2020"),
        ]);
        let index = index_with(vec![summary(
            "smith2019a",
            Some("A Great Paper"),
            Some("2019"),
            None,
            None,
            None,
        )]);
        let outcome = resolve_paste(&fetched, &index, false).unwrap();
        assert!(matches!(outcome, PasteOutcome::New { .. }));
    }

    #[test]
    fn no_match_appends_a_new_entry_with_a_generated_key() {
        let fetched = fetched_entry(vec![
            braced_field("author", "Jane Smith"),
            braced_field("title", "A New Paper"),
            braced_field("year", "2024"),
        ]);
        let index = index_with(vec![]);
        let outcome = resolve_paste(&fetched, &index, false).unwrap();
        match outcome {
            PasteOutcome::New {
                bib_file,
                keys_in_use,
            } => {
                assert_eq!(bib_file, "refs.bib");
                let (key, text) = render_new_entry(&fetched, &keys_in_use, "@article{a, title = {A}}\n");
                assert_eq!(key, "smith2024a");
                assert!(text.starts_with("@article{a, title = {A}}\n"));
                assert!(text.contains("smith2024a"));
            }
            other => panic!("expected New, got {other:?}"),
        }
    }

    #[test]
    fn a_generated_key_avoids_a_real_collision_in_the_index() {
        let fetched = fetched_entry(vec![
            braced_field("author", "Jane Smith"),
            braced_field("title", "A New Paper"),
            braced_field("year", "2024"),
        ]);
        let index = index_with(vec![summary(
            "smith2024a",
            Some("Something Else"),
            Some("2024"),
            None,
            None,
            None,
        )]);
        let outcome = resolve_paste(&fetched, &index, false).unwrap();
        match outcome {
            PasteOutcome::New { keys_in_use, .. } => {
                let (key, _text) = render_new_entry(&fetched, &keys_in_use, "");
                assert_eq!(key, "smith2024aa");
            }
            other => panic!("expected New, got {other:?}"),
        }
    }

    // S18.13. The toolbar's Cite, in a document with no bibliography yet, asks for one to be made.
    #[test]
    fn a_first_reference_goes_in_a_references_bib_when_asked() {
        let index = BibliographyIndex::default();
        assert_eq!(
            resolve_paste(&a_paper(), &index, true),
            Ok(PasteOutcome::NewFile {
                bib_file: "references.bib".to_string()
            })
        );
    }

    #[test]
    fn not_asked_it_is_the_error_it_always_was() {
        let index = BibliographyIndex::default();
        assert_eq!(
            resolve_paste(&a_paper(), &index, false),
            Err(PasteError::NoBibFile)
        );
    }

    // Asked or not, a file the document names is the author's to make: it is said, not made.
    #[test]
    fn a_bib_that_is_named_but_missing_is_still_said() {
        let index = index_of_files(vec![named_bib("refs.bib", false)]);
        for asked in [false, true] {
            assert_eq!(
                resolve_paste(&a_paper(), &index, asked),
                Err(PasteError::BibFileNotCreated {
                    path: "refs.bib".to_string()
                })
            );
        }
    }

    // A `references.bib` the document does not name yet: it is added to, never replaced, and the key
    // made for the new entry is not one already in it.
    #[test]
    fn a_references_bib_that_is_there_but_not_named_is_added_to() {
        let dir = tempfile::tempdir().unwrap();
        let bib = dir.path().join("references.bib");
        let entry = fetched_entry(vec![
            braced_field("author", "Paper, Ann"),
            braced_field("title", "A Paper"),
            braced_field("year", "2024"),
        ]);
        // The key the entry would have in an empty file is taken already.
        let taken = texbib::unique_key(&entry, &[]);
        let before = format!("% mine\n@book{{{taken},\n  title = {{Mine}},\n}}\n");
        std::fs::write(&bib, &before).unwrap();

        let key = add_to_file_made_for_it(&bib, &entry).unwrap();

        let after = std::fs::read_to_string(&bib).unwrap();
        assert!(after.starts_with(&before), "{after}");
        assert_ne!(key, taken);
        assert!(after.contains(&format!("{{{key},")), "{after}");
    }

    #[test]
    fn a_references_bib_that_is_not_there_is_made_with_the_one_entry() {
        let dir = tempfile::tempdir().unwrap();
        let bib = dir.path().join("references.bib");
        let key = add_to_file_made_for_it(&bib, &a_paper()).unwrap();
        let after = std::fs::read_to_string(&bib).unwrap();
        assert_eq!(
            texbib::parse(&after)
                .items
                .iter()
                .filter(|item| matches!(item, texbib::Item::Entry(_)))
                .count(),
            1
        );
        assert!(after.contains(&key));
    }

    #[test]
    fn no_bib_file_is_a_named_error_not_a_panic() {
        let fetched = fetched_entry(vec![braced_field("title", "A Paper")]);
        let index = BibliographyIndex::default();
        assert_eq!(resolve_paste(&fetched, &index, false), Err(PasteError::NoBibFile));
    }

    #[test]
    fn appending_the_same_doi_twice_yields_one_entry_and_the_same_key_both_times() {
        let fetched = fetched_entry(vec![
            braced_field("doi", "10.1/x"),
            braced_field("author", "Jane Smith"),
            braced_field("title", "Once"),
            braced_field("year", "2024"),
        ]);
        let index = index_with(vec![]);
        let first = resolve_paste(&fetched, &index, false).unwrap();
        let (first_key, text_after_first) = match first {
            PasteOutcome::New { keys_in_use, .. } => render_new_entry(&fetched, &keys_in_use, ""),
            other => panic!("expected New, got {other:?}"),
        };

        // Simulate the index after the first paste landed: one entry, with the DOI recorded.
        let index_after = index_with(vec![summary(
            &first_key,
            Some("Once"),
            Some("2024"),
            Some("10.1/x"),
            None,
            None,
        )]);
        let second = resolve_paste(&fetched, &index_after, false).unwrap();
        assert!(text_after_first.contains(&first_key));
        assert_eq!(second, PasteOutcome::Existing { key: first_key });
    }

    #[test]
    fn appending_twice_keeps_both_entries_and_gives_them_different_keys() {
        let dir = tempfile::tempdir().unwrap();
        let bib = dir.path().join("refs.bib");
        std::fs::write(&bib, "@book{existing,\n  title = {Already here},\n}\n").unwrap();
        let entry = fetched_entry(vec![
            braced_field("author", "Smith, Jane"),
            braced_field("title", "A New Paper"),
            braced_field("year", "2024"),
        ]);

        let first = append_new_entry(&bib, &entry, &["existing".to_string()]).unwrap();
        let second = append_new_entry(&bib, &entry, &["existing".to_string(), first.clone()]).unwrap();

        assert_ne!(
            first, second,
            "the second paste must not reuse the first one's key"
        );
        let text = std::fs::read_to_string(&bib).unwrap();
        assert!(text.contains("@book{existing,"), "what was there is untouched");
        assert!(
            text.contains(&format!("{{{first},")) && text.contains(&format!("{{{second},")),
            "{text}"
        );
    }

    // R7.8/R7.9. Appending rewrites the whole file, so a Latin-1 `.bib` must be refused with a sentence,
    // not rewritten (which would replace its accents) and not answered with "stream did not contain
    // valid UTF-8".
    #[test]
    fn a_bib_file_that_is_not_utf_8_is_refused_with_a_sentence_and_left_byte_for_byte() {
        let dir = tempfile::tempdir().unwrap();
        let bib = dir.path().join("refs.bib");
        let original: &[u8] = b"@book{existing,\n  title = {Caf\xe9},\n}\n";
        std::fs::write(&bib, original).unwrap();
        let entry = fetched_entry(vec![braced_field("title", "A New Paper")]);

        let error = append_new_entry(&bib, &entry, &["existing".to_string()]).unwrap_err();

        assert!(error.contains("not saved as UTF-8"), "{error}");
        assert!(error.contains("refs.bib"), "{error}");
        assert!(!error.contains("stream did not contain"), "{error}");
        assert_eq!(std::fs::read(&bib).unwrap(), original, "the file is untouched");
    }

    #[test]
    fn a_bib_file_that_cannot_be_read_is_an_error_and_is_not_created() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nothing.bib");
        let entry = fetched_entry(vec![braced_field("title", "T")]);
        assert!(append_new_entry(&missing, &entry, &[]).is_err());
        assert!(!missing.exists());
    }

    // S21.10: *Find by DOI…* on a citation whose key has no reference adds the one found under that key, so the
    // citation is right without its text being touched.
    #[test]
    fn a_reference_found_for_a_missing_key_is_written_under_that_key() {
        let dir = tempfile::tempdir().unwrap();
        let bib = dir.path().join("refs.bib");
        std::fs::write(&bib, "@book{existing,\n  title = {Already here},\n}\n").unwrap();
        let entry = fetched_entry(vec![
            braced_field("author", "Silva, Ana"),
            braced_field("year", "2019"),
        ]);

        add_under_key(&bib, &entry, "silva2019").unwrap();

        let text = std::fs::read_to_string(&bib).unwrap();
        assert!(
            text.starts_with("@book{existing,\n  title = {Already here},\n}\n"),
            "{text}"
        );
        assert!(text.contains("@online{silva2019,"), "{text}");
    }

    #[test]
    fn a_missing_key_is_given_a_file_made_for_it_when_the_document_has_none() {
        let dir = tempfile::tempdir().unwrap();
        let bib = dir.path().join(FIRST_BIB_FILE);
        let entry = fetched_entry(vec![braced_field("title", "T")]);
        add_under_key(&bib, &entry, "silva2019").unwrap();
        assert!(std::fs::read_to_string(&bib)
            .unwrap()
            .contains("@online{silva2019,"));
    }

    #[test]
    fn a_key_that_is_in_the_file_already_is_not_written_twice() {
        let dir = tempfile::tempdir().unwrap();
        let bib = dir.path().join("refs.bib");
        let original = "@book{silva2019,\n  title = {Here},\n}\n";
        std::fs::write(&bib, original).unwrap();
        let entry = fetched_entry(vec![braced_field("title", "T")]);
        let error = add_under_key(&bib, &entry, "silva2019").unwrap_err();
        assert!(error.contains("silva2019"), "{error}");
        assert_eq!(std::fs::read_to_string(&bib).unwrap(), original);
    }
}
