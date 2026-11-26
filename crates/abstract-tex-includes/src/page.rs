//! What the *Page* window shows (S18.17): the letters, size, spacing, paper and margins of the whole
//! document, as its settings say them now.
//!
//! Each of the five is read in one of four ways. It is *set* where a line the app understands says it;
//! it is the class's *default* where nothing says it; it is the document's *own* where something the app
//! does not understand says it (then the window shows where, and leaves it alone); or the class does
//! not *offer* it at all, and the window does not draw it. Nothing is guessed: `scale=0.8` is not turned
//! into margins, and `\linespread{1.2}` is not turned into a spacing.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::graph::resolve_include_argument;
use crate::scan::is_literal_argument;
use crate::settings::{
    begins_document, braced, call, commands, is_condition, options, text_of, Command, ReadFile,
};
use crate::{Place, Settings};

/// How one of the five is read.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "how", rename_all = "camelCase")]
pub enum Reading<T> {
    /// A line the app understands says it.
    Set { value: T, place: Place },
    /// Nothing says it: it is what the class has.
    Default { value: T },
    /// Something the app does not understand says it, there.
    Own { place: Place },
    /// The class has no such thing to choose.
    NotOffered,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Letters {
    Times,
    Palatino,
    Helvetica,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Spacing {
    Single,
    OneAndAHalf,
    Double,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Paper {
    A4,
    Letter,
}

/// The four margins, in centimetres.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Margins {
    pub left: f32,
    pub right: f32,
    pub top: f32,
    pub bottom: f32,
}

/// The whole document's page. `None` in letters and margins: as the class has them.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub letters: Reading<Option<Letters>>,
    pub size: Reading<u8>,
    pub spacing: Reading<Spacing>,
    pub paper: Reading<Paper>,
    pub margins: Reading<Option<Margins>>,
    /// Whether the app knows the class at all. Of one it does not know, all five are its own, and the
    /// window offers no choices.
    pub known_class: bool,
}

/// The kinds of class, by what they let the window choose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Family {
    /// `article`, `report`, `book`, `letter` and their kin.
    Standard,
    /// KOMA-Script: `scrartcl`, `scrreprt`, `scrbook`.
    Koma,
    /// `memoir` and `abntex2`, which lay out the page themselves.
    Memoir,
    ModernCv,
    Beamer,
    /// A class the app does not know.
    Stranger,
}

impl Family {
    pub(crate) fn of(class: &str) -> Family {
        match class {
            "article" | "report" | "book" | "letter" | "extarticle" | "extreport" | "extbook"
            | "extletter" | "amsart" | "amsbook" => Family::Standard,
            "scrartcl" | "scrreprt" | "scrbook" => Family::Koma,
            "memoir" | "abntex2" => Family::Memoir,
            "moderncv" => Family::ModernCv,
            "beamer" => Family::Beamer,
            _ => Family::Stranger,
        }
    }
}

/// What the lines read so far say of one of the five.
#[derive(Debug, Clone, PartialEq)]
enum Said<T> {
    Set(T, Place),
    Own(Place),
}

/// Reads the page of the document whose settings these are: its class's options, and the lines before
/// `\begin{document}` in the root file and the files it reads there, in the order LaTeX reads them. The
/// last line that says a thing is the one that counts.
pub fn read_page(project_dir: &Path, settings: &Settings) -> Page {
    let Some(class) = &settings.class else {
        // A file without a class is no document of its own: there is nothing to choose.
        return Page {
            letters: Reading::NotOffered,
            size: Reading::NotOffered,
            spacing: Reading::NotOffered,
            paper: Reading::NotOffered,
            margins: Reading::NotOffered,
            known_class: false,
        };
    };
    let family = Family::of(&class.name);
    if family == Family::Stranger {
        return Page {
            letters: own_at(&class.place),
            size: own_at(&class.place),
            spacing: own_at(&class.place),
            paper: own_at(&class.place),
            margins: own_at(&class.place),
            known_class: false,
        };
    }

    let mut walk = Walk::new(project_dir, settings);
    walk.class_options(&class.options, &class.place);
    if let Some(root) = settings.files.first() {
        walk.file(root, 0);
    }
    walk.page(family, &class.place)
}

/// How deep one file may read another, as the settings are read.
const DEPTH: usize = 16;

/// What a walk through the settings has found so far.
struct Walk<'a> {
    project_dir: &'a Path,
    /// What an `\input` is relative to: the folder of the root file.
    base_dir: PathBuf,
    read: Vec<String>,
    begun: bool,
    /// How many conditions are open since `\iftutex`, the start of the app's own Letters block: inside
    /// it, `fontspec` and `\setmainfont` are the app's and not the document's own.
    in_block: usize,
    size: Option<Said<u8>>,
    paper: Option<Said<Paper>>,
    margins: Option<Said<Margins>>,
    spacing: Option<Said<Spacing>>,
    /// The letters of the text, but for Helvetica, which is two things: the sans letters, and the sans
    /// letters as the text's.
    serif: Option<Said<Letters>>,
    heros: bool,
    sans_for_text: Option<Place>,
}

impl<'a> Walk<'a> {
    fn new(project_dir: &'a Path, settings: &Settings) -> Self {
        let root = settings.files.first().map(PathBuf::from).unwrap_or_default();
        Walk {
            project_dir,
            base_dir: root.parent().unwrap_or(Path::new("")).to_path_buf(),
            read: Vec::new(),
            begun: false,
            in_block: 0,
            size: None,
            paper: None,
            margins: None,
            spacing: None,
            serif: None,
            heros: false,
            sans_for_text: None,
        }
    }

    /// `[11pt,a4paper]` of `\documentclass`.
    fn class_options(&mut self, given: &[String], place: &Place) {
        for option in given {
            let (key, value) = split(option);
            if let Some(size) = size_of(option) {
                self.size = Some(size.said(place));
            } else if key == "fontsize" {
                self.size = Some(
                    size_of(value.unwrap_or("")).map_or(Said::Own(place.clone()), |size| size.said(place)),
                );
            } else if let Some(paper) = paper_of(option) {
                self.paper = Some(paper.said(place));
            } else if is_a_paper(key) {
                self.paper = Some(Said::Own(place.clone()));
            } else if matches!(key, "DIV" | "BCOR") {
                self.margins = Some(Said::Own(place.clone()));
            }
        }
    }

    fn file(&mut self, path: &str, depth: usize) {
        let Some(text) = text_of(&self.project_dir.join(path)) else {
            return;
        };
        self.read.push(path.to_string());
        let lines = ReadFile::new(path, text.clone());
        for command in commands(&text) {
            let place = lines.place(lines.line_at(command.from));
            self.keep_count_of_the_block(&text, &command);
            match command.name {
                "begin" if begins_document(&text, &command) => self.begun = true,
                "usepackage" | "RequirePackage" => {
                    if let Some((names, given, _)) = call(&text, &command) {
                        for name in names.split(',').map(str::trim) {
                            self.package(name, &given, &place);
                        }
                    }
                }
                "geometry" | "newgeometry" => {
                    if let Some((inside, _)) = braced(&text, command.to) {
                        self.geometry(&options(inside), &place);
                    }
                }
                "singlespacing" => self.spacing = Some(Said::Set(Spacing::Single, place)),
                "onehalfspacing" => self.spacing = Some(Said::Set(Spacing::OneAndAHalf, place)),
                "doublespacing" => self.spacing = Some(Said::Set(Spacing::Double, place)),
                "linespread" | "setstretch" => self.spacing = Some(Said::Own(place)),
                "renewcommand" | "def" | "let" => self.redefines(&text, &command, place),
                "setmainfont" => {
                    let font = braced(&text, command.to).map(|(name, _)| name.trim());
                    let ours = match font {
                        Some("texgyretermes") => Some(Letters::Times),
                        Some("texgyrepagella") => Some(Letters::Palatino),
                        _ => None,
                    };
                    self.serif = Some(match ours {
                        Some(letters) if self.in_block > 0 => Said::Set(letters, place),
                        _ => Said::Own(place),
                    });
                }
                "setsansfont" => {
                    let font = braced(&text, command.to).map(|(name, _)| name.trim());
                    if self.in_block > 0 && font == Some("texgyreheros") {
                        self.heros = true;
                    }
                }
                "fontfamily" => self.serif = Some(Said::Own(place)),
                "KOMAoptions" => {
                    if let Some((inside, _)) = braced(&text, command.to) {
                        for option in options(inside) {
                            match split(&option).0 {
                                "fontsize" => self.size = Some(Said::Own(place.clone())),
                                "paper" => self.paper = Some(Said::Own(place.clone())),
                                "DIV" | "BCOR" => self.margins = Some(Said::Own(place.clone())),
                                _ => {}
                            }
                        }
                    }
                }
                "setmarginsrb" | "marginsize" | "typearea" | "areaset" => {
                    self.margins = Some(Said::Own(place))
                }
                "setlength" | "addtolength" => {
                    let first = braced(&text, command.to).map_or_else(
                        || {
                            text[command.to..]
                                .trim_start()
                                .split(['{', ' ', '\n'])
                                .next()
                                .unwrap_or("")
                        },
                        |(name, _)| name.trim(),
                    );
                    let lays_out_the_page = [
                        "\\textwidth",
                        "\\textheight",
                        "\\oddsidemargin",
                        "\\evensidemargin",
                        "\\topmargin",
                    ];
                    if lays_out_the_page.contains(&first) {
                        self.margins = Some(Said::Own(place));
                    }
                }
                "input" | "include" | "subfile" => {
                    let next = braced(&text, command.to)
                        .filter(|(argument, _)| is_literal_argument(argument))
                        .and_then(|(argument, _)| {
                            resolve_include_argument(self.project_dir, &self.base_dir, argument)
                        });
                    // A file read twice is looked at once: files that read each other would never end.
                    if let Some(next) = next.filter(|next| depth < DEPTH && !self.read.contains(next)) {
                        self.file(&next, depth + 1);
                    }
                }
                "endinput" => break,
                _ => {}
            }
            if self.begun {
                break;
            }
        }
    }

    /// Counts the conditions open inside the app's Letters block, from its `\iftutex` to its `\fi`.
    fn keep_count_of_the_block(&mut self, text: &str, command: &Command) {
        if self.in_block > 0 {
            if command.name == "fi" {
                self.in_block -= 1;
            } else if is_condition(text, command) {
                self.in_block += 1;
            }
        } else if command.name == "iftutex" {
            self.in_block = 1;
        }
    }

    fn package(&mut self, name: &str, given: &[String], place: &Place) {
        match name {
            "geometry" => self.geometry(given, place),
            "setspace" => {
                for option in given {
                    match option.as_str() {
                        "singlespacing" => self.spacing = Some(Said::Set(Spacing::Single, place.clone())),
                        "onehalfspacing" => {
                            self.spacing = Some(Said::Set(Spacing::OneAndAHalf, place.clone()))
                        }
                        "doublespacing" => self.spacing = Some(Said::Set(Spacing::Double, place.clone())),
                        _ => {}
                    }
                }
            }
            "fullpage" | "a4wide" | "vmargin" | "anysize" | "typearea" => {
                self.margins = Some(Said::Own(place.clone()))
            }
            "tgtermes" => self.serif = Some(Said::Set(Letters::Times, place.clone())),
            "tgpagella" => self.serif = Some(Said::Set(Letters::Palatino, place.clone())),
            "tgheros" => self.heros = true,
            // Inside the block it is the app's; outside, it may change the letters any way.
            "fontspec" if self.in_block == 0 => self.serif = Some(Said::Own(place.clone())),
            _ if sets_the_letters(name) => self.serif = Some(Said::Own(place.clone())),
            _ => {}
        }
    }

    /// `\renewcommand{\baselinestretch}{…}`, `\renewcommand{\familydefault}{\sfdefault}` and their like.
    fn redefines(&mut self, text: &str, command: &Command, place: Place) {
        let after = text[command.to..].trim_start();
        let after = after.strip_prefix('{').unwrap_or(after);
        if after.starts_with("\\baselinestretch") {
            self.spacing = Some(Said::Own(place));
        } else if let Some(rest) = after.strip_prefix("\\familydefault") {
            if rest
                .trim_start_matches(['}', ' ', '{'])
                .starts_with("\\sfdefault")
            {
                self.sans_for_text = Some(place);
            } else {
                self.serif = Some(Said::Own(place));
                self.sans_for_text = None;
            }
        } else if after.starts_with("\\rmdefault") || after.starts_with("\\sfdefault") {
            self.serif = Some(Said::Own(place));
        }
    }

    /// The options of `geometry`, in `\usepackage[…]{geometry}` or `\geometry{…}`: one call may set the
    /// paper, the margins, or both.
    fn geometry(&mut self, given: &[String], place: &Place) {
        // Left, right, top, bottom, as this call says them.
        let mut sides: [Option<f32>; 4] = [None; 4];
        let mut understood = true;
        for option in given {
            let (key, value) = split(option);
            let which: &[usize] = match key {
                "margin" => &[0, 1, 2, 3],
                "left" | "lmargin" | "inner" => &[0],
                "right" | "rmargin" | "outer" => &[1],
                "top" | "tmargin" => &[2],
                "bottom" | "bmargin" => &[3],
                _ => {
                    if let Some(paper) = paper_of(option) {
                        self.paper = Some(paper.said(place));
                    } else if is_a_paper(key) {
                        self.paper = Some(Said::Own(place.clone()));
                    } else if !changes_nothing_on_the_page(key) {
                        understood = false;
                    }
                    continue;
                }
            };
            match value.and_then(centimetres) {
                Some(cm) => which.iter().for_each(|side| sides[*side] = Some(cm)),
                None => understood = false,
            }
        }
        if !understood {
            self.margins = Some(Said::Own(place.clone()));
            return;
        }
        if sides.iter().all(Option::is_none) {
            return;
        }
        // What this call leaves unsaid is as it was, if it was known; if it was not, `geometry` works
        // the rest out its own way, which the app does not guess.
        let before = match &self.margins {
            Some(Said::Set(margins, _)) => {
                [margins.left, margins.right, margins.top, margins.bottom].map(Some)
            }
            _ => [None; 4],
        };
        let all: Option<Vec<f32>> = sides
            .iter()
            .zip(before)
            .map(|(now, before)| now.or(before))
            .collect();
        self.margins = Some(match all.as_deref() {
            Some(&[left, right, top, bottom]) => Said::Set(
                Margins {
                    left,
                    right,
                    top,
                    bottom,
                },
                place.clone(),
            ),
            _ => Said::Own(place.clone()),
        });
    }

    /// The five readings, with what the class has where nothing said it.
    fn page(self, family: Family, class_place: &Place) -> Page {
        use Family::*;
        let size_default = match family {
            Standard => Some(10),
            Koma | ModernCv | Beamer => Some(11),
            Memoir | Stranger => None,
        };
        let paper_default = match family {
            Standard | ModernCv => Some(Paper::Letter),
            Koma => Some(Paper::A4),
            Memoir | Beamer | Stranger => None,
        };
        let letters = match self.sans_for_text {
            Some(place) if self.heros => Some(Said::Set(Letters::Helvetica, place)),
            Some(place) => Some(Said::Own(place)),
            None => self.serif,
        };

        let size = match self.size {
            None if size_default.is_none() => own_at(class_place),
            said => reading(said, size_default.unwrap_or(10)),
        };
        let paper = match family {
            Beamer => Reading::NotOffered,
            _ => match self.paper {
                None if paper_default.is_none() => own_at(class_place),
                said => reading(said, paper_default.unwrap_or(Paper::A4)),
            },
        };
        let margins = match family {
            Standard | Koma | ModernCv => reading(self.margins.map(|said| said.map(Some)), None),
            _ => Reading::NotOffered,
        };
        let spacing = match family {
            Standard | Koma => reading(self.spacing, Spacing::Single),
            _ => Reading::NotOffered,
        };
        let letters = match family {
            Standard | Koma | Memoir => reading(letters.map(|said| said.map(Some)), None),
            _ => Reading::NotOffered,
        };
        Page {
            letters,
            size,
            spacing,
            paper,
            margins,
            known_class: true,
        }
    }
}

impl<T> Said<T> {
    fn map<U>(self, change: impl FnOnce(T) -> U) -> Said<U> {
        match self {
            Said::Set(value, place) => Said::Set(change(value), place),
            Said::Own(place) => Said::Own(place),
        }
    }
}

/// The document's own, there.
fn own_at<T>(place: &Place) -> Reading<T> {
    Reading::Own { place: place.clone() }
}

/// What was said, or else the class's default.
fn reading<T>(said: Option<Said<T>>, default: T) -> Reading<T> {
    match said {
        Some(Said::Set(value, place)) => Reading::Set { value, place },
        Some(Said::Own(place)) => Reading::Own { place },
        None => Reading::Default { value: default },
    }
}

trait SaidAt: Sized {
    fn said(self, place: &Place) -> Said<Self> {
        Said::Set(self, place.clone())
    }
}

impl SaidAt for Paper {}

/// A size the window offers is set; any other is the document's own.
#[derive(Clone, Copy)]
pub(crate) enum Size {
    Offered(u8),
    Other,
}

impl Size {
    fn said(self, place: &Place) -> Said<u8> {
        match self {
            Size::Offered(points) => Said::Set(points, place.clone()),
            Size::Other => Said::Own(place.clone()),
        }
    }
}

/// `12pt` (or, after `fontsize=`, `12`) as a size, if it is one.
pub(crate) fn size_of(option: &str) -> Option<Size> {
    let number = option.strip_suffix("pt").unwrap_or(option);
    let points: f32 = number.parse().ok()?;
    Some(match points {
        10.0 => Size::Offered(10),
        11.0 => Size::Offered(11),
        12.0 => Size::Offered(12),
        _ => Size::Other,
    })
}

/// `a4paper`, `letterpaper`, `paper=a4` and `paper=letter`, as the window has them.
pub(crate) fn paper_of(option: &str) -> Option<Paper> {
    match option.replace(' ', "").as_str() {
        "a4paper" | "paper=a4" | "paper=a4paper" => Some(Paper::A4),
        "letterpaper" | "paper=letter" | "paper=letterpaper" => Some(Paper::Letter),
        _ => None,
    }
}

/// Another paper, or another way of saying one, such as `a5paper`, `paper=a5` or `paperwidth=…`.
pub(crate) fn is_a_paper(key: &str) -> bool {
    key.ends_with("paper") || key.starts_with("paper") || key == "landscape"
}

/// What `geometry` is given that does not move the margins: a frame to see them, and its drivers.
fn changes_nothing_on_the_page(key: &str) -> bool {
    matches!(
        key,
        "showframe"
            | "verbose"
            | "portrait"
            | "driver"
            | "dvips"
            | "dvipdfm"
            | "dvipdfmx"
            | "pdftex"
            | "xetex"
            | "luatex"
            | "vtex"
            | "heightrounded"
    )
}

/// The packages that change the letters of the text, but for the app's own.
fn sets_the_letters(name: &str) -> bool {
    const NAMES: &[&str] = &[
        "mathptmx",
        "times",
        "ptm",
        "txfonts",
        "pxfonts",
        "mathpazo",
        "palatino",
        "helvet",
        "lmodern",
        "kpfonts",
        "libertine",
        "fourier",
        "charter",
        "XCharter",
        "bookman",
        "utopia",
        "fbb",
        "ebgaramond",
        "garamondx",
        "mlmodern",
        "cmbright",
        "avant",
        "newcent",
        "ccfonts",
        "concrete",
        "crimson",
        "cochineal",
        "baskervillef",
        "lato",
        "roboto",
        "opensans",
        "merriweather",
        "arev",
        "tgbonum",
        "tgschola",
        "tgadventor",
        "tgcursor",
        "tgchorus",
    ];
    const BEGINNINGS: &[&str] = &[
        "newtx",
        "newpx",
        "libertinus",
        "noto",
        "plex-",
        "sourcesans",
        "sourceserif",
    ];
    NAMES.contains(&name) || BEGINNINGS.iter().any(|start| name.starts_with(start))
}

/// `key=value` as its two halves; an option without `=` is all key.
pub(crate) fn split(option: &str) -> (&str, Option<&str>) {
    match option.split_once('=') {
        Some((key, value)) => (key.trim(), Some(value.trim())),
        None => (option.trim(), None),
    }
}

/// A length in cm, mm, in or pt, as centimetres to two places; any other is not understood.
fn centimetres(length: &str) -> Option<f32> {
    let length = length.trim().trim_start_matches('{').trim_end_matches('}').trim();
    let unit_at = length.find(|c: char| c.is_ascii_alphabetic())?;
    let number: f32 = length[..unit_at].trim().parse().ok()?;
    let per_unit = match &length[unit_at..] {
        "cm" => 1.0,
        "mm" => 0.1,
        "in" => 2.54,
        "pt" => 2.54 / 72.27,
        _ => return None,
    };
    if number < 0.0 {
        return None;
    }
    Some((number * per_unit * 100.0).round() / 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::read_settings;
    use std::fs;

    /// A project of these files, of which `main.tex` is the root, and its page.
    fn page_of(files: &[(&str, &str)]) -> Page {
        let folder = tempfile::tempdir().unwrap();
        for (path, text) in files {
            fs::write(folder.path().join(path), text).unwrap();
        }
        let settings = read_settings(folder.path(), Path::new("main.tex"));
        read_page(folder.path(), &settings)
    }

    fn page(main: &str) -> Page {
        page_of(&[("main.tex", main)])
    }

    /// The page of a template of the repository.
    fn template(name: &str) -> Page {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../templates")
            .join(name);
        let settings = read_settings(&root, Path::new("main.tex"));
        read_page(&root, &settings)
    }

    /// A reading as a test says it: its kind, its value, and its file and line.
    fn said<T: Clone>(reading: &Reading<T>) -> (&'static str, Option<T>, Option<(String, u32)>) {
        match reading {
            Reading::Set { value, place } => {
                ("set", Some(value.clone()), Some((place.file.clone(), place.line)))
            }
            Reading::Default { value } => ("default", Some(value.clone()), None),
            Reading::Own { place } => ("own", None, Some((place.file.clone(), place.line))),
            Reading::NotOffered => ("not offered", None, None),
        }
    }

    fn at(file: &str, line: u32) -> Option<(String, u32)> {
        Some((file.to_string(), line))
    }

    #[test]
    fn each_template_reads_as_it_is() {
        let essay = template("essay");
        assert_eq!(said(&essay.size), ("set", Some(11), at("main.tex", 1)));
        assert_eq!(said(&essay.paper), ("default", Some(Paper::Letter), None));
        assert_eq!(said(&essay.letters), ("default", Some(None), None));
        assert_eq!(said(&essay.spacing), ("default", Some(Spacing::Single), None));
        assert_eq!(said(&essay.margins), ("default", Some(None), None));
        assert!(essay.known_class);

        let thesis = template("thesis");
        assert_eq!(said(&thesis.size), ("set", Some(12), at("main.tex", 1)));
        assert_eq!(said(&thesis.paper), ("set", Some(Paper::A4), at("main.tex", 1)));

        let cv = template("cv");
        assert_eq!(said(&cv.size), ("set", Some(11), at("main.tex", 1)));
        assert_eq!(said(&cv.paper), ("set", Some(Paper::A4), at("main.tex", 1)));
        assert_eq!(said(&cv.margins), ("own", None, at("main.tex", 6)));
        assert_eq!(said(&cv.letters), ("not offered", None, None));
        assert_eq!(said(&cv.spacing), ("not offered", None, None));

        let slides = template("slides");
        assert_eq!(said(&slides.size), ("default", Some(11), None));
        for reading in [
            said(&slides.paper).0,
            said(&slides.margins).0,
            said(&slides.spacing).0,
            said(&slides.letters).0,
        ] {
            assert_eq!(reading, "not offered");
        }

        let letter = template("letter");
        assert_eq!(said(&letter.size), ("set", Some(11), at("main.tex", 1)));
    }

    #[test]
    fn what_it_does_not_understand_is_said_not_guessed() {
        let read = page(
            "\\documentclass[a5paper]{article}\n\\usepackage{geometry}\n\\geometry{scale=0.8}\n\\linespread{1.2}\n\\usepackage{mathptmx}\n\\begin{document}\n",
        );
        assert_eq!(said(&read.paper), ("own", None, at("main.tex", 1)));
        assert_eq!(said(&read.margins), ("own", None, at("main.tex", 3)));
        assert_eq!(said(&read.spacing), ("own", None, at("main.tex", 4)));
        assert_eq!(said(&read.letters), ("own", None, at("main.tex", 5)));

        let read = page("\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{Arial}\n\\usepackage[left=3em,right=2cm,top=3cm,bottom=2cm]{geometry}\n");
        assert_eq!(said(&read.letters), ("own", None, at("main.tex", 3)));
        assert_eq!(said(&read.margins), ("own", None, at("main.tex", 4)));

        // The app's letters, but not in the app's block: not taken for the app's.
        let read = page("\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{texgyretermes}\n");
        assert_eq!(said(&read.letters), ("own", None, at("main.tex", 3)));

        // One side alone: `geometry` works out the others its own way.
        let read = page("\\documentclass{article}\n\\usepackage[left=3cm]{geometry}\n");
        assert_eq!(said(&read.margins), ("own", None, at("main.tex", 2)));

        // Another size, said in the settings after the class.
        let read = page("\\documentclass{scrartcl}\n\\KOMAoptions{fontsize=12pt}\n");
        assert_eq!(said(&read.size), ("own", None, at("main.tex", 2)));
    }

    #[test]
    fn the_last_one_wins_and_a_comment_does_not_count() {
        let read = page(
            "\\documentclass{article}\n\\usepackage{setspace}\n\\onehalfspacing\n\\doublespacing\n%\\singlespacing\n\\begin{document}\n\\singlespacing\n",
        );
        assert_eq!(
            said(&read.spacing),
            ("set", Some(Spacing::Double), at("main.tex", 4))
        );

        // A margin said again; then all four over what was the document's own.
        let read =
            page("\\documentclass{article}\n\\usepackage[margin=2cm]{geometry}\n\\geometry{left=3cm}\n");
        let four = |left, right, top, bottom| {
            Some(Some(Margins {
                left,
                right,
                top,
                bottom,
            }))
        };
        assert_eq!(
            said(&read.margins),
            ("set", four(3.0, 2.0, 2.0, 2.0), at("main.tex", 3))
        );
        let read = page("\\documentclass{article}\n\\usepackage[scale=0.8]{geometry}\n\\geometry{left=3cm,right=2cm,top=3cm,bottom=2cm}\n");
        assert_eq!(
            said(&read.margins),
            ("set", four(3.0, 2.0, 3.0, 2.0), at("main.tex", 3))
        );
    }

    #[test]
    fn units_become_centimetres() {
        let read = page(
            "\\documentclass{article}\n\\usepackage[left=1in,right=30mm,top=72.27pt,bottom=2cm]{geometry}\n",
        );
        let Reading::Set {
            value: Some(margins), ..
        } = read.margins
        else {
            panic!("{:?}", read.margins);
        };
        assert_eq!(
            margins,
            Margins {
                left: 2.54,
                right: 3.0,
                top: 2.54,
                bottom: 2.0
            }
        );
        let read = page("\\documentclass{article}\n\\usepackage{geometry}\n\\geometry{lmargin=1cm, rmargin = 2 cm, tmargin=3cm, bmargin=4cm}\n");
        let Reading::Set {
            value: Some(margins), ..
        } = read.margins
        else {
            panic!("{:?}", read.margins);
        };
        assert_eq!(
            margins,
            Margins {
                left: 1.0,
                right: 2.0,
                top: 3.0,
                bottom: 4.0
            }
        );
    }

    #[test]
    fn a_class_nobody_knows_is_its_own_master() {
        let read = page("\\documentclass[sigconf]{acmart}\n\\usepackage{setspace}\n\\doublespacing\n");
        for reading in [
            said(&read.letters).2,
            said(&read.size).2,
            said(&read.spacing).2,
            said(&read.paper).2,
            said(&read.margins).2,
        ] {
            assert_eq!(reading, at("main.tex", 1));
        }
        assert!(matches!(read.size, Reading::Own { .. }));
        assert!(!read.known_class);
    }

    #[test]
    fn the_classes_say_what_they_have() {
        let koma = page("\\documentclass[fontsize=12pt,paper=letter]{scrartcl}\n");
        assert_eq!(said(&koma.size), ("set", Some(12), at("main.tex", 1)));
        assert_eq!(said(&koma.paper), ("set", Some(Paper::Letter), at("main.tex", 1)));
        let koma = page("\\documentclass{scrreprt}\n");
        assert_eq!(said(&koma.size), ("default", Some(11), None));
        assert_eq!(said(&koma.paper), ("default", Some(Paper::A4), None));

        let memoir = page("\\documentclass{memoir}\n");
        assert_eq!(said(&memoir.size), ("own", None, at("main.tex", 1)));
        assert_eq!(said(&memoir.paper), ("own", None, at("main.tex", 1)));
        assert_eq!(said(&memoir.margins).0, "not offered");
        assert_eq!(said(&memoir.spacing).0, "not offered");
        assert_eq!(said(&memoir.letters), ("default", Some(None), None));
        let abnt = page("\\documentclass[12pt,a4paper]{abntex2}\n");
        assert_eq!(said(&abnt.size), ("set", Some(12), at("main.tex", 1)));

        let none = page("Just words.\n");
        assert_eq!(said(&none.size).0, "not offered");
    }

    #[test]
    fn the_apps_letters_are_read_as_its_own() {
        let block = |main: &str, rest: &str| {
            format!(
                "\\documentclass{{article}}\n\\usepackage{{iftex}}\n\\iftutex\n  \\usepackage{{fontspec}}\n  \\setmainfont{{{main}}}[Extension=.otf]\n\\else\n  \\usepackage[T1]{{fontenc}}\n  \\usepackage{{{rest}}}\n\\fi\n"
            )
        };
        assert_eq!(
            said(&page(&block("texgyretermes", "tgtermes")).letters).1,
            Some(Some(Letters::Times))
        );
        assert_eq!(
            said(&page(&block("texgyrepagella", "tgpagella")).letters).1,
            Some(Some(Letters::Palatino))
        );
        let helvetica = "\\documentclass{article}\n\\usepackage{iftex}\n\\iftutex\n  \\usepackage{fontspec}\n  \\setsansfont{texgyreheros}[Extension=.otf]\n\\else\n  \\usepackage[T1]{fontenc}\n  \\usepackage{tgheros}\n\\fi\n\\renewcommand{\\familydefault}{\\sfdefault}\n";
        assert_eq!(
            said(&page(helvetica).letters),
            ("set", Some(Some(Letters::Helvetica)), at("main.tex", 10))
        );
        // Sans letters of the class's own, not the app's.
        let sans = page("\\documentclass{article}\n\\renewcommand{\\familydefault}{\\sfdefault}\n");
        assert_eq!(said(&sans.letters), ("own", None, at("main.tex", 2)));
    }

    #[test]
    fn a_file_it_reads_is_read_in_its_place() {
        let read = page_of(&[
            (
                "main.tex",
                "\\documentclass{article}\n\\input{preamble}\n\\begin{document}\n\\input{body}\n",
            ),
            ("preamble.tex", "\\usepackage{setspace}\n\\onehalfspacing\n"),
            ("body.tex", "\\doublespacing\n"),
        ]);
        assert_eq!(
            said(&read.spacing),
            ("set", Some(Spacing::OneAndAHalf), at("preamble.tex", 2))
        );
    }
}
