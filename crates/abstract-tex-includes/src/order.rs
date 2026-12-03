//! The document's files in the order a reader meets them (S20.5b): the root file up to its first
//! `\input`, then the file it inputs, then the root again after that line, and so on down.
//!
//! **What it owns:** that order, as pieces of files (a file and a range of its lines), and the list of
//! files it could not read. [`crate::build_graph`] cannot give it: it walks breadth-first, so its nodes
//! come chapter files first and their own inputs after all of them.
//!
//! **What it must never do:** count words (that is `texwords`'s, and the app puts the two together),
//! or read anything outside the project: arguments are resolved by [`crate::resolve_include_argument`],
//! which refuses a path that climbs out.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use crate::graph::{normalize_relative, to_forward_slashes, MAX_DEPTH};
use crate::{resolve_include_argument, scan_includes, Directive};

/// A file's text for reading, not for writing back: a file that is not UTF-8 (Latin-1 is still common in old
/// theses) has each letter that is not valid read as a replacement mark, as the references' index reads it, so its
/// lines are still there to be placed and counted. `None` when it cannot be read at all.
pub fn read_lossily(path: &Path) -> Option<String> {
    // `from_utf8_lossy` borrows when the bytes are valid and builds a copy only when it must replace some.
    fs::read(path)
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// Some lines of one file, read in one go before the reader is taken to another file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Piece {
    /// Project-relative, forward slashes.
    pub path: String,
    /// 1-based and inclusive, as every line number in this project is.
    pub first_line: usize,
    pub last_line: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ReadingOrder {
    pub pieces: Vec<Piece>,
    /// Files an `\input` or `\include` names that are missing or cannot be read as text.
    pub not_read: Vec<String>,
    /// Lines that bring in a file this walk cannot follow, as written: `\import{dir/}{file}`, or an
    /// `\input` whose argument holds a macro or climbs out of the project. Their files are not read.
    pub not_followed: Vec<String>,
}

/// The pieces of the document that starts at `root_relative`, in reading order. Each file is read
/// once: a file met a second time (two chapters input the same one, or a file inputs itself) is
/// passed over, as [`crate::build_graph`] does.
pub fn reading_order(project_dir: &Path, root_relative: &Path) -> ReadingOrder {
    let root_relative = normalize_relative(root_relative).unwrap_or_else(|| root_relative.to_path_buf());
    let walk = Walk {
        project_dir,
        // Arguments are relative to the root file's folder in every file, as LaTeX reads them.
        base_dir: root_relative.parent().unwrap_or(Path::new("")),
    };
    let mut order = ReadingOrder::default();
    let mut walked = HashSet::new();
    let root_path = to_forward_slashes(&root_relative);
    walked.insert(root_path.clone());
    walk.file(&root_path, 0, &mut walked, &mut order);
    order
}

/// What every step of the walk needs to know and never changes.
struct Walk<'a> {
    project_dir: &'a Path,
    base_dir: &'a Path,
}

impl Walk<'_> {
    /// Add `path`'s pieces to `order`, going into each file it includes where it includes it.
    /// Recursion rather than a stack of our own: the depth is capped at `MAX_DEPTH`, and the order
    /// of a depth-first walk is the order of the calls.
    fn file(&self, path: &str, depth: usize, walked: &mut HashSet<String>, order: &mut ReadingOrder) {
        let Some(text) = read_lossily(&self.project_dir.join(path)) else {
            order.not_read.push(path.to_string());
            return;
        };
        let line_count = text.lines().count();
        let mut next_line = 1;
        for directive in scan_includes(&text) {
            // An argument with a macro in it cannot be followed; its file is not read, and the line is named.
            let (argument, line, command) = match directive {
                Directive::Include {
                    argument,
                    line,
                    command,
                } => (argument, line, command),
                Directive::Unparsed { raw, .. } => {
                    order.not_followed.push(raw);
                    continue;
                }
            };
            let Some(included) = resolve_include_argument(self.project_dir, self.base_dir, &argument) else {
                order.not_followed.push(format!("\\{command}{{{argument}}}"));
                continue;
            };
            let line = line as usize;
            push_piece(order, path, next_line, line);
            next_line = next_line.max(line + 1);
            if depth + 1 < MAX_DEPTH && walked.insert(included.clone()) {
                self.file(&included, depth + 1, walked, order);
            }
        }
        push_piece(order, path, next_line, line_count);
    }
}

/// A piece with no lines (two includes on one line, or a file that ends with one) is not a piece.
fn push_piece(order: &mut ReadingOrder, path: &str, first_line: usize, last_line: usize) {
    if first_line <= last_line {
        order.pieces.push(Piece {
            path: path.to_string(),
            first_line,
            last_line,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece(path: &str, first_line: usize, last_line: usize) -> Piece {
        Piece {
            path: path.to_string(),
            first_line,
            last_line,
        }
    }

    fn folder(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let full = dir.path().join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, text).unwrap();
        }
        dir
    }

    #[test]
    fn interleaves_the_included_files_where_they_are_included() {
        let dir = folder(&[
            ("main.tex", "a\n\\input{one}\nb\n\\include{two}\nc\n"),
            ("one.tex", "x\n"),
            ("two.tex", "y\n"),
        ]);
        let order = reading_order(dir.path(), Path::new("main.tex"));
        assert_eq!(
            order.pieces,
            vec![
                piece("main.tex", 1, 2),
                piece("one.tex", 1, 1),
                piece("main.tex", 3, 4),
                piece("two.tex", 1, 1),
                piece("main.tex", 5, 5)
            ]
        );
        assert!(order.not_read.is_empty());
    }

    #[test]
    fn names_a_missing_file_and_carries_on() {
        let dir = folder(&[("main.tex", "a\n\\input{gone}\nb\n")]);
        let order = reading_order(dir.path(), Path::new("main.tex"));
        assert_eq!(order.not_read, vec!["gone.tex".to_string()]);
        assert_eq!(
            order.pieces,
            vec![piece("main.tex", 1, 2), piece("main.tex", 3, 3)]
        );
    }

    #[test]
    fn names_the_lines_it_cannot_follow() {
        // `\import` takes a folder and a file, and `\input{\dir/x}` a macro: neither is followed, so the
        // word count must say which lines its total leaves out rather than keep quiet.
        let dir = folder(&[(
            "main.tex",
            "a\n\\import{sections/}{intro}\nb\n\\input{\\chapdir/two}\n% \\subimport{x/}{y}\n",
        )]);
        let order = reading_order(dir.path(), Path::new("main.tex"));
        assert_eq!(
            order.not_followed,
            vec![
                "\\import{sections/}{intro}".to_string(),
                "\\input{\\chapdir/two}".to_string()
            ]
        );
        assert!(order.not_read.is_empty());
    }

    #[test]
    fn reads_each_file_once_even_in_a_cycle() {
        let dir = folder(&[
            ("main.tex", "a\n\\input{one}\nb\n"),
            ("one.tex", "x\n\\input{main}\n"),
        ]);
        let order = reading_order(dir.path(), Path::new("main.tex"));
        assert_eq!(
            order.pieces,
            vec![
                piece("main.tex", 1, 2),
                piece("one.tex", 1, 2),
                piece("main.tex", 3, 3)
            ]
        );
    }

    #[test]
    fn resolves_against_the_root_files_folder() {
        let dir = folder(&[
            ("src/main.tex", "\\input{chapters/a}\n"),
            ("src/chapters/a.tex", "deep\n\\input{chapters/b}\n"),
            ("src/chapters/b.tex", "deeper\n"),
        ]);
        let order = reading_order(dir.path(), Path::new("src/main.tex"));
        assert_eq!(
            order.pieces,
            vec![
                piece("src/main.tex", 1, 1),
                piece("src/chapters/a.tex", 1, 2),
                piece("src/chapters/b.tex", 1, 1)
            ]
        );
        assert!(order.not_read.is_empty());
    }

    #[test]
    fn two_includes_on_one_line_make_no_empty_piece() {
        let dir = folder(&[
            ("main.tex", "\\input{a}\\input{b}\n"),
            ("a.tex", "x\n"),
            ("b.tex", "y\n"),
        ]);
        let order = reading_order(dir.path(), Path::new("main.tex"));
        assert_eq!(
            order.pieces,
            vec![
                piece("main.tex", 1, 1),
                piece("a.tex", 1, 1),
                piece("b.tex", 1, 1)
            ]
        );
    }

    #[test]
    fn reads_a_latin_1_file_where_it_is_included_instead_of_naming_it_unreadable() {
        let dir = folder(&[("main.tex", "a\n\\input{old}\nb\n")]);
        // `é` in Latin-1 is the single byte 0xE9, which is not UTF-8.
        fs::write(dir.path().join("old.tex"), b"caf\xE9\n").unwrap();
        let order = reading_order(dir.path(), Path::new("main.tex"));
        assert!(order.not_read.is_empty(), "{:?}", order.not_read);
        assert!(order.pieces.contains(&piece("old.tex", 1, 1)));
    }
}
