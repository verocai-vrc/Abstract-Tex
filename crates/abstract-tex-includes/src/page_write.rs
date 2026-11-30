//! What the *Page* window writes (S18.18): a class option in its place among the others; `geometry` and
//! `\geometry{…}`; `setspace` and `\onehalfspacing`; and, for the letters, a block of the app's own that
//! builds on every engine. [`crate::page`] reads; this writes what was changed, and nothing else.
//!
//! Where a line goes: after the package it needs and after what sets that thing now, else where a line
//! of the settings goes ([`Settings::add_at`]); never inside a condition or a group. What was there and is
//! not the app's own stays. The plan is tried on a copy of the files and read again: unless the copy then
//! says what was chosen, nothing is written, and the answer is the place that wins instead.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Deserializer, Serialize};

use crate::page::{
    is_a_paper, paper_of, read_page, size_of, split, Family, Letters, Margins, Paper, Reading, Spacing,
};
use crate::settings::{braced, bracketed, commands, line_to_stand_after, text_of};
use crate::{read_settings, Page, Place, Settings, Side};

/// What the window changed. `None`: left as it is. In letters, `Some(None)` is "as the class has them".
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageChange {
    #[serde(default, deserialize_with = "given")]
    pub letters: Option<Option<Letters>>,
    #[serde(default)]
    pub size: Option<u8>,
    #[serde(default)]
    pub spacing: Option<Spacing>,
    #[serde(default)]
    pub paper: Option<Paper>,
    #[serde(default)]
    pub margins: Option<Margins>,
}

/// A field that is there, even as `null`, is `Some`: `null` letters are a choice, not "untouched".
fn given<'de, D: Deserializer<'de>, T: Deserialize<'de>>(field: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(field).map(Some)
}

/// One change to one file, as the editor makes it (`src/lib/document.ts`): `expected` must still stand at
/// `line`, and `text` goes before it, after it, or in its place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LineEdit {
    pub file: String,
    /// 1-based: where `expected` begins.
    pub line: u32,
    /// One line or several.
    pub expected: String,
    pub text: String,
    pub how: How,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum How {
    After,
    Before,
    Replace,
}

/// Why nothing is written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "why", content = "what", rename_all = "camelCase")]
pub enum PageRefusal {
    /// What is written here would not take: this line says otherwise, and wins.
    SetIn(Place),
    /// A file of the settings could not be read.
    Unreadable(String),
    /// No line of the settings is a safe place to write after.
    NoPlace,
}

/// The edits that make the document's page what was chosen, each file's from its last line up, so that
/// they can be made one after the other as they are; or why none can be.
pub fn plan_page(
    project_dir: &Path,
    settings: &Settings,
    page: &Page,
    change: &PageChange,
) -> Result<Vec<LineEdit>, PageRefusal> {
    let (Some(class), Some(root)) = (&settings.class, settings.files.first()) else {
        return Err(PageRefusal::NoPlace);
    };
    if !page.known_class {
        return Err(PageRefusal::SetIn(class.place.clone()));
    }
    let mut texts = HashMap::new();
    for file in &settings.files {
        let text = text_of(&project_dir.join(file)).ok_or_else(|| PageRefusal::Unreadable(file.clone()))?;
        texts.insert(file.clone(), text);
    }
    // A margin is written as it reads back: to two places.
    let change = PageChange {
        margins: change.margins.map(|margins| Margins {
            left: two_places(margins.left),
            right: two_places(margins.right),
            top: two_places(margins.top),
            bottom: two_places(margins.bottom),
        }),
        ..change.clone()
    };

    let mut plan = Plan {
        project_dir,
        root: Path::new(root),
        settings,
        texts: &texts,
        family: Family::of(&class.name),
        planned: Vec::new(),
    };
    plan.class_options(&class.place, page, &change)?;
    if let Some(spacing) = change.spacing {
        offered(&page.spacing, &class.place)?;
        plan.spacing(&page.spacing, spacing)?;
    }
    if let Some(margins) = change.margins {
        offered(&page.margins, &class.place)?;
        plan.margins(&page.margins, margins)?;
    }
    if let Some(letters) = change.letters {
        offered(&page.letters, &class.place)?;
        plan.letters(&page.letters, letters)?;
    }
    let edits = plan.edits();
    try_on_a_copy(&texts, root, &edits, &change, &class.place)?;
    Ok(edits)
}

/// Makes edits as the editor does, one after the other; `None` if one of them does not find its line.
pub fn apply_line_edits(text: &str, edits: &[&LineEdit]) -> Option<String> {
    let mut text = text.to_string();
    for edit in edits {
        let lines: Vec<&str> = text.split('\n').collect();
        let start = (edit.line as usize).checked_sub(1)?;
        let is_there = edit
            .expected
            .split('\n')
            .enumerate()
            .all(|(i, wanted)| lines.get(start + i) == Some(&wanted));
        if !is_there {
            return None;
        }
        let from: usize = lines[..start].iter().map(|line| line.len() + 1).sum();
        let to = from + edit.expected.len();
        text = match edit.how {
            How::Before => format!("{}{}\n{}", &text[..from], edit.text, &text[from..]),
            How::After => format!("{}\n{}{}", &text[..to], edit.text, &text[to..]),
            How::Replace => format!("{}{}{}", &text[..from], edit.text, &text[to..]),
        };
    }
    Some(text)
}

fn two_places(cm: f32) -> f32 {
    (cm * 100.0).round() / 100.0
}

/// A choice of something the class does not have is refused at the class.
fn offered<T>(reading: &Reading<T>, class: &Place) -> Result<(), PageRefusal> {
    match reading {
        Reading::NotOffered => Err(PageRefusal::SetIn(class.clone())),
        _ => Ok(()),
    }
}

/// Where what is read now is said, if a line says it.
fn place_of<T>(reading: &Reading<T>) -> Option<&Place> {
    match reading {
        Reading::Set { place, .. } | Reading::Own { place } => Some(place),
        _ => None,
    }
}

/// One change, before the changes are put together into edits.
struct Planned {
    file: String,
    /// 1-based.
    line: usize,
    kind: Kind,
}

enum Kind {
    /// `lines` lines from `line` on become `text`.
    Replace {
        lines: usize,
        text: String,
    },
    Insert {
        side: Side,
        text: String,
    },
}

struct Plan<'a> {
    project_dir: &'a Path,
    root: &'a Path,
    settings: &'a Settings,
    texts: &'a HashMap<String, String>,
    family: Family,
    planned: Vec<Planned>,
}

impl Plan<'_> {
    fn line(&self, file: &str, line: usize) -> &str {
        self.texts
            .get(file)
            .and_then(|text| text.split('\n').nth(line.wrapping_sub(1)))
            .unwrap_or("")
    }

    fn replace(&mut self, place: &Place, text: String) {
        self.planned.push(Planned {
            file: place.file.clone(),
            line: place.line as usize,
            kind: Kind::Replace { lines: 1, text },
        });
    }

    /// Size and paper: options of the class, each in place of the one there, or after the others. A paper
    /// that another line says is changed in that line.
    fn class_options(&mut self, class: &Place, page: &Page, change: &PageChange) -> Result<(), PageRefusal> {
        let mut paper = change.paper;
        if let Some(chosen) = paper {
            offered(&page.paper, class)?;
            let elsewhere =
                place_of(&page.paper).filter(|place| (&place.file, place.line) != (&class.file, class.line));
            if let Some(place) = elsewhere {
                let line = self.line(&place.file, place.line as usize).to_string();
                if let Some(new) =
                    replace_option(&line, is_paper, |old| paper_token(old, chosen, self.family))
                {
                    self.replace(place, new);
                    paper = None;
                }
            }
        }
        if let Some(size) = change.size {
            offered(&page.size, class)?;
            if ![10, 11, 12].contains(&size) {
                return Err(PageRefusal::SetIn(class.clone()));
            }
        }
        if change.size.is_none() && paper.is_none() {
            return Ok(());
        }

        // The whole of `\documentclass[…]{…}` must be on its line: options over several lines are not
        // rewritten, for fear of breaking them.
        let line = self.line(&class.file, class.line as usize).to_string();
        let refused = || PageRefusal::SetIn(class.clone());
        let command = commands(&line)
            .find(|command| command.name == "documentclass")
            .ok_or_else(refused)?;
        let (inside, from) = match bracketed(&line, command.to) {
            Some((inside, _)) => (
                inside.to_string(),
                inside.as_ptr() as usize - line.as_ptr() as usize,
            ),
            None => (String::new(), usize::MAX),
        };
        let after_options = if from == usize::MAX {
            command.to
        } else {
            from + inside.len() + 1
        };
        braced(&line, after_options).ok_or_else(refused)?;
        if inside.contains('%') {
            return Err(refused());
        }

        let mut options = inside.clone();
        if let Some(size) = change.size {
            options = with_option(&options, is_size, |old| size_token(old, size, self.family));
        }
        if let Some(chosen) = paper {
            options = with_option(&options, is_paper, |old| paper_token(old, chosen, self.family));
        }
        let new = if from == usize::MAX {
            format!("{}[{}]{}", &line[..command.to], options, &line[command.to..])
        } else {
            format!("{}{}{}", &line[..from], options, &line[from + inside.len()..])
        };
        self.replace(class, new);
        Ok(())
    }

    fn spacing(&mut self, now: &Reading<Spacing>, to: Spacing) -> Result<(), PageRefusal> {
        let word = spacing_word(to);
        if let Reading::Set { place, .. } = now {
            let line = self.line(&place.file, place.line as usize).to_string();
            let is_spacing = |w: &str| {
                [Spacing::Single, Spacing::OneAndAHalf, Spacing::Double]
                    .iter()
                    .any(|each| w.trim_start_matches('\\') == spacing_word(*each))
            };
            let new = replace_option(&line, is_spacing, |old| {
                if old.is_some_and(|old| old.starts_with('\\')) {
                    format!("\\{word}")
                } else {
                    word.to_string()
                }
            });
            if let Some(new) = new {
                self.replace(place, new);
                return Ok(());
            }
        }
        let text = format!("{}\\{word}", self.loading("setspace"));
        self.add(text, Some("setspace"), place_of(now))
    }

    fn margins(&mut self, now: &Reading<Option<Margins>>, to: Margins) -> Result<(), PageRefusal> {
        let written = format!(
            "\\geometry{{left={}cm,right={}cm,top={}cm,bottom={}cm}}",
            to.left, to.right, to.top, to.bottom
        );
        if let Reading::Set { place, .. } = now {
            let line = self.line(&place.file, place.line as usize).to_string();
            let trimmed = line.trim_start();
            let is_alone = trimmed.starts_with("\\geometry{")
                && braced(trimmed, "\\geometry".len())
                    .is_some_and(|(_, end)| trimmed[end..].trim().is_empty());
            if is_alone {
                let indent = &line[..line.len() - trimmed.len()];
                self.replace(place, format!("{indent}{written}"));
                return Ok(());
            }
        }
        let text = format!("{}{written}", self.loading("geometry"));
        self.add(text, Some("geometry"), place_of(now))
    }

    fn letters(&mut self, now: &Reading<Option<Letters>>, to: Option<Letters>) -> Result<(), PageRefusal> {
        match (self.our_block(), to) {
            (Some((file, line, lines)), Some(letters)) => self.planned.push(Planned {
                file,
                line,
                kind: Kind::Replace {
                    lines,
                    text: letters_block(letters),
                },
            }),
            // Taken away with the line above it, which stays: no empty line is left where it was.
            (Some((file, line, lines)), None) if line > 1 => {
                let above = self.line(&file, line - 1).to_string();
                self.planned.push(Planned {
                    file,
                    line: line - 1,
                    kind: Kind::Replace {
                        lines: lines + 1,
                        text: above,
                    },
                });
            }
            (Some((file, line, lines)), None) => {
                let below = self.line(&file, line + lines).to_string();
                self.planned.push(Planned {
                    file,
                    line,
                    kind: Kind::Replace {
                        lines: lines + 1,
                        text: below,
                    },
                });
            }
            (None, Some(letters)) => self.add(letters_block(letters), None, place_of(now))?,
            // Nothing of the app's to take away: what the document has stays, and the copy says so.
            (None, None) => {}
        }
        Ok(())
    }

    /// The app's own Letters block, as it wrote it: its file, first line and number of lines.
    fn our_block(&self) -> Option<(String, usize, usize)> {
        for file in &self.settings.files {
            let text = self.texts.get(file)?;
            for letters in [Letters::Times, Letters::Palatino, Letters::Helvetica] {
                let block = letters_block(letters);
                let mut from = 0;
                while let Some(found) = text[from..].find(&block) {
                    let at = from + found;
                    let end = at + block.len();
                    let is_lines = (at == 0 || text.as_bytes()[at - 1] == b'\n')
                        && (end == text.len() || text.as_bytes()[end] == b'\n');
                    if is_lines {
                        let line = text[..at].matches('\n').count() + 1;
                        return Some((file.clone(), line, block.split('\n').count()));
                    }
                    from = at + 1;
                }
            }
        }
        None
    }

    /// `\usepackage{name}` and a line break, unless the document or its class loads it already.
    fn loading(&self, name: &str) -> String {
        if self.settings.loaded.iter().any(|loaded| loaded == name) {
            String::new()
        } else {
            format!("\\usepackage{{{name}}}\n")
        }
    }

    /// New lines: after the package they need and after what sets that thing now, if a line can stand
    /// there; else where a line of the settings goes.
    fn add(&mut self, text: String, needs: Option<&str>, now: Option<&Place>) -> Result<(), PageRefusal> {
        let class = self.settings.class.as_ref().map(|class| &class.place);
        let package = needs.and_then(|name| {
            self.settings
                .packages
                .iter()
                .rev()
                .find(|package| package.name == name)
                .map(|package| &package.place)
        });
        let setter = now
            .filter(|place| Some((&place.file, place.line)) != class.map(|class| (&class.file, class.line)));
        let anchor = match (package, setter) {
            (Some(a), Some(b)) => Some(self.later(a, b)),
            (a, b) => a.or(b),
        };
        let outside = anchor.and_then(|place| line_to_stand_after(self.project_dir, self.root, place));
        if let Some(place) = outside {
            self.planned.push(Planned {
                file: place.file.clone(),
                line: place.line as usize,
                kind: Kind::Insert {
                    side: Side::After,
                    text,
                },
            });
            return Ok(());
        }
        let at = self.settings.add_at.as_ref().ok_or(PageRefusal::NoPlace)?;
        self.planned.push(Planned {
            file: at.place.file.clone(),
            line: at.place.line as usize,
            kind: Kind::Insert { side: at.side, text },
        });
        Ok(())
    }

    /// Of two lines, the one LaTeX reads later; of two files, the one read later.
    fn later<'p>(&self, a: &'p Place, b: &'p Place) -> &'p Place {
        let order = |place: &Place| {
            let file = self.settings.files.iter().position(|file| *file == place.file);
            (file, place.line)
        };
        if order(a) > order(b) {
            a
        } else {
            b
        }
    }

    /// The changes as edits: those at one line made one, and each file's from its last line up.
    fn edits(self) -> Vec<LineEdit> {
        let mut edits = Vec::new();
        for file in &self.settings.files {
            let mut replaces: Vec<(usize, usize, String)> = Vec::new();
            let mut inserts: Vec<(usize, Side, String)> = Vec::new();
            for planned in self.planned.iter().filter(|planned| planned.file == *file) {
                match &planned.kind {
                    Kind::Replace { lines, text } => replaces.push((planned.line, *lines, text.clone())),
                    Kind::Insert { side, text } => inserts.push((planned.line, *side, text.clone())),
                }
            }
            // A line written next to lines that are replaced goes into what replaces them.
            inserts.retain(|(line, side, text)| {
                let Some(replace) = replaces
                    .iter_mut()
                    .find(|(first, lines, _)| first <= line && *line < first + lines)
                else {
                    return true;
                };
                if *side == Side::Before && *line == replace.0 {
                    replace.2 = format!("{text}\n{}", replace.2);
                } else {
                    replace.2 = format!("{}\n{text}", replace.2);
                }
                false
            });
            let mut at_lines: Vec<usize> = inserts.iter().map(|(line, _, _)| *line).collect();
            at_lines.sort_unstable();
            at_lines.dedup();
            for line in at_lines {
                let joined = |side: Side| {
                    let texts: Vec<&str> = inserts
                        .iter()
                        .filter(|(at, each, _)| *at == line && *each == side)
                        .map(|(_, _, text)| text.as_str())
                        .collect();
                    (!texts.is_empty()).then(|| texts.join("\n"))
                };
                let original = self.line(file, line).to_string();
                match (joined(Side::Before), joined(Side::After)) {
                    (Some(before), Some(after)) => {
                        replaces.push((line, 1, format!("{before}\n{original}\n{after}")))
                    }
                    (Some(before), None) => edits.push(self.edit(file, line, 1, before, How::Before)),
                    (None, Some(after)) => edits.push(self.edit(file, line, 1, after, How::After)),
                    (None, None) => {}
                }
            }
            for (line, lines, text) in replaces {
                edits.push(self.edit(file, line, lines, text, How::Replace));
            }
        }
        // Within a file, from the last line up: an edit never moves the line of one still to be made.
        let order = |edit: &LineEdit| self.settings.files.iter().position(|file| *file == edit.file);
        edits.sort_by(|a, b| order(a).cmp(&order(b)).then(b.line.cmp(&a.line)));
        edits
    }

    fn edit(&self, file: &str, line: usize, lines: usize, text: String, how: How) -> LineEdit {
        let expected: Vec<&str> = (line..line + lines).map(|each| self.line(file, each)).collect();
        LineEdit {
            file: file.to_string(),
            line: line as u32,
            expected: expected.join("\n"),
            text,
            how,
        }
    }
}

/// Makes the edits on a copy of the settings' files, and reads the page of the copy: what was chosen must
/// be what it says, or the line that says otherwise is the answer.
fn try_on_a_copy(
    texts: &HashMap<String, String>,
    root: &str,
    edits: &[LineEdit],
    change: &PageChange,
    class: &Place,
) -> Result<(), PageRefusal> {
    let copy = tempfile::tempdir().map_err(|error| PageRefusal::Unreadable(error.to_string()))?;
    for (file, text) in texts {
        let mine: Vec<&LineEdit> = edits.iter().filter(|edit| edit.file == *file).collect();
        let changed = apply_line_edits(text, &mine).ok_or_else(|| PageRefusal::Unreadable(file.clone()))?;
        let path = copy.path().join(file);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| PageRefusal::Unreadable(error.to_string()))?;
        }
        fs::write(&path, changed).map_err(|error| PageRefusal::Unreadable(error.to_string()))?;
    }
    let settings = read_settings(copy.path(), Path::new(root));
    let page = read_page(copy.path(), &settings);
    let as_it_was = |refusal: PageRefusal| match refusal {
        PageRefusal::SetIn(place) => PageRefusal::SetIn(as_it_was(place, edits, texts)),
        other => other,
    };
    if let Some(letters) = &change.letters {
        reads_as(&page.letters, letters, class).map_err(as_it_was)?;
    }
    if let Some(size) = &change.size {
        reads_as(&page.size, size, class).map_err(as_it_was)?;
    }
    if let Some(spacing) = &change.spacing {
        reads_as(&page.spacing, spacing, class).map_err(as_it_was)?;
    }
    if let Some(paper) = &change.paper {
        reads_as(&page.paper, paper, class).map_err(as_it_was)?;
    }
    if let Some(margins) = change.margins {
        reads_as(&page.margins, &Some(margins), class).map_err(as_it_was)?;
    }
    Ok(())
}

/// A line of the copy as the line it was before the edits: what LaTeX reads there was there before them,
/// or else was written by one of them, which then stands for it.
fn as_it_was(place: Place, edits: &[LineEdit], texts: &HashMap<String, String>) -> Place {
    let mut mine: Vec<&LineEdit> = edits.iter().filter(|edit| edit.file == place.file).collect();
    mine.sort_by_key(|edit| edit.line);
    let copy_line = place.line as i64;
    let mut shift = 0;
    let mut line = None;
    for edit in mine {
        let old = edit.expected.split('\n').count() as i64;
        let new = edit.text.split('\n').count() as i64;
        let starts = edit.line as i64 + shift + if edit.how == How::After { old } else { 0 };
        if copy_line < starts {
            break;
        }
        if copy_line < starts + new {
            line = Some(edit.line as i64);
            break;
        }
        shift += if edit.how == How::Replace { new - old } else { new };
    }
    let line = line.unwrap_or(copy_line - shift).max(1) as u32;
    let text = texts
        .get(&place.file)
        .and_then(|text| text.split('\n').nth(line as usize - 1))
        .unwrap_or("")
        .to_string();
    Place { line, text, ..place }
}

fn reads_as<T: PartialEq>(reading: &Reading<T>, wanted: &T, class: &Place) -> Result<(), PageRefusal> {
    match reading {
        Reading::Set { value, .. } | Reading::Default { value } if value == wanted => Ok(()),
        Reading::Set { place, .. } | Reading::Own { place } => Err(PageRefusal::SetIn(place.clone())),
        _ => Err(PageRefusal::SetIn(class.clone())),
    }
}

fn is_size(option: &str) -> bool {
    size_of(option).is_some() || split(option).0 == "fontsize"
}

fn is_paper(option: &str) -> bool {
    paper_of(option).is_some() || is_a_paper(split(option).0)
}

/// `12pt`, or `fontsize=12pt` where the class or the option there says it so.
fn size_token(old: Option<&str>, size: u8, family: Family) -> String {
    let koma = old.map_or(family == Family::Koma, |old| old.starts_with("fontsize"));
    if koma {
        format!("fontsize={size}pt")
    } else {
        format!("{size}pt")
    }
}

/// `a4paper`, or `paper=a4` where the class or the option there says it so.
fn paper_token(old: Option<&str>, paper: Paper, family: Family) -> String {
    let koma = old.map_or(family == Family::Koma, |old| old.starts_with("paper="));
    match (paper, koma) {
        (Paper::A4, false) => "a4paper",
        (Paper::Letter, false) => "letterpaper",
        (Paper::A4, true) => "paper=a4",
        (Paper::Letter, true) => "paper=letter",
    }
    .to_string()
}

fn spacing_word(spacing: Spacing) -> &'static str {
    match spacing {
        Spacing::Single => "singlespacing",
        Spacing::OneAndAHalf => "onehalfspacing",
        Spacing::Double => "doublespacing",
    }
}

/// The first word of a line that `is_it`, as `new` makes it from the old; `None` if there is none.
/// Words are cut at brackets, braces, commas and spaces.
fn replace_option(
    line: &str,
    is_it: impl Fn(&str) -> bool,
    new: impl Fn(Option<&str>) -> String,
) -> Option<String> {
    let is_cut = |c: char| matches!(c, '[' | ']' | '{' | '}' | ',') || c.is_whitespace();
    let mut at = 0;
    for word in line.split(is_cut) {
        if !word.is_empty() && is_it(word) {
            return Some(format!(
                "{}{}{}",
                &line[..at],
                new(Some(word)),
                &line[at + word.len()..]
            ));
        }
        at += word.len() + 1;
    }
    None
}

/// Options with the one that `is_it` in its place, or with a new one after the others.
fn with_option(options: &str, is_it: impl Fn(&str) -> bool, new: impl Fn(Option<&str>) -> String) -> String {
    replace_option(options, &is_it, &new).unwrap_or_else(|| {
        if options.trim().is_empty() {
            new(None)
        } else {
            format!("{},{}", options.trim_end(), new(None))
        }
    })
}

/// The app's Letters block: the TeX Gyre letters by file name where the engine has `fontspec`, as Tectonic
/// does; their LaTeX package with T1 elsewhere, as pdfLaTeX on Overleaf.
pub fn letters_block(letters: Letters) -> String {
    let (command, font, package) = match letters {
        Letters::Times => ("setmainfont", "texgyretermes", "tgtermes"),
        Letters::Palatino => ("setmainfont", "texgyrepagella", "tgpagella"),
        Letters::Helvetica => ("setsansfont", "texgyreheros", "tgheros"),
    };
    let mut block = format!(
        "\\usepackage{{iftex}}\n\\iftutex\n  \\usepackage{{fontspec}}\n  \\{command}{{{font}}}[Extension=.otf,UprightFont=*-regular,BoldFont=*-bold,ItalicFont=*-italic,BoldItalicFont=*-bolditalic]\n\\else\n  \\usepackage[T1]{{fontenc}}\n  \\usepackage{{{package}}}\n\\fi"
    );
    if letters == Letters::Helvetica {
        block.push_str("\n\\renewcommand{\\familydefault}{\\sfdefault}");
    }
    block
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::page::read_page;

    /// A folder of these files, of which `main.tex` is the root.
    fn folder(files: &[(&str, &str)]) -> tempfile::TempDir {
        let folder = tempfile::tempdir().unwrap();
        for (path, text) in files {
            fs::write(folder.path().join(path), text).unwrap();
        }
        folder
    }

    /// A template of the repository, copied.
    fn template(name: &str) -> tempfile::TempDir {
        let from = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../templates")
            .join(name);
        let folder = tempfile::tempdir().unwrap();
        for entry in fs::read_dir(&from).unwrap() {
            let entry = entry.unwrap();
            if entry.path().is_file() {
                fs::copy(entry.path(), folder.path().join(entry.file_name())).unwrap();
            }
        }
        folder
    }

    fn plan(folder: &Path, change: &PageChange) -> Result<Vec<LineEdit>, PageRefusal> {
        let settings = read_settings(folder, Path::new("main.tex"));
        let page = read_page(folder, &settings);
        plan_page(folder, &settings, &page, change)
    }

    /// Plans, makes the edits on the disk as the editor would, and reads the page again.
    fn choose(folder: &Path, change: &PageChange) -> Page {
        let edits = plan(folder, change).unwrap_or_else(|refusal| panic!("{change:?}: {refusal:?}"));
        let mut files: Vec<&str> = edits.iter().map(|edit| edit.file.as_str()).collect();
        files.dedup();
        for file in files {
            let text = fs::read_to_string(folder.join(file)).unwrap();
            let mine: Vec<&LineEdit> = edits.iter().filter(|edit| edit.file == file).collect();
            fs::write(folder.join(file), apply_line_edits(&text, &mine).unwrap()).unwrap();
        }
        let settings = read_settings(folder, Path::new("main.tex"));
        read_page(folder, &settings)
    }

    fn value<T: Clone>(reading: &Reading<T>) -> Option<T> {
        match reading {
            Reading::Set { value, .. } | Reading::Default { value } => Some(value.clone()),
            _ => None,
        }
    }

    fn replace(file: &str, line: u32, expected: &str, text: &str) -> LineEdit {
        LineEdit {
            file: file.into(),
            line,
            expected: expected.into(),
            text: text.into(),
            how: How::Replace,
        }
    }

    fn after(file: &str, line: u32, expected: &str, text: &str) -> LineEdit {
        LineEdit {
            file: file.into(),
            line,
            expected: expected.into(),
            text: text.into(),
            how: How::After,
        }
    }

    fn is_offered<T>(reading: &Reading<T>) -> bool {
        !matches!(reading, Reading::NotOffered)
    }

    const MARGINS: Margins = Margins {
        left: 3.0,
        right: 2.0,
        top: 3.0,
        bottom: 2.0,
    };

    #[test]
    fn only_what_changed_is_written() {
        let essay = template("essay");
        let edits = plan(
            essay.path(),
            &PageChange {
                size: Some(12),
                ..PageChange::default()
            },
        )
        .unwrap();
        assert_eq!(
            edits,
            [replace(
                "main.tex",
                1,
                r"\documentclass[11pt]{article}",
                r"\documentclass[12pt]{article}"
            )]
        );
        let edits = plan(
            essay.path(),
            &PageChange {
                paper: Some(Paper::A4),
                size: Some(12),
                ..PageChange::default()
            },
        )
        .unwrap();
        assert_eq!(
            edits,
            [replace(
                "main.tex",
                1,
                r"\documentclass[11pt]{article}",
                r"\documentclass[12pt,a4paper]{article}"
            )]
        );
    }

    #[test]
    fn each_choice_reads_back_as_it_was_made() {
        for class in [
            "article", "report", "book", "letter", "scrartcl", "scrreprt", "memoir", "abntex2", "moderncv",
            "beamer",
        ] {
            let main = format!("\\documentclass{{{class}}}\n\\usepackage{{amsmath}}\n\\begin{{document}}\nWords.\n\\end{{document}}\n");
            let folder = folder(&[("main.tex", &main)]);
            let first = plan(folder.path(), &PageChange::default());
            assert_eq!(first, Ok(vec![]), "{class}: nothing changed, nothing written");
            let offered = read_page(
                folder.path(),
                &read_settings(folder.path(), Path::new("main.tex")),
            );

            for size in [12, 10, 11] {
                let page = choose(
                    folder.path(),
                    &PageChange {
                        size: Some(size),
                        ..PageChange::default()
                    },
                );
                assert_eq!(value(&page.size), Some(size), "{class} size {size}");
            }
            if is_offered(&offered.paper) {
                for paper in [Paper::A4, Paper::Letter] {
                    let page = choose(
                        folder.path(),
                        &PageChange {
                            paper: Some(paper),
                            ..PageChange::default()
                        },
                    );
                    assert_eq!(value(&page.paper), Some(paper), "{class} {paper:?}");
                }
            }
            if is_offered(&offered.spacing) {
                for spacing in [Spacing::OneAndAHalf, Spacing::Double, Spacing::Single] {
                    let page = choose(
                        folder.path(),
                        &PageChange {
                            spacing: Some(spacing),
                            ..PageChange::default()
                        },
                    );
                    assert_eq!(value(&page.spacing), Some(spacing), "{class} {spacing:?}");
                }
            }
            if is_offered(&offered.margins) {
                for margins in [
                    MARGINS,
                    Margins {
                        left: 2.5,
                        right: 2.5,
                        top: 2.54,
                        bottom: 1.0,
                    },
                ] {
                    let page = choose(
                        folder.path(),
                        &PageChange {
                            margins: Some(margins),
                            ..PageChange::default()
                        },
                    );
                    assert_eq!(value(&page.margins), Some(Some(margins)), "{class} {margins:?}");
                }
            }
            if is_offered(&offered.letters) {
                for letters in [
                    Some(Letters::Times),
                    Some(Letters::Helvetica),
                    Some(Letters::Palatino),
                    None,
                ] {
                    let page = choose(
                        folder.path(),
                        &PageChange {
                            letters: Some(letters),
                            ..PageChange::default()
                        },
                    );
                    assert_eq!(value(&page.letters), Some(letters), "{class} {letters:?}");
                }
            }
            // Each choice left the others as they were made.
            let page = read_page(
                folder.path(),
                &read_settings(folder.path(), Path::new("main.tex")),
            );
            assert_eq!(value(&page.size), Some(11), "{class}");
        }
    }

    #[test]
    fn choosing_again_replaces_and_never_piles_up() {
        let essay = template("essay");
        let before = fs::read_to_string(essay.path().join("main.tex")).unwrap();
        for letters in [Some(Letters::Times), Some(Letters::Palatino), None] {
            choose(
                essay.path(),
                &PageChange {
                    letters: Some(letters),
                    ..PageChange::default()
                },
            );
        }
        assert_eq!(fs::read_to_string(essay.path().join("main.tex")).unwrap(), before);

        for spacing in [Spacing::OneAndAHalf, Spacing::Double, Spacing::OneAndAHalf] {
            choose(
                essay.path(),
                &PageChange {
                    spacing: Some(spacing),
                    ..PageChange::default()
                },
            );
        }
        for margins in [MARGINS, Margins { left: 1.0, ..MARGINS }] {
            choose(
                essay.path(),
                &PageChange {
                    margins: Some(margins),
                    ..PageChange::default()
                },
            );
        }
        let text = fs::read_to_string(essay.path().join("main.tex")).unwrap();
        assert_eq!(text.matches("spacing").count(), 1, "{text}");
        assert_eq!(text.matches("\\usepackage{setspace}").count(), 1, "{text}");
        assert_eq!(text.matches("\\geometry{").count(), 1, "{text}");
        assert!(
            text.contains("\\geometry{left=1cm,right=2cm,top=3cm,bottom=2cm}"),
            "{text}"
        );
    }

    #[test]
    fn what_was_the_documents_own_is_set_after_it() {
        let cv = template("cv");
        let edits = plan(
            cv.path(),
            &PageChange {
                margins: Some(MARGINS),
                ..PageChange::default()
            },
        )
        .unwrap();
        assert_eq!(
            edits,
            [after(
                "main.tex",
                6,
                r"\usepackage[scale=0.8]{geometry}",
                r"\geometry{left=3cm,right=2cm,top=3cm,bottom=2cm}"
            )]
        );
        // So is a spacing of the document's own.
        let own = folder(&[(
            "main.tex",
            "\\documentclass{article}\n\\linespread{1.2}\n\\usepackage{amsmath}\n\\begin{document}\n",
        )]);
        let edits = plan(
            own.path(),
            &PageChange {
                spacing: Some(Spacing::Double),
                ..PageChange::default()
            },
        )
        .unwrap();
        assert_eq!(
            edits,
            [after(
                "main.tex",
                2,
                r"\linespread{1.2}",
                "\\usepackage{setspace}\n\\doublespacing"
            )]
        );
    }

    #[test]
    fn what_would_not_take_is_refused() {
        let koma = folder(&[(
            "main.tex",
            "\\documentclass{scrartcl}\n\\KOMAoptions{fontsize=12pt}\n\\begin{document}\n",
        )]);
        let refused = plan(
            koma.path(),
            &PageChange {
                size: Some(10),
                ..PageChange::default()
            },
        );
        let Err(PageRefusal::SetIn(place)) = refused else {
            panic!("{refused:?}")
        };
        assert_eq!((place.file.as_str(), place.line), ("main.tex", 2));

        // Lines written above it do not move the line that is named.
        let koma = folder(&[(
            "main.tex",
            "\\documentclass{scrartcl}\n\\usepackage{amsmath}\n\\KOMAoptions{fontsize=12pt}\n\\begin{document}\n",
        )]);
        let change = PageChange {
            size: Some(10),
            spacing: Some(Spacing::Double),
            ..PageChange::default()
        };
        let refused = plan(koma.path(), &change);
        let Err(PageRefusal::SetIn(place)) = refused else {
            panic!("{refused:?}")
        };
        assert_eq!(
            (place.line, place.text.as_str()),
            (3, "\\KOMAoptions{fontsize=12pt}")
        );

        // A spacing set in a condition: the line after it is no place to write.
        let condition = folder(&[(
            "main.tex",
            "\\documentclass{article}\n\\usepackage{setspace}\n\\ifdefined\\draft\n\\linespread{2}\n\\fi\n\\begin{document}\n",
        )]);
        let edits = plan(
            condition.path(),
            &PageChange {
                spacing: Some(Spacing::OneAndAHalf),
                ..PageChange::default()
            },
        )
        .unwrap();
        assert_eq!(edits, [after("main.tex", 5, r"\fi", r"\onehalfspacing")]);
    }

    #[test]
    fn options_over_several_lines_are_refused_not_broken() {
        let lines = folder(&[(
            "main.tex",
            "\\documentclass[11pt,\n  a4paper]{article}\n\\begin{document}\n",
        )]);
        let refused = plan(
            lines.path(),
            &PageChange {
                size: Some(12),
                ..PageChange::default()
            },
        );
        let Err(PageRefusal::SetIn(place)) = refused else {
            panic!("{refused:?}")
        };
        assert_eq!((place.file.as_str(), place.line), ("main.tex", 1));
    }

    #[test]
    fn our_block_never_takes_a_later_package_inside_its_condition() {
        for letters in [Letters::Times, Letters::Helvetica] {
            let essay = template("essay");
            choose(
                essay.path(),
                &PageChange {
                    letters: Some(Some(letters)),
                    ..PageChange::default()
                },
            );
            let text = fs::read_to_string(essay.path().join("main.tex")).unwrap();
            let line_of = |what: &str| text.split('\n').position(|line| line == what).unwrap() as u32 + 1;
            let (begins, ends) = (line_of("\\iftutex"), line_of("\\fi"));
            let settings = read_settings(essay.path(), Path::new("main.tex"));
            let at = settings.add_at.unwrap();
            let above = at.place.line - u32::from(at.side == Side::Before);
            assert!(above < begins || above >= ends, "{letters:?}: {at:?}\n{text}");
        }
    }

    #[test]
    fn a_margin_is_written_as_it_reads_back_to_two_places() {
        let essay = template("essay");
        let typed = Margins {
            left: 2.537,
            ..MARGINS
        };
        let page = choose(
            essay.path(),
            &PageChange {
                margins: Some(typed),
                ..PageChange::default()
            },
        );
        assert_eq!(
            value(&page.margins),
            Some(Some(Margins {
                left: 2.54,
                ..MARGINS
            }))
        );
    }

    #[test]
    fn a_class_nobody_knows_is_left_alone() {
        let acm = folder(&[("main.tex", "\\documentclass{acmart}\n\\begin{document}\n")]);
        let refused = plan(
            acm.path(),
            &PageChange {
                size: Some(12),
                ..PageChange::default()
            },
        );
        assert!(matches!(refused, Err(PageRefusal::SetIn(place)) if place.line == 1));
    }

    #[test]
    fn a_change_from_the_window_is_read_as_it_was_sent() {
        let change: PageChange = serde_json::from_str(r#"{"letters":null,"size":12}"#).unwrap();
        assert_eq!(change.letters, Some(None));
        assert_eq!(change.size, Some(12));
        assert_eq!(change.spacing, None);
    }
}
