//! What a document's settings say: the part before `\begin{document}`, in the root file and in the files
//! it reads there. Nothing is run and nothing is guessed: what cannot be read here is not in the answer.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::graph::{build_graph, resolve_include_argument};
use crate::scan::is_literal_argument;

/// A line of one of the document's files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Place {
    /// Project-relative, forward slashes.
    pub file: String,
    /// 1-based.
    pub line: u32,
    /// As an editor's buffer has it: no `\r`, no byte-order mark.
    pub text: String,
}

/// The document's `\documentclass`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Class {
    pub name: String,
    pub options: Vec<String>,
    pub place: Place,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub class: Option<Class>,
    /// A `\chapter` stands somewhere in the document, whatever its class is called.
    pub uses_chapters: bool,
    /// The files read before `\begin{document}`, the root first.
    pub files: Vec<String>,
}

/// Reads the settings of the document whose root file is `root_relative`.
pub fn read_settings(project_dir: &Path, root_relative: &Path) -> Settings {
    let mut reading = Reading {
        project_dir,
        base_dir: root_relative.parent().unwrap_or(Path::new("")).to_path_buf(),
        settings: Settings::default(),
        begun: false,
    };
    reading.file(&root_relative.to_string_lossy().replace('\\', "/"), 0);
    let mut settings = reading.settings;
    // Chapters are in the document itself, not in its settings, so every file of it is looked at.
    settings.uses_chapters = build_graph(project_dir, root_relative)
        .nodes
        .iter()
        .filter_map(|node| text_of(&project_dir.join(&node.path)))
        .any(|text| has_a_chapter(&text));
    settings
}

/// How deep one file may read another. No document does this; a mistake could.
const DEPTH: usize = 16;

/// What a walk through the settings, in the order LaTeX reads them, has come to.
struct Reading<'a> {
    project_dir: &'a Path,
    /// What an `\input` is relative to: the folder of the root file.
    base_dir: PathBuf,
    settings: Settings,
    /// `\begin{document}` was met: everything after it is the document.
    begun: bool,
}

impl Reading<'_> {
    fn file(&mut self, path: &str, depth: usize) {
        let Some(text) = text_of(&self.project_dir.join(path)) else {
            return;
        };
        self.settings.files.push(path.to_string());
        for command in commands(&text) {
            match command.name {
                "documentclass" if self.settings.class.is_none() => {
                    self.settings.class = class(&text, &command, path);
                }
                "begin" if braced(&text, command.to).is_some_and(|(name, _)| name == "document") => {
                    self.begun = true;
                }
                "input" | "include" | "subfile" => {
                    let read = braced(&text, command.to)
                        .filter(|(argument, _)| is_literal_argument(argument))
                        .and_then(|(argument, _)| {
                            resolve_include_argument(self.project_dir, &self.base_dir, argument)
                        });
                    // A file read twice is looked at once: files that read each other would never end.
                    if let Some(next) =
                        read.filter(|next| depth < DEPTH && !self.settings.files.contains(next))
                    {
                        self.file(&next, depth + 1);
                    }
                }
                "endinput" => return,
                _ => {}
            }
            if self.begun {
                return;
            }
        }
    }
}

fn class(text: &str, command: &Command, file: &str) -> Option<Class> {
    let (options, after) = match bracketed(text, command.to) {
        Some((inside, after)) => (options(inside), after),
        None => (Vec::new(), command.to),
    };
    let (name, _) = braced(text, after)?;
    Some(Class {
        name: name.trim().to_string(),
        options,
        place: place(text, command.from, file),
    })
}

fn place(text: &str, at: usize, file: &str) -> Place {
    let before = &text[..at];
    let start = before.rfind('\n').map_or(0, |end| end + 1);
    let end = text[at..].find('\n').map_or(text.len(), |length| at + length);
    Place {
        file: file.to_string(),
        line: before.matches('\n').count() as u32 + 1,
        text: text[start..end].to_string(),
    }
}

fn has_a_chapter(text: &str) -> bool {
    commands(text).any(|command| {
        command.name == "chapter" && text[command.to..].trim_start().starts_with(['{', '[', '*'])
    })
}

/// A file as an editor's buffer has it, or `None` if it cannot be read. Bytes that are not UTF-8 do not
/// matter here: every command is ASCII.
fn text_of(path: &Path) -> Option<String> {
    let text = String::from_utf8_lossy(&fs::read(path).ok()?).into_owned();
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    Some(text.replace("\r\n", "\n").replace('\r', "\n"))
}

// ---------------------------------------------------------------------------
// Commands, and what follows them
// ---------------------------------------------------------------------------

/// A command word, such as `\input`, outside comments and what is printed letter by letter.
#[derive(Debug)]
struct Command<'a> {
    name: &'a str,
    /// Of its backslash.
    from: usize,
    /// Past its last letter.
    to: usize,
}

/// Environments whose inside is not LaTeX to be run.
const VERBATIM: &[&str] = &[
    "verbatim",
    "Verbatim",
    "lstlisting",
    "minted",
    "comment",
    "filecontents",
];

fn commands(text: &str) -> impl Iterator<Item = Command<'_>> {
    let mut at = 0;
    std::iter::from_fn(move || {
        let bytes = text.as_bytes();
        while at < bytes.len() {
            match bytes[at] {
                b'%' => at += text[at..].find('\n').unwrap_or(text.len() - at),
                b'\\' => {
                    let from = at;
                    let letters = text[from + 1..]
                        .bytes()
                        .take_while(|byte| byte.is_ascii_alphabetic() || *byte == b'@')
                        .count();
                    let to = from + 1 + letters;
                    if letters == 0 {
                        // `\%`, `\\` and the like: what follows the backslash means something else there.
                        at = to + text[to..].chars().next().map_or(0, char::len_utf8);
                        continue;
                    }
                    let name = &text[from + 1..to];
                    at = past_verbatim(text, name, to);
                    return Some(Command { name, from, to });
                }
                _ => at += 1,
            }
        }
        None
    })
}

/// Where the text goes on after a command: past what it prints letter by letter, or right after it.
fn past_verbatim(text: &str, name: &str, to: usize) -> usize {
    match name {
        "verb" | "lstinline" => {
            let start = to + usize::from(text[to..].starts_with('*'));
            let Some(mark) = text[start..].chars().next() else {
                return to;
            };
            let inside = start + mark.len_utf8();
            let line = text[inside..].lines().next().unwrap_or("");
            line.find(mark)
                .map_or(to, |length| inside + length + mark.len_utf8())
        }
        "begin" => {
            let Some((environment, after)) = braced(text, to) else {
                return to;
            };
            if !VERBATIM.contains(&environment.trim_end_matches('*')) {
                return to;
            }
            let end = format!("\\end{{{environment}}}");
            text[after..]
                .find(&end)
                .map_or(text.len(), |length| after + length)
        }
        _ => to,
    }
}

/// How far an argument may go, in bytes: one that is never closed is not looked for to the end of the
/// file, or thousands of them would each go through all of it.
const LONGEST_ARGUMENT: usize = 4_000;

/// What the `{…}` after `at` holds, and the offset past it.
fn braced(text: &str, at: usize) -> Option<(&str, usize)> {
    enclosed(text, at, b'{', b'}')
}

/// The same for `[…]`, in which a `]` inside braces ends nothing.
fn bracketed(text: &str, at: usize) -> Option<(&str, usize)> {
    enclosed(text, at, b'[', b']')
}

fn enclosed(text: &str, at: usize, open: u8, close: u8) -> Option<(&str, usize)> {
    let bytes = text.as_bytes();
    let start = past_space(text, at);
    if bytes.get(start) != Some(&open) {
        return None;
    }
    let mut depth = 0;
    let mut i = start + 1;
    while i < bytes.len().min(start + LONGEST_ARGUMENT) {
        match bytes[i] {
            b'\\' => i += 1, // `\}` is a brace that is printed
            b'%' => i += text[i..].find('\n').unwrap_or(text.len() - i),
            byte if byte == close && depth == 0 => return Some((&text[start + 1..i], i + 1)),
            b'{' => depth += 1,
            b'}' => depth -= 1,
            _ => {}
        }
        i += 1;
    }
    None
}

/// Past spaces, a line break and comments: what TeX lets stand before an argument.
fn past_space(text: &str, from: usize) -> usize {
    let mut at = from;
    loop {
        let rest = &text[at..];
        let next = at + (rest.len() - rest.trim_start_matches([' ', '\t', '\n']).len());
        if !text[next..].starts_with('%') {
            return next;
        }
        at = text[next..]
            .find('\n')
            .map_or(text.len(), |length| next + length + 1);
    }
}

/// The options of `[…]`, without the comments in them: cut at the commas that are in no braces.
fn options(inside: &str) -> Vec<String> {
    let mut found = vec![String::new()];
    let mut depth = 0;
    let mut in_comment = false;
    for c in inside.chars() {
        match c {
            '\n' => in_comment = false,
            '%' => in_comment = true,
            _ => {}
        }
        if in_comment {
            continue;
        }
        match c {
            '{' => depth += 1,
            '}' => depth -= 1,
            _ => {}
        }
        if c == ',' && depth == 0 {
            found.push(String::new());
        } else if let Some(option) = found.last_mut() {
            option.push(c);
        }
    }
    found
        .iter()
        .map(|option| option.trim().to_string())
        .filter(|option| !option.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A project of these files, of which `main.tex` is the root.
    fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
        let folder = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = folder.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        folder
    }

    fn read_files(files: &[(&str, &str)]) -> Settings {
        read_settings(project(files).path(), Path::new("main.tex"))
    }

    fn read(main: &str) -> Settings {
        read_files(&[("main.tex", main)])
    }

    /// A folder of the repository, such as a template.
    fn read_folder(folder: &str) -> Settings {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(folder);
        read_settings(&root, Path::new("main.tex"))
    }

    #[test]
    fn finds_the_class_across_lines_options_and_comments() {
        let settings = read(
            "%\\documentclass{book}\n\\documentclass[11pt,\n a4paper % paper\n]{article}\n\\begin{document}",
        );
        let class = settings.class.unwrap();
        assert_eq!(class.name, "article");
        assert_eq!(class.options, ["11pt", "a4paper"]);
        assert_eq!(
            (class.place.line, class.place.text.as_str()),
            (2, "\\documentclass[11pt,")
        );
    }

    #[test]
    fn a_comma_in_braces_does_not_end_an_option() {
        let class = read("\\documentclass[a={1,2}, b]{x}").class.unwrap();
        assert_eq!(class.options, ["a={1,2}", "b"]);
    }

    #[test]
    fn reads_the_class_of_every_template() {
        let class = |name: &str| read_folder(&format!("templates/{name}")).class.unwrap().name;
        assert_eq!(class("cv"), "moderncv");
        assert_eq!(class("essay"), "article");
        assert_eq!(class("letter"), "letter");
        assert_eq!(class("slides"), "beamer");
        assert_eq!(class("thesis"), "report");
    }

    #[test]
    fn a_document_with_no_class_has_none() {
        assert_eq!(read("words\n\\begin{document}").class, None);
        assert_eq!(read("\\newcommand{\\x}{\\documentclass}").class, None);
        assert_eq!(read_files(&[("other.tex", "")]), Settings::default());
    }

    #[test]
    fn chapters_count_wherever_the_document_has_them() {
        let with = |chapter: &str| {
            read_files(&[
                (
                    "main.tex",
                    "\\documentclass{x}\n\\begin{document}\n\\include{one}\n\\end{document}",
                ),
                ("one.tex", chapter),
                ("notes.tex", "\\chapter{Not in the document}"),
            ])
            .uses_chapters
        };
        assert!(with("\\chapter{One}"));
        assert!(with("\\chapter*{One}"));
        assert!(with("\\chapter [short] {One}"));
        assert!(!with("% \\chapter{One}"));
        assert!(!with("\\begin{verbatim}\n\\chapter{One}\n\\end{verbatim}"));
        assert!(!with("\\verb|\\chapter{One}|"));
        assert!(!with("\\titleformat{\\chapter}{}{}{}{} \\chaptername{}"));
        assert!(!with("words"));
    }

    #[test]
    fn files_stop_at_begin_document() {
        let thesis = read_folder("templates/thesis");
        assert_eq!(thesis.files, ["main.tex", "preamble.tex"]);
        assert!(thesis.uses_chapters);
        assert_eq!(read_folder("templates/essay").files, ["main.tex"]);
    }

    #[test]
    fn a_file_the_settings_read_is_read_where_it_stands() {
        let settings = read_files(&[
            (
                "main.tex",
                "\\input{set/class}\n\\input{set/more}\n\\begin{document}\n\\input{body}",
            ),
            ("set/class.tex", "\u{feff}\\documentclass{book}\r\n"),
            (
                "set/more.tex",
                "\\input{main}\\input{gone}\\endinput\n\\input{never}",
            ),
            ("never.tex", ""),
            ("body.tex", ""),
        ]);
        let place = settings.class.unwrap().place;
        assert_eq!(
            (place.file.as_str(), place.line, place.text.as_str()),
            ("set/class.tex", 1, "\\documentclass{book}")
        );
        assert_eq!(settings.files, ["main.tex", "set/class.tex", "set/more.tex"]);
    }

    #[test]
    fn begin_document_in_a_file_the_root_reads_ends_the_settings_too() {
        let settings = read_files(&[
            ("main.tex", "\\input{start}\\input{body}"),
            ("start.tex", "\\documentclass{book}\\begin{document}"),
            ("body.tex", "\\documentclass{letter}"),
        ]);
        assert_eq!(settings.files, ["main.tex", "start.tex"]);
    }

    #[test]
    fn begin_document_in_a_comment_or_a_definition_ends_nothing() {
        let settings = read("% \\begin{document}\n\\begin{filecontents}{a}\n\\begin{document}\n\\end{filecontents}\n\\documentclass{book}");
        assert_eq!(settings.class.unwrap().place.line, 5);
    }

    #[test]
    fn a_line_of_a_megabyte_is_answered() {
        let started = std::time::Instant::now();
        let long = "\\documentclass[".repeat(30_000);
        read(&format!("{long}\n\\documentclass{{article}}\n{long}"));
        let settings = read(&format!(
            "\\newcommand{{\\x}}{{{}}}\n\\documentclass{{article}}",
            "é".repeat(500_000)
        ));
        assert_eq!(settings.class.unwrap().name, "article");
        assert!(started.elapsed().as_secs() < 4, "{:?}", started.elapsed());
    }
}
