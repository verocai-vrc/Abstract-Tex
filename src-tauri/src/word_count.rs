//! The numbers the word count shows (S20.5c): a document's words and characters, its words under each
//! chapter in the order a reader meets them, and a selection's count.
//!
//! **What it owns:** putting `abstract-tex-includes`'s reading order and `texwords`'s counts together.
//! The rules of what a word is are `texwords`'s; which files make the document, and in what order, are
//! `abstract-tex-includes`'s.
//!
//! **What it must never do:** write a file, or count on the window's thread: the commands run it on a
//! blocking thread, because a thesis on a slow drive takes as long as its files take to read.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use abstract_tex_includes::reading_order;
use serde::Serialize;
use texwords::{count, count_by_heading, ProseCount, Span};

/// Words and characters, as the window shows them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextCount {
    pub words: usize,
    pub characters_with_spaces: usize,
    pub characters_without_spaces: usize,
}

/// `From` is Rust's standard way to say "this turns into that"; with it, `count.into()` works.
impl From<ProseCount> for TextCount {
    fn from(counted: ProseCount) -> Self {
        TextCount {
            words: counted.words,
            characters_with_spaces: counted.characters_with_spaces,
            characters_without_spaces: counted.characters_without_spaces,
        }
    }
}

/// One line of the window's list: a chapter (or a part, or a section: the document's highest level).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterCount {
    /// `None` for the words before the first heading.
    pub title: Option<String>,
    pub words: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentCount {
    pub total: TextCount,
    pub chapters: Vec<ChapterCount>,
    /// Files an `\input` or `\include` names that could not be read, project-relative.
    pub not_read: Vec<String>,
    /// `false` when there is no main file and only the open file was counted.
    pub whole_document: bool,
}

/// Count the document whose main file is `root_file`; with none, the file open in the writing area
/// (`open_file`, project-relative) alone; with neither, nothing.
pub fn count_document(
    project_dir: &Path,
    root_file: Option<&Path>,
    open_file: Option<&str>,
) -> DocumentCount {
    if let Some(root_file) = root_file {
        let order = reading_order(project_dir, root_file);
        // Each file is read once, however many pieces of it there are.
        let mut texts: HashMap<String, String> = HashMap::new();
        let mut spans = Vec::new();
        for piece in &order.pieces {
            if !texts.contains_key(&piece.path) {
                let text = fs::read_to_string(project_dir.join(&piece.path)).unwrap_or_default();
                texts.insert(piece.path.clone(), text);
            }
            let lines: Vec<&str> = texts[&piece.path]
                .lines()
                .skip(piece.first_line - 1)
                .take(piece.last_line + 1 - piece.first_line)
                .collect();
            spans.extend(count_by_heading(&lines.join("\n")));
        }
        let mut counted = from_spans(&spans);
        counted.not_read = order.not_read;
        counted.whole_document = true;
        return counted;
    }
    match open_file {
        Some(open_file) => {
            let text = fs::read_to_string(project_dir.join(open_file)).unwrap_or_default();
            from_spans(&count_by_heading(&text))
        }
        None => DocumentCount::default(),
    }
}

/// The total and the rows, from the spans of the whole document in reading order. The rows are at the
/// highest heading level the document has (the smallest number): parts if it has parts, chapters if
/// it has chapters, sections in an article. A span under a lower heading adds to the row above it.
fn from_spans(spans: &[Span]) -> DocumentCount {
    let chapter_level = spans
        .iter()
        .filter_map(|span| span.heading.as_ref())
        .map(|heading| heading.level)
        .min();
    let mut total = ProseCount::default();
    let mut chapters: Vec<ChapterCount> = Vec::new();
    for span in spans {
        total = total.then(span.count);
        let starts_a_row = match (&span.heading, chapter_level) {
            (Some(heading), Some(level)) => heading.level == level,
            _ => false,
        };
        if starts_a_row {
            let title = span.heading.as_ref().map(|heading| heading.title.clone());
            chapters.push(ChapterCount {
                title,
                words: span.count.words,
            });
        } else if let Some(row) = chapters.last_mut() {
            row.words += span.count.words;
        } else if span.count.words > 0 && chapter_level.is_some() {
            // Before the first row: words before the first heading, kept under their own line.
            chapters.push(ChapterCount {
                title: None,
                words: span.count.words,
            });
        }
    }
    DocumentCount {
        total: total.into(),
        chapters,
        not_read: Vec::new(),
        whole_document: false,
    }
}

/// A selection's count: the same counter, on text the writing area sends.
pub fn count_text(text: &str) -> TextCount {
    count(text).into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn folder(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let full = dir.path().join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, text).unwrap();
        }
        dir
    }

    fn rows(counted: &DocumentCount) -> Vec<(Option<&str>, usize)> {
        counted
            .chapters
            .iter()
            .map(|chapter| (chapter.title.as_deref(), chapter.words))
            .collect()
    }

    #[test]
    fn a_thesis_lists_its_chapters_in_reading_order() {
        let dir = folder(&[
            (
                "main.tex",
                "\\begin{document}\nTitle words\n\\input{ch/methods}\n\\end{document}\n",
            ),
            (
                "ch/methods.tex",
                "\\input{ch/intro}\n\\chapter{Methods}\none two three\n",
            ),
            (
                "ch/intro.tex",
                "\\chapter{Introduction}\na b c d\n\\section{Aim}\ne f\n",
            ),
        ]);
        let counted = count_document(dir.path(), Some(Path::new("main.tex")), None);
        assert_eq!(
            rows(&counted),
            vec![
                (None, 2),
                (Some("Introduction"), 1 + 4 + 1 + 2),
                (Some("Methods"), 1 + 3)
            ]
        );
        assert_eq!(
            counted.total.words,
            rows(&counted).iter().map(|row| row.1).sum::<usize>()
        );
        assert!(counted.whole_document);
    }

    #[test]
    fn an_article_lists_its_sections() {
        let dir = folder(&[(
            "main.tex",
            "\\section{One}\nalpha\n\\subsection{Deeper}\nbeta\n\\section{Two}\ngamma delta\n",
        )]);
        let counted = count_document(dir.path(), Some(Path::new("main.tex")), None);
        assert_eq!(
            rows(&counted),
            vec![(Some("One"), 1 + 1 + 1 + 1), (Some("Two"), 1 + 2)]
        );
    }

    #[test]
    fn parts_are_the_rows_when_there_are_parts() {
        let dir = folder(&[(
            "main.tex",
            "\\part{First}\n\\chapter{A}\nx\n\\chapter{B}\ny\n\\part{Second}\nz\n",
        )]);
        let counted = count_document(dir.path(), Some(Path::new("main.tex")), None);
        assert_eq!(
            rows(&counted),
            vec![(Some("First"), 1 + 1 + 1 + 1 + 1), (Some("Second"), 1 + 1)]
        );
    }

    #[test]
    fn a_document_with_no_heading_has_no_rows() {
        let dir = folder(&[("main.tex", "Just a letter, with no heading.\n")]);
        let counted = count_document(dir.path(), Some(Path::new("main.tex")), None);
        assert!(counted.chapters.is_empty());
        assert_eq!(counted.total.words, 6);
    }

    #[test]
    fn names_an_included_file_it_could_not_read() {
        let dir = folder(&[("main.tex", "one two\n\\input{gone}\nthree\n")]);
        let counted = count_document(dir.path(), Some(Path::new("main.tex")), None);
        assert_eq!(counted.not_read, vec!["gone.tex".to_string()]);
        assert_eq!(counted.total.words, 3);
    }

    #[test]
    fn with_no_main_file_counts_the_open_file_only() {
        let dir = folder(&[("notes.tex", "four words in here\n"), ("other.tex", "not this\n")]);
        let counted = count_document(dir.path(), None, Some("notes.tex"));
        assert!(!counted.whole_document);
        assert_eq!(counted.total.words, 4);
        assert_eq!(count_document(dir.path(), None, None), DocumentCount::default());
    }

    #[test]
    fn a_selection_of_maths_is_no_words() {
        assert_eq!(count_text("$x^2$").words, 0);
        assert_eq!(count_text("We sampled people.").characters_with_spaces, 18);
    }

    #[test]
    fn the_thesis_fixture_counts_what_its_files_count() {
        let thesis = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/thesis");
        let graph = abstract_tex_includes::build_graph(&thesis, Path::new("main.tex"));
        let expected: usize = graph
            .nodes
            .iter()
            .filter(|node| node.exists)
            .map(|node| texwords::count_prose(&fs::read_to_string(thesis.join(&node.path)).unwrap()))
            .sum();
        let counted = count_document(&thesis, Some(Path::new("main.tex")), None);
        assert!(expected > 500, "the thesis has {expected} words");
        assert_eq!(counted.total.words, expected);
        assert!(counted.not_read.is_empty());
        // The title page's words come first, under no heading; then the four chapters.
        let titles: Vec<Option<&str>> = counted
            .chapters
            .iter()
            .map(|chapter| chapter.title.as_deref())
            .collect();
        assert_eq!(
            titles,
            vec![
                None,
                Some("Introduction"),
                Some("Background"),
                Some("Results"),
                Some("Conclusion")
            ]
        );
    }
}
