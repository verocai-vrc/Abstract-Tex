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

/// A package the document itself asks for, with `\usepackage`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Package {
    pub name: String,
    pub options: Vec<String>,
    pub place: Place,
}

/// On which side of a line another one goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    After,
    Before,
}

/// Where a line the document needs can be added.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AddAt {
    pub place: Place,
    pub side: Side,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub class: Option<Class>,
    /// A `\chapter` stands somewhere in the document, whatever its class is called.
    pub uses_chapters: bool,
    /// The files read before `\begin{document}`, the root first.
    pub files: Vec<String>,
    /// In the order they are asked for.
    pub packages: Vec<Package>,
    /// The names of those, and of what the class and the document's own `.sty` files load. One that is
    /// asked for only under a condition is counted: loading it a second time can stop the document.
    pub loaded: Vec<String>,
    /// Where a `\usepackage` goes, or `None` if no place is safe.
    pub add_at: Option<AddAt>,
    /// The same for `hyperref`, which goes after every package but `cleveref`.
    pub add_hyperref_at: Option<AddAt>,
    /// The main language, as `babel` or `polyglossia` call it.
    pub language: Option<String>,
    /// The folders `\graphicspath` names, in order, as written (`images/`); where new pictures go (S19.3).
    pub graphics_paths: Vec<String>,
}

/// Reads the settings of the document whose root file is `root_relative`.
pub fn read_settings(project_dir: &Path, root_relative: &Path) -> Settings {
    let reading = walk(project_dir, root_relative);
    let add_at = reading.add_at(&["hyperref", "cleveref"]);
    let add_hyperref_at = reading.add_at(&["cleveref"]);
    let mut settings = reading.settings;
    settings.add_at = add_at;
    settings.add_hyperref_at = add_hyperref_at;
    if let (None, Some(class)) = (&settings.language, &settings.class) {
        settings.language = language_in(&class.options);
    }
    // Chapters are in the document itself, not in its settings, so every file of it is looked at.
    settings.uses_chapters = build_graph(project_dir, root_relative)
        .nodes
        .iter()
        .filter_map(|node| text_of(&project_dir.join(&node.path)))
        .any(|text| has_a_chapter(&text));
    settings
}

/// The line to write after, for a line that must come after this one (S18.18): this one, or else the last
/// line of the group, condition or call it is in, so that what is written stands outside all of them,
/// after the class and before the document. `None` if there is no such line.
pub(crate) fn line_to_stand_after(project_dir: &Path, root_relative: &Path, place: &Place) -> Option<Place> {
    let reading = walk(project_dir, root_relative);
    reading.begun?;
    let file = reading.files.iter().position(|file| file.path == place.file)?;
    let read = &reading.files[file];
    let mut line = place.line as usize;
    while line >= 1 && line <= read.lines.len() {
        if reading.is_safe(Spot { file, line }, Side::After) {
            return Some(read.place(line));
        }
        // Out of the outermost thing the end of this line is in, to the line where it ends.
        let offset = read.end_of(line);
        let end = read
            .inside
            .iter()
            .filter(|(from, to)| *from < offset && offset < *to)
            .map(|(_, to)| *to)
            .max()?;
        if end == usize::MAX {
            return None;
        }
        line = read.line_at(end - 1).max(line + 1);
    }
    None
}

/// The walk through the settings, in the order LaTeX reads them.
fn walk<'a>(project_dir: &'a Path, root_relative: &Path) -> Reading<'a> {
    let mut reading = Reading {
        project_dir,
        base_dir: root_relative.parent().unwrap_or(Path::new("")).to_path_buf(),
        settings: Settings::default(),
        begun: None,
        class_end: None,
        files: Vec::new(),
        open: Vec::new(),
        condition: None,
        units: Vec::new(),
    };
    reading.file(&root_relative.to_string_lossy().replace('\\', "/"), 0);
    reading
}

/// How deep one file may read another. No document does this; a mistake could.
const DEPTH: usize = 16;

/// How deep one `.sty` or `.cls` of the document's own may load another.
const STYLE_DEPTH: usize = 5;

/// How many packages are looked at. No document has this many; a file that is not a document could.
const MOST_PACKAGES: usize = 1_000;

/// What these classes load themselves, of what the app may be asked to add.
const LOADED_BY_CLASS: &[(&str, &str)] = &[
    (
        "beamer",
        "amsmath amssymb amsthm geometry graphicx hyperref xcolor url",
    ),
    ("moderncv", "geometry graphicx hyperref xcolor url microtype"),
];

/// A file the settings were read from.
pub(crate) struct ReadFile {
    path: String,
    text: String,
    /// The offset of each line.
    lines: Vec<usize>,
    /// From where to where a line of its own would be inside something: a group, a condition, a call.
    inside: Vec<(usize, usize)>,
}

/// How much of a line is kept. Nobody writes one this long, and an edit to one finds another text.
const LONGEST_LINE: usize = 10_000;

impl ReadFile {
    pub(crate) fn new(path: &str, text: String) -> Self {
        let breaks = text.bytes().enumerate().filter(|(_, byte)| *byte == b'\n');
        let lines = std::iter::once(0).chain(breaks.map(|(at, _)| at + 1));
        ReadFile {
            path: path.to_string(),
            lines: lines.collect(),
            text,
            inside: Vec::new(),
        }
    }

    /// 1-based, as every line here.
    pub(crate) fn line_at(&self, offset: usize) -> usize {
        self.lines.partition_point(|start| *start <= offset)
    }

    fn start_of(&self, line: usize) -> usize {
        self.lines[line - 1]
    }

    fn end_of(&self, line: usize) -> usize {
        self.lines.get(line).map_or(self.text.len(), |next| next - 1)
    }

    fn line(&self, line: usize) -> &str {
        &self.text[self.start_of(line)..self.end_of(line)]
    }

    fn is_inside(&self, offset: usize) -> bool {
        self.inside
            .iter()
            .any(|(from, to)| *from < offset && offset < *to)
    }

    pub(crate) fn place(&self, line: usize) -> Place {
        let text = self.line(line);
        let mut length = text.len().min(LONGEST_LINE);
        while !text.is_char_boundary(length) {
            length -= 1;
        }
        Place {
            file: self.path.clone(),
            line: line as u32,
            text: text[..length].to_string(),
        }
    }
}

/// A line of one of the files read.
#[derive(Debug, Clone, Copy)]
struct Spot {
    file: usize,
    line: usize,
}

/// What is open where the walk has come to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Open {
    Brace,
    /// `\begingroup`, `\bgroup` or an environment.
    Group,
    Condition,
}

/// What another line can stand after: a `\usepackage`, or a whole `\if … \fi` that holds one.
struct Unit {
    file: usize,
    first: usize,
    last: usize,
    packages: Vec<String>,
}

/// What a walk through the settings, in the order LaTeX reads them, has come to.
struct Reading<'a> {
    project_dir: &'a Path,
    /// What an `\input` is relative to: the folder of the root file.
    base_dir: PathBuf,
    settings: Settings,
    /// Where `\begin{document}` was met: everything after it is the document.
    begun: Option<Spot>,
    /// The last line of `\documentclass`.
    class_end: Option<Spot>,
    files: Vec<ReadFile>,
    open: Vec<Open>,
    /// The outermost condition that is open: where it begins, and what is loaded in it.
    condition: Option<(Spot, Vec<String>)>,
    units: Vec<Unit>,
}

impl Reading<'_> {
    fn file(&mut self, path: &str, depth: usize) {
        let Some(text) = text_of(&self.project_dir.join(path)) else {
            return;
        };
        self.settings.files.push(path.to_string());
        let file = self.files.len();
        self.files.push(ReadFile::new(path, text.clone()));
        let mut inside_from = None;
        let mut named = Named::default();
        for command in tokens(&text) {
            if named.takes(&text, &command) {
                continue;
            }
            let line = self.files[file].line_at(command.from);
            let spot = Spot { file, line };
            self.open_or_close(&text, &command, spot);
            match (inside_from, self.open.is_empty()) {
                (None, false) => inside_from = Some(command.from),
                (Some(from), true) => {
                    self.files[file].inside.push((from, command.to));
                    inside_from = None;
                }
                _ => {}
            }
            match command.name {
                "documentclass" if self.settings.class.is_none() => {
                    self.class(&text, &command, spot);
                }
                "usepackage" | "RequirePackage" => self.package(&text, &command, spot),
                "setdefaultlanguage" | "setmainlanguage" => {
                    if let Some((language, _, _)) = call(&text, &command) {
                        self.settings.language = Some(language.trim().to_string());
                    }
                }
                "graphicspath" if self.begun.is_none() => {
                    if let Some((folders, _)) = braced(&text, command.to) {
                        self.settings.graphics_paths = groups_in(folders);
                    }
                }
                "begin" if begins_document(&text, &command) => self.begun = Some(spot),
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
                // In a condition it may not be run: a guard against reading the file twice.
                "endinput" if self.open.is_empty() => break,
                _ => {}
            }
            if self.begun.is_some() {
                break;
            }
        }
        if let Some(from) = inside_from {
            self.files[file].inside.push((from, usize::MAX));
        }
    }

    /// Keeps count of what is open.
    fn open_or_close(&mut self, text: &str, command: &Command, spot: Spot) {
        match command.name {
            "{" => self.open.push(Open::Brace),
            "}" => {
                // With it ends what was begun inside: a definition may hold half of a condition.
                if let Some(at) = self.open.iter().rposition(|open| *open == Open::Brace) {
                    self.open.truncate(at);
                }
            }
            "begingroup" | "bgroup" => self.open.push(Open::Group),
            "begin" if !begins_document(text, command) => self.open.push(Open::Group),
            "endgroup" | "egroup" | "end" if self.open.last() == Some(&Open::Group) => {
                self.open.pop();
            }
            "fi" if self.open.last() == Some(&Open::Condition) => {
                self.open.pop();
                if self.open.is_empty() {
                    self.end_condition(spot);
                }
            }
            _ if is_condition(text, command) => {
                if self.open.is_empty() {
                    self.condition = Some((spot, Vec::new()));
                }
                self.open.push(Open::Condition);
            }
            _ => {}
        }
    }

    fn end_condition(&mut self, end: Spot) {
        let Some((begin, packages)) = self.condition.take() else {
            return;
        };
        // One that begins in another file is no place to stand after.
        if begin.file == end.file && !packages.is_empty() {
            self.units.push(Unit {
                file: end.file,
                first: begin.line,
                last: end.line,
                packages,
            });
        }
    }

    fn class(&mut self, text: &str, command: &Command, spot: Spot) {
        let Some((name, options, end)) = call(text, command) else {
            return;
        };
        let file = &self.files[spot.file];
        self.class_end = Some(Spot {
            line: file.line_at(end - 1),
            ..spot
        });
        self.settings.class = Some(Class {
            name: name.trim().to_string(),
            options,
            place: file.place(spot.line),
        });
        self.class_loads(name.trim(), 1);
    }

    fn package(&mut self, text: &str, command: &Command, spot: Spot) {
        if self.settings.packages.len() >= MOST_PACKAGES {
            return;
        }
        let Some((names, given, end)) = call(text, command) else {
            return;
        };
        let names = options(names);
        for name in &names {
            if name == "babel" {
                self.settings.language = language_in(&given);
            }
            self.settings.packages.push(Package {
                name: name.clone(),
                options: given.clone(),
                place: self.files[spot.file].place(spot.line),
            });
            self.package_loads(name, 1);
        }
        if self.open.iter().any(|open| *open != Open::Condition) {
            return;
        }
        let file = &mut self.files[spot.file];
        file.inside.push((command.from, end));
        if let Some((_, packages)) = &mut self.condition {
            packages.extend(names);
        } else if self.settings.class.is_some() {
            // Before the class only `\RequirePackage` is allowed, and nothing is added there.
            self.units.push(Unit {
                file: spot.file,
                first: spot.line,
                last: file.line_at(end - 1),
                packages: names,
            });
        }
    }

    fn class_loads(&mut self, name: &str, depth: usize) {
        for (_, packages) in LOADED_BY_CLASS.iter().filter(|(class, _)| *class == name) {
            for package in packages.split(' ') {
                self.is_new(package);
            }
        }
        self.style_loads(name, "cls", depth);
    }

    fn package_loads(&mut self, name: &str, depth: usize) {
        if self.is_new(name) {
            self.style_loads(name, "sty", depth);
        }
    }

    /// Adds a name to what is loaded, and answers whether it was not there.
    fn is_new(&mut self, name: &str) -> bool {
        let is_new = !self.settings.loaded.iter().any(|loaded| loaded == name);
        if is_new {
            self.settings.loaded.push(name.to_string());
        }
        is_new
    }

    /// What a `.sty` or `.cls` of the document's own loads.
    fn style_loads(&mut self, name: &str, extension: &str, depth: usize) {
        if depth > STYLE_DEPTH || !is_literal_argument(name) {
            return;
        }
        let file_name = format!("{name}.{extension}");
        let Some(text) = resolve_include_argument(self.project_dir, &self.base_dir, &file_name)
            .and_then(|path| text_of(&self.project_dir.join(path)))
        else {
            return;
        };
        for command in commands(&text) {
            let Some((names, _, _)) = call(&text, &command) else {
                continue;
            };
            match command.name {
                "usepackage" | "RequirePackage" | "RequirePackageWithOptions" => {
                    for name in options(names) {
                        self.package_loads(&name, depth + 1);
                    }
                }
                "LoadClass" | "LoadClassWithOptions" => self.class_loads(names.trim(), depth + 1),
                _ => {}
            }
        }
    }

    /// Where a line goes that must come before these packages: after the last package before them, in the
    /// file that has the most, or else above the first of them, or above `\begin{document}`.
    fn add_at(&self, before: &[&str]) -> Option<AddAt> {
        let begun = self.begun?;
        // In a group that never ends, nothing can be said to be outside it.
        if self.open.iter().any(|open| *open != Open::Condition) {
            return None;
        }
        let found = if self.open.is_empty() {
            self.beside_a_package(before)
        } else {
            None
        };
        found
            .filter(|(spot, side)| self.is_safe(*spot, *side))
            .or_else(|| {
                let spot = self.above_its_comments(begun);
                // Of the condition it may be in, nothing else is known.
                self.is_between(spot, Side::Before)
                    .then_some((spot, Side::Before))
            })
            .map(|(spot, side)| AddAt {
                place: self.files[spot.file].place(spot.line),
                side,
            })
    }

    fn beside_a_package(&self, before: &[&str]) -> Option<(Spot, Side)> {
        let is_later = |unit: &Unit| unit.packages.iter().any(|name| before.contains(&name.as_str()));
        let limit = self.units.iter().position(is_later);
        let (earlier, rest) = self.units.split_at(limit.unwrap_or(self.units.len()));
        // Of several files with as many, the one read first, and the root is read first.
        let most = (0..self.files.len())
            .rev()
            .max_by_key(|file| self.units.iter().filter(|unit| unit.file == *file).count())?;
        let limit = rest.first();
        let after = earlier
            .iter()
            .rev()
            .filter(|unit| unit.file == most)
            // After one that ends on the line where a later package begins is after that package too.
            .find(|unit| limit.is_none_or(|limit| unit.file != limit.file || unit.last < limit.first));
        if let Some(Unit { file, last, .. }) = after {
            let spot = Spot {
                file: *file,
                line: *last,
            };
            return Some((spot, Side::After));
        }
        let limit = limit?;
        let spot = Spot {
            file: limit.file,
            line: limit.first,
        };
        Some((self.above_its_comments(spot), Side::Before))
    }

    /// The first of the comment lines that stand right over a line, which are about it.
    fn above_its_comments(&self, mut spot: Spot) -> Spot {
        let file = &self.files[spot.file];
        while spot.line > 1 && file.line(spot.line - 1).trim_start().starts_with('%') {
            spot.line -= 1;
        }
        spot
    }

    fn is_safe(&self, spot: Spot, side: Side) -> bool {
        let file = &self.files[spot.file];
        let offset = match side {
            Side::After => file.end_of(spot.line),
            Side::Before => file.start_of(spot.line),
        };
        !file.is_inside(offset) && self.is_between(spot, side)
    }

    /// After the class and before the document, where they are in the same file.
    fn is_between(&self, spot: Spot, side: Side) -> bool {
        // The last line that would stand above the new one.
        let above = spot.line - usize::from(side == Side::Before);
        let is_after_class = self
            .class_end
            .is_none_or(|end| end.file != spot.file || end.line <= above);
        let is_before_document = self
            .begun
            .is_none_or(|begun| begun.file != spot.file || above < begun.line);
        is_after_class && is_before_document
    }
}

/// Follows the commands that another one names instead of running them: the second of `\newif\ifdraft`.
#[derive(Default)]
struct Named {
    /// How many may still be named, each right after the one before.
    left: usize,
    end: usize,
}

impl Named {
    fn takes(&mut self, text: &str, command: &Command) -> bool {
        let is_next = |c: char| matches!(c, ' ' | '=' | '*');
        let is_named = self.left > 0 && text[self.end..command.from].chars().all(is_next);
        self.left = match command.name {
            _ if is_named => self.left - 1,
            "let" | "ifx" => 2,
            "newif" | "def" | "edef" | "gdef" | "xdef" | "newcommand" | "renewcommand" | "providecommand"
            | "ifdefined" => 1,
            _ => 0,
        };
        self.end = command.to;
        is_named && command.name != "{" && command.name != "}"
    }
}

pub(crate) fn is_condition(text: &str, command: &Command) -> bool {
    command.name.starts_with("if")
        && !matches!(command.name, "iff" | "ifthenelse")
        && !text[command.to..].starts_with('{')
}

pub(crate) fn begins_document(text: &str, command: &Command) -> bool {
    braced(text, command.to).is_some_and(|(name, _)| name == "document")
}

/// The argument of `\usepackage[…]{…}[…]` and its like, its options, and the offset past the whole.
pub(crate) fn call<'a>(text: &'a str, command: &Command) -> Option<(&'a str, Vec<String>, usize)> {
    let (given, after) = match bracketed(text, command.to) {
        Some((inside, after)) => (options(inside), after),
        None => (Vec::new(), command.to),
    };
    let (argument, after) = braced(text, after)?;
    let end = bracketed(text, after).map_or(after, |(_, after)| after);
    Some((argument, given, end))
}

/// The `{…}` groups of `\graphicspath`'s argument, each one's text: `{a/}{b/}` gives `a/` and `b/`.
fn groups_in(argument: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some((inside, after)) = braced(argument, at) {
        found.push(inside.trim().to_string());
        at = after;
    }
    found
}

/// `main=`, or else the last option that is a language.
fn language_in(options: &[String]) -> Option<String> {
    let main = options.iter().find_map(|option| option.strip_prefix("main="));
    let is_language = |option: &&String| LANGUAGES.split_whitespace().any(|known| known == *option);
    let last = || options.iter().rfind(is_language).map(String::as_str);
    main.or_else(last).map(|language| language.trim().to_string())
}

/// The languages `babel` or a class may be given. One that is not here is not told from another option,
/// and then the document's language is not known.
const LANGUAGES: &str = "afrikaans american australian austrian basque brazil brazilian british bulgarian \
    canadian catalan croatian czech danish dutch english esperanto estonian finnish francais french galician \
    german germanb greek hungarian icelandic indonesian irish italian latin latvian lithuanian magyar mexican \
    naustrian newzealand ngerman norsk nswissgerman nynorsk polish portuges portuguese romanian russian \
    serbian slovak slovene spanish swedish swissgerman turkish UKenglish ukrainian USenglish welsh";

fn has_a_chapter(text: &str) -> bool {
    commands(text).any(|command| {
        command.name == "chapter" && text[command.to..].trim_start().starts_with(['{', '[', '*'])
    })
}

/// A file as an editor's buffer has it, or `None` if it cannot be read. Bytes that are not UTF-8 do not
/// matter here: every command is ASCII.
pub(crate) fn text_of(path: &Path) -> Option<String> {
    let text = String::from_utf8_lossy(&fs::read(path).ok()?).into_owned();
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    Some(text.replace("\r\n", "\n").replace('\r', "\n"))
}

// ---------------------------------------------------------------------------
// Commands, and what follows them
// ---------------------------------------------------------------------------

/// A command word, such as `\input`, outside comments and what is printed letter by letter. [`tokens`]
/// has one for each brace too, whose name is the brace.
#[derive(Debug)]
pub(crate) struct Command<'a> {
    pub(crate) name: &'a str,
    /// Of its backslash.
    pub(crate) from: usize,
    /// Past its last letter.
    pub(crate) to: usize,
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

pub(crate) fn commands(text: &str) -> impl Iterator<Item = Command<'_>> {
    tokens(text).filter(|command| !matches!(command.name, "{" | "}"))
}

fn tokens(text: &str) -> impl Iterator<Item = Command<'_>> {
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
                b'{' | b'}' => {
                    let from = at;
                    at += 1;
                    let name = &text[from..at];
                    return Some(Command { name, from, to: at });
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
pub(crate) fn braced(text: &str, at: usize) -> Option<(&str, usize)> {
    enclosed(text, at, b'{', b'}')
}

/// The same for `[…]`, in which a `]` inside braces ends nothing.
pub(crate) fn bracketed(text: &str, at: usize) -> Option<(&str, usize)> {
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
pub(crate) fn options(inside: &str) -> Vec<String> {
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
    use super::Side::{After, Before};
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

    #[test]
    fn graphicspath_folders_are_read_in_order() {
        let settings = read("\\documentclass{article}\n\\usepackage{graphicx}\n\\graphicspath{{images/}{./plots/}}\n\\begin{document}\n\\end{document}");
        assert_eq!(settings.graphics_paths, ["images/", "./plots/"]);
        let none =
            read("\\documentclass{article}\n\\begin{document}\n\\graphicspath{{late/}}\n\\end{document}");
        assert!(none.graphics_paths.is_empty(), "only the settings say it");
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

    /// Where a line goes, as (file, line, side, the line that stands there).
    fn at(add_at: &Option<AddAt>) -> Option<(&str, u32, Side, &str)> {
        add_at.as_ref().map(|at| {
            let Place { file, line, text } = &at.place;
            (file.as_str(), *line, at.side, text.as_str())
        })
    }

    /// The same in a document of one file, without the file.
    fn line_for(main: &str) -> Option<(u32, Side)> {
        let settings = read(main);
        at(&settings.add_at).map(|(_, line, side, _)| (line, side))
    }

    fn line_for_hyperref(main: &str) -> Option<(u32, Side)> {
        let settings = read(main);
        at(&settings.add_hyperref_at).map(|(_, line, side, _)| (line, side))
    }

    #[test]
    fn each_template_says_where_a_line_goes() {
        let of = |name: &str| {
            let settings = read_folder(&format!("templates/{name}"));
            at(&settings.add_at).map(|(file, line, side, _)| (file.to_string(), line, side))
        };
        let expected = |file: &str, line, side| Some((file.to_string(), line, side));
        assert_eq!(of("essay"), expected("main.tex", 7, Before));
        assert_eq!(of("cv"), expected("main.tex", 6, After));
        assert_eq!(of("slides"), expected("main.tex", 10, Before));
        // graphicx; lines 7 and 8 are the comment of hyperref
        assert_eq!(of("thesis"), expected("preamble.tex", 6, After));
    }

    #[test]
    fn hyperref_goes_before_cleveref_and_after_the_rest() {
        let main = "\\documentclass{article}
\\usepackage{a}
% about the next line
% and this too
\\usepackage{cleveref}
\\usepackage{b}
\\begin{document}";
        assert_eq!(line_for_hyperref(main), Some((2, After)));
        assert_eq!(line_for(main), Some((2, After)));
        let alone = main.replace("\\usepackage{a}\n", "");
        assert_eq!(line_for_hyperref(&alone), Some((2, Before)));
        assert_eq!(line_for(&alone), Some((2, Before)));
        // Another line goes above hyperref; hyperref's own would not be asked for.
        let main = "\\documentclass{article}\n\\usepackage{a}\n\\usepackage{b,hyperref}\n\\usepackage{c}\n\\begin{document}";
        assert_eq!(line_for(main), Some((2, After)));
        assert_eq!(line_for_hyperref(main), Some((4, After)));
    }

    #[test]
    fn the_file_with_most_packages_is_the_one_and_the_root_wins_a_tie() {
        let place = |main: &str, set: &str| {
            let files = [("main.tex", main), ("set.tex", set)];
            let settings = read_files(&files);
            let found = at(&settings.add_at).map(|(file, line, _, _)| (file.to_string(), line));
            found.unwrap()
        };
        let main = "\\documentclass{a}\n\\usepackage{x}\n\\input{set}\n\\begin{document}";
        assert_eq!(place(main, "\\usepackage{y}"), ("main.tex".to_string(), 2));
        assert_eq!(
            place(main, "\\usepackage{y}\n\\usepackage{z}"),
            ("set.tex".to_string(), 2)
        );
        // hyperref is read before set.tex is: a line there would come after it.
        let main = "\\documentclass{a}\n\\usepackage{hyperref}\n\\input{set}\n\\begin{document}";
        assert_eq!(
            place(main, "\\usepackage{y}\n\\usepackage{z}"),
            ("main.tex".to_string(), 2)
        );
    }

    const LETTERS: &str = "\\usepackage{iftex}
\\iftutex
  \\usepackage{fontspec}
  \\setmainfont{texgyretermes}[Extension=.otf]
\\else
  \\usepackage[T1]{fontenc}
\\fi
";

    #[test]
    fn never_inside_a_condition_or_a_group() {
        let around = |inside: &str| format!("\\documentclass{{a}}\n{inside}\\begin{{document}}");
        assert_eq!(line_for(&around(LETTERS)), Some((8, After)));
        // Only the group has one: it is no unit, and the line goes before \begin{document}.
        for inside in [
            "\\AtBeginDocument{\\usepackage{x}}\n",
            "\\newcommand{\\x}{\n\\usepackage{x}\n}\n",
            "\\begingroup\n\\usepackage{x}\n\\endgroup\n",
            "\\newcommand{\\x}{\\end{y}\n\\usepackage{x}\n}\n",
            "\\newcommand{\\x}{\\fi\n\\usepackage{x}\n}\n",
            "\\iftrue\n\\fi\n",
            "\\ifbool{x}{\\usepackage{x}}{}\n",
            "\\ifthenelse{\\equal{a}{b}}{\\usepackage{x}}{}\n",
        ] {
            let main = around(inside);
            let begin = main.matches('\n').count() as u32 + 1;
            assert_eq!(line_for(&main), Some((begin, Before)), "{inside}");
        }
        // The line after the last package is inside what begins on the same line.
        let main = around("\\usepackage{x}\\newcommand{\\y}{%\n}\n");
        assert_eq!(line_for(&main), Some((4, Before)));
        // These begin no condition, so what follows them is in none.
        for inside in [
            "\\newif\\ifdraft\n",
            "\\newcommand\\ifdraft{x}\n",
            "\\newcommand{\\ifdraft}{x}\n",
            "\\newcommand{\\startit}{\\iftrue}\n",
            "\\let\\ifdraft=\\iffalse\n",
            "\\ifbool{x}{}{}\n",
            "\\IfFileExists{x}{}{}\n",
            "$a \\iff b$\n",
            "\\ifx\\ifdraft\\undefined\\fi\n",
            "\\newenvironment{x}{\\begin{y}}{\\end{y}}\n",
            "\\fi } \\end{x}\n",
        ] {
            let main = around(&format!("{inside}\\usepackage{{x}}\n"));
            assert_eq!(line_for(&main), Some((3, After)), "{inside}");
        }
    }

    #[test]
    fn a_condition_that_holds_a_file_holds_the_packages_of_that_file() {
        let settings = read_files(&[
            (
                "main.tex",
                "\\documentclass{a}\n\\iftrue\n\\input{set}\n\\fi\n\\begin{document}",
            ),
            ("set.tex", "\\usepackage{x}\n"),
        ]);
        assert_eq!(at(&settings.add_at), Some(("main.tex", 4, After, "\\fi")));
    }

    #[test]
    fn a_condition_that_ends_in_another_file_is_no_place() {
        let place = |main: &str, set: &str| {
            let settings = read_files(&[("main.tex", main), ("set.tex", set)]);
            at(&settings.add_at).map(|(file, line, side, _)| (file.to_string(), line, side))
        };
        let begin = |line| Some(("main.tex".to_string(), line, Before));
        let main = "\\documentclass{a}\n\\iftrue\n\\input{set}\n\\begin{document}";
        assert_eq!(place(main, "\\usepackage{x}\n\\fi\n"), begin(4));
        let main = "\\documentclass{a}\n\\input{set}\n\\fi\n\\begin{document}";
        assert_eq!(place(main, "\\usepackage{x}\\iftrue\n"), begin(4));
    }

    #[test]
    fn a_condition_that_never_ends_sends_it_before_begin_document() {
        assert_eq!(
            line_for("\\documentclass{a}\n\\usepackage{x}\n\\iftrue\n\\begin{document}"),
            Some((4, Before))
        );
        // In a group that never ends nothing can be said to be outside it.
        assert_eq!(
            line_for("\\documentclass{a}\n\\usepackage{x}\n\\begingroup\n\\begin{document}"),
            None
        );
    }

    #[test]
    fn a_call_over_three_lines_ends_on_its_last() {
        let settings = read("\\documentclass{a}\n\\usepackage[\n  x % y\n]{b} % here\n\\begin{document}");
        assert_eq!(at(&settings.add_at), Some(("main.tex", 4, After, "]{b} % here")));
        // The date of a package is a part of the call.
        let main = "\\documentclass{a}\n\\usepackage{b}%\n[2020/01/01]\n\\begin{document}";
        assert_eq!(line_for(main), Some((3, After)));
    }

    #[test]
    fn lines_that_hold_more_than_one_thing() {
        // After that line would be after \begin{document}; before it, before the class.
        assert_eq!(
            line_for("\\documentclass{a}\\usepackage{x}\\begin{document}"),
            None
        );
        assert_eq!(line_for("\\documentclass{a}\\begin{document}"), None);
        assert_eq!(
            line_for("\\documentclass{a}\n\\usepackage{x}\\begin{document}"),
            Some((2, Before))
        );
        assert_eq!(
            line_for("\\documentclass{a}\\usepackage{x}\n\\begin{document}"),
            Some((1, After))
        );
        // x and cleveref on one line: above it, not between them.
        let main = "\\documentclass{a}\n\\usepackage{x}\\usepackage{cleveref}\n\\begin{document}";
        assert_eq!(line_for_hyperref(main), Some((2, Before)));
        // What is loaded before the class is no place for a line.
        assert_eq!(
            line_for("\\RequirePackage{fix-cm}\n\\documentclass{a}\n\\begin{document}"),
            Some((3, Before))
        );
    }

    #[test]
    fn before_the_class_is_no_place_in_another_file_either() {
        let settings = read_files(&[
            ("main.tex", "\\input{set}\n\\documentclass{a}\n\\begin{document}"),
            ("set.tex", "\\RequirePackage{fix-cm}\n"),
        ]);
        assert_eq!(
            at(&settings.add_at),
            Some(("main.tex", 3, Before, "\\begin{document}"))
        );
    }

    #[test]
    fn a_class_that_loads_itself_ends_and_so_do_five_files() {
        let style = |n: u32| (format!("s{n}.sty"), format!("\\RequirePackage{{s{}}}", n + 1));
        let styles: Vec<_> = (1..9).map(style).collect();
        let mut files = vec![
            ("main.tex", "\\documentclass{ours}\\usepackage{s1}"),
            ("ours.cls", "\\LoadClass{ours}"),
        ];
        files.extend(styles.iter().map(|(name, text)| (name.as_str(), text.as_str())));
        let loaded = read_files(&files).loaded;
        assert!(loaded.contains(&"s6".to_string()));
        assert!(!loaded.contains(&"s7".to_string()));
    }

    #[test]
    fn what_the_class_or_a_sty_of_ours_loads_is_loaded() {
        assert!(read("\\documentclass{beamer}")
            .loaded
            .contains(&"hyperref".to_string()));
        assert!(!read("\\documentclass{article}")
            .loaded
            .contains(&"hyperref".to_string()));
        let settings = read_files(&[
            (
                "main.tex",
                "\\documentclass{ours}\n\\usepackage{mine, graphicx}\n\\begin{document}",
            ),
            ("ours.cls", "\\LoadClassWithOptions{moderncv}"),
            ("mine.sty", "\\RequirePackage[normalem]{ulem}\\usepackage{other}"),
            ("other.sty", "\\RequirePackage{mine}\\RequirePackage{deep}"),
        ]);
        for name in ["mine", "graphicx", "ulem", "other", "deep", "hyperref"] {
            assert!(settings.loaded.contains(&name.to_string()), "{name}");
        }
        let once: std::collections::HashSet<_> = settings.loaded.iter().collect();
        assert_eq!(once.len(), settings.loaded.len());
        // Only the document's own calls are its packages.
        let names: Vec<_> = settings.packages.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["mine", "graphicx"]);
        assert_eq!(settings.files, ["main.tex"]);
    }

    #[test]
    fn a_package_says_its_options_and_its_line() {
        let settings = read("\\documentclass{a}\n\\usepackage[b, c={d,e}]{f}");
        assert_eq!(settings.packages[0].options, ["b", "c={d,e}"]);
        assert_eq!(settings.packages[0].place.line, 2);
    }

    #[test]
    fn a_package_in_a_comment_or_verbatim_is_not() {
        let settings = read(
            "\\documentclass{a}\n% \\usepackage{b}\n\\begin{filecontents}{x}\n\\usepackage{c}\n\\end{filecontents}\n\\begin{document}\\usepackage{d}",
        );
        assert!(settings.loaded.is_empty());
        assert!(settings.packages.is_empty());
        assert_eq!(
            at(&settings.add_at),
            Some(("main.tex", 6, Before, "\\begin{document}\\usepackage{d}"))
        );
    }

    #[test]
    fn crlf_and_a_byte_order_mark_are_not_in_a_places_text() {
        let settings = read("\u{feff}\\documentclass{a}\r\n\\begin{document}\r\nwords");
        assert_eq!(
            at(&settings.add_at),
            Some(("main.tex", 2, Before, "\\begin{document}"))
        );
        assert_eq!(settings.class.unwrap().place.text, "\\documentclass{a}");
    }

    #[test]
    fn without_begin_document_there_is_no_place() {
        let settings = read("\\documentclass{a}\n\\usepackage{b}\n");
        assert_eq!(settings.add_at, None);
        assert_eq!(settings.add_hyperref_at, None);
    }

    #[test]
    fn the_language_is_the_main_one() {
        let language =
            |line: &str| read(&format!("\\documentclass{{a}}\n{line}\n\\begin{{document}}")).language;
        assert_eq!(language("\\usepackage[english,brazil]{babel}").unwrap(), "brazil");
        assert_eq!(
            language("\\usepackage[english,main=german,french,shorthands=off]{babel}").unwrap(),
            "german"
        );
        assert_eq!(
            language("\\usepackage{polyglossia}\n\\setmainlanguage[variant=brazilian]{portuguese}").unwrap(),
            "portuguese"
        );
        assert_eq!(
            language("\\usepackage{polyglossia}\\setdefaultlanguage{french}").unwrap(),
            "french"
        );
        assert_eq!(language("\\usepackage{babel}"), None);
        let of_class = read("\\documentclass[12pt,english,brazil,twoside]{abntex2}");
        assert_eq!(of_class.language.unwrap(), "brazil");
    }

    #[test]
    fn a_guard_at_the_top_of_a_file_ends_nothing() {
        let settings = read_files(&[
            ("main.tex", "\\documentclass{a}\n\\input{set}\n\\begin{document}"),
            ("set.tex", "\\ifdefined\\seen\\endinput\\fi\n\\usepackage{b}"),
        ]);
        assert_eq!(settings.packages.len(), 1);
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
        let many = "\\usepackage{a}\\iftrue{".repeat(40_000);
        let settings = read(&format!(
            "\\documentclass{{article}}\n{many}\n\\begin{{document}}"
        ));
        assert_eq!(settings.packages.len(), MOST_PACKAGES);
        assert_eq!(settings.packages[0].place.text.len(), LONGEST_LINE);
        let many = "\\usepackage{a}\n".repeat(40_000);
        read(&format!(
            "\\documentclass{{article}}\n{many}\n\\begin{{document}}"
        ));
        assert!(started.elapsed().as_secs() < 4, "{:?}", started.elapsed());
    }
}
