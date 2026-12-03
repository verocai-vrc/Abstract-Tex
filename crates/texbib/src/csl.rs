//! A `.bib` entry as CSL data: the shape the Citation Style Language's formatters take a reference in
//! ("CSL-JSON"), so that a style file — APA 7, IEEE, ABNT — can print it.
//!
//! **What it owns:** which CSL type each BibTeX/BibLaTeX entry type is, which CSL variable each field
//! fills, names split into family, given and particle, dates as numbers, and the field text turned from
//! LaTeX into plain text (`{\"o}` → `ö`, ``` `` ``` → `“`, `--` → `–`). Two things CSL has no variable for
//! travel beside the standard ones and a formatter that does not know them ignores them: `subtitle` and
//! `container-subtitle` (ABNT prints a title bold and its subtitle plain, so they must arrive apart), and
//! `degree` (`"doctoral"` or `"masters"`, for a thesis whose kind is not written out, so the formatter can
//! say it in the style's own language).
//!
//! **What it must never do:** format anything (that is the style's job, done by the application's
//! formatter), read a file, or change the entry. Text in, data out, like the rest of this crate.

use serde::Serialize;

use crate::names::{parse_name, split_names, Name};
use crate::tex_to_text;
use crate::{Bibliography, Entry};

/// One reference in CSL-JSON. Every optional variable is left out of the JSON when it is `None`, so a
/// formatter never sees an empty string where the style would test whether a variable exists.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub struct CslItem {
    /// The citation key.
    pub id: String,
    /// The CSL type: `article-journal`, `book`, `chapter`, `paper-conference`, `thesis`, `webpage`,
    /// `report` or `document`.
    #[serde(rename = "type")]
    pub item_type: &'static str,
    /// The authors, in order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub author: Vec<Name>,
    /// The editors of the book a chapter is in, or of an edited book.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub editor: Vec<Name>,
    /// The title, without its subtitle.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The subtitle, apart (not a CSL variable).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    /// The journal, the book a chapter is in, the proceedings, or the site a web page is on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container_title: Option<String>,
    /// The container's subtitle, apart (not a CSL variable).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container_subtitle: Option<String>,
    /// The series.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection_title: Option<String>,
    /// A conference paper's conference.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event_title: Option<String>,
    /// Where the conference was held.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event_place: Option<String>,
    /// The publisher, or the university or institution a thesis or report comes from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    /// Where it was published.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher_place: Option<String>,
    /// The volume.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume: Option<String>,
    /// A journal's issue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub issue: Option<String>,
    /// An article's number (`e03304`), a report's number, or a conference's number in its series.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<String>,
    /// The pages, a range written with a hyphen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<String>,
    /// The edition, as written: "2" or "2nd".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edition: Option<String>,
    /// A thesis's kind as written in its `type` field: "Tese (Doutorado em Educação)".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    /// `"doctoral"` or `"masters"` for a `@phdthesis` or `@mastersthesis` with no `type` field.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub degree: Option<&'static str>,
    /// The address of the page.
    #[serde(rename = "URL", skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// The DOI, bare: `10.…`.
    #[serde(rename = "DOI", skip_serializing_if = "Option::is_none")]
    pub doi: Option<String>,
    /// The ISBN, as written.
    #[serde(rename = "ISBN", skip_serializing_if = "Option::is_none")]
    pub isbn: Option<String>,
    /// When it was published.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub issued: Option<CslDate>,
    /// When a web page was seen (`urldate`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accessed: Option<CslDate>,
}

/// A date as CSL writes it: `[[year, month, day]]`, the month and day only when known.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub struct CslDate {
    /// One date: year, then month and day when known.
    pub date_parts: Vec<Vec<i32>>,
}

/// `entry` as CSL data. `parent` is the entry its `crossref` names, if the caller found it: a chapter or
/// a paper takes from it what it lacks (its book's title, year and publisher), as BibTeX does.
pub fn to_csl(entry: &Entry, parent: Option<&Entry>, bibliography: &Bibliography) -> CslItem {
    let fields = Fields {
        entry,
        parent,
        bibliography,
    };
    let item_type = csl_type(&entry.entry_type);
    let is_article = item_type == "article-journal";
    let in_a_book = matches!(item_type, "chapter" | "paper-conference");

    let container_title = if is_article {
        fields.text(&["journaltitle", "journal"])
    } else if in_a_book {
        // A child's own `booktitle`, its parent's, or else its parent's own title (BibLaTeX's rule).
        fields
            .text(&["booktitle"])
            .or_else(|| parent.and_then(|parent| fields.own_text(parent, "title")))
    } else if item_type == "webpage" {
        fields.text(&["organization"])
    } else {
        fields.text(&["booktitle"])
    };
    let publisher = fields.text(&["publisher", "school", "institution"]).or_else(|| {
        // A web page's organisation is the site it is on, already its container.
        (item_type != "webpage")
            .then(|| fields.text(&["organization"]))
            .flatten()
    });
    let given_kind = fields.own_text(entry, "type");
    let degree = match entry.entry_type.to_ascii_lowercase().as_str() {
        _ if given_kind.is_some() => None,
        "phdthesis" => Some("doctoral"),
        "mastersthesis" => Some("masters"),
        _ => None,
    };

    CslItem {
        id: entry.key.clone(),
        item_type,
        author: fields.names("author"),
        editor: fields.names("editor"),
        title: fields.own_text(entry, "title"),
        subtitle: fields.own_text(entry, "subtitle"),
        container_title,
        container_subtitle: fields.text(&["journalsubtitle", "booksubtitle"]),
        collection_title: fields.text(&["series"]),
        event_title: fields.text(&["eventtitle"]),
        event_place: fields.text(&["venue"]),
        publisher,
        publisher_place: fields.text(&["location", "address"]),
        volume: fields.text(&["volume"]),
        issue: if is_article {
            fields.text(&["issue", "number"])
        } else {
            fields.text(&["issue"])
        },
        number: if is_article {
            fields.own_text(entry, "eid")
        } else {
            fields.text(&["number"])
        },
        // CSL's formatters read a range written with a hyphen and print it in the style's own dash.
        page: fields
            .own_text(entry, "pages")
            .map(|pages| pages.replace(['–', '—'], "-")),
        edition: fields.text(&["edition"]),
        genre: given_kind,
        degree,
        url: fields.own_text(entry, "url"),
        doi: fields.own_text(entry, "doi").map(|doi| bare_doi(&doi)),
        isbn: fields.own_text(entry, "isbn"),
        issued: fields
            .text(&["date"])
            .and_then(|date| parse_date(&date))
            .or_else(|| year_and_month(&fields)),
        accessed: fields.text(&["urldate"]).and_then(|date| parse_date(&date)),
    }
}

/// BibTeX's and BibLaTeX's entry types, as CSL's.
fn csl_type(entry_type: &str) -> &'static str {
    match entry_type.to_ascii_lowercase().as_str() {
        "article" => "article-journal",
        "book" | "mvbook" | "proceedings" | "mvproceedings" | "collection" | "booklet" | "manual" => "book",
        "incollection" | "inbook" | "bookinbook" => "chapter",
        "inproceedings" | "conference" => "paper-conference",
        "phdthesis" | "mastersthesis" | "thesis" => "thesis",
        "online" | "www" | "electronic" => "webpage",
        "techreport" | "report" => "report",
        _ => "document",
    }
}

/// The three ways a DOI is pasted into a `.bib`, as the bare `10.…` CSL wants.
fn bare_doi(doi: &str) -> String {
    let trimmed = doi.trim();
    for prefix in [
        "https://doi.org/",
        "http://doi.org/",
        "https://dx.doi.org/",
        "http://dx.doi.org/",
        "doi:",
    ] {
        // `get` answers `None` where the cut would fall inside a letter longer than a byte, as in `abcñ`;
        // indexing with `[..n]` would stop the program there.
        let start = trimmed.get(..prefix.len());
        if trimmed.len() > prefix.len() && start.is_some_and(|start| start.eq_ignore_ascii_case(prefix)) {
            return trimmed[prefix.len()..].to_string();
        }
    }
    trimmed.to_string()
}

/// An entry's fields, with its `crossref` parent behind it.
struct Fields<'a> {
    entry: &'a Entry,
    parent: Option<&'a Entry>,
    bibliography: &'a Bibliography,
}

impl Fields<'_> {
    /// The first of `names` the entry has, or else its parent has, as plain text.
    fn text(&self, names: &[&str]) -> Option<String> {
        let from = |entry: &Entry| names.iter().find_map(|name| self.own_text(entry, name));
        from(self.entry).or_else(|| self.parent.and_then(from))
    }

    /// One field of one entry, never its parent's: a chapter's title is not its book's.
    fn own_text(&self, entry: &Entry, name: &str) -> Option<String> {
        self.raw(entry, name)
            .map(|raw| tex_to_text(&raw))
            .filter(|text| !text.is_empty())
    }

    /// A field as written, `@string`s substituted, LaTeX still in it.
    fn raw(&self, entry: &Entry, name: &str) -> Option<String> {
        let field = entry.field(name)?;
        let text = self.bibliography.resolve(&field.value);
        let text = text.trim();
        (!text.is_empty()).then(|| text.to_string())
    }

    fn names(&self, name: &str) -> Vec<Name> {
        let raw = self
            .raw(self.entry, name)
            .or_else(|| self.parent.and_then(|parent| self.raw(parent, name)));
        match raw {
            Some(raw) => split_names(&raw).iter().map(|one| parse_name(one)).collect(),
            None => Vec::new(),
        }
    }
}

/// `year` and `month` together, when there is no `date`.
fn year_and_month(fields: &Fields) -> Option<CslDate> {
    let year_text = fields.text(&["year"])?;
    let digits: String = year_text.chars().take_while(char::is_ascii_digit).collect();
    let year: i32 = digits.parse().ok()?;
    let mut parts = vec![year];
    if let Some(month) = fields.text(&["month"]).and_then(|month| month_number(&month)) {
        parts.push(month);
    }
    Some(CslDate {
        date_parts: vec![parts],
    })
}

/// `6`, `06`, `June` or `jun`.
fn month_number(text: &str) -> Option<i32> {
    if let Ok(number) = text.trim().parse::<i32>() {
        return (1..=12).contains(&number).then_some(number);
    }
    const NAMES: [&str; 12] = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let start: String = text
        .trim()
        .chars()
        .take(3)
        .collect::<String>()
        .to_ascii_lowercase();
    NAMES
        .iter()
        .position(|name| *name == start)
        .map(|index| index as i32 + 1)
}

/// BibLaTeX's ISO dates: `2019`, `2019-10`, `2019-10-31`, or a range `2019/2020` (its start is kept).
fn parse_date(text: &str) -> Option<CslDate> {
    let start = text.split('/').next()?.trim();
    let parts: Vec<i32> = start
        .split('-')
        .map(|part| part.trim().parse::<i32>())
        .collect::<Result<_, _>>()
        .ok()?;
    (!parts.is_empty() && parts.len() <= 3).then(|| CslDate {
        date_parts: vec![parts],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_in_their_forms() {
        assert_eq!(
            parse_date("2019-10-31").unwrap().date_parts,
            vec![vec![2019, 10, 31]]
        );
        assert_eq!(parse_date("2019/2020").unwrap().date_parts, vec![vec![2019]]);
        assert!(parse_date("circa 1900").is_none());
        assert_eq!(month_number("June"), Some(6));
        assert_eq!(month_number("06"), Some(6));
        assert_eq!(bare_doi("https://doi.org/10.1/X"), "10.1/X");
    }

    #[test]
    fn a_doi_field_with_a_multibyte_letter_where_a_prefix_would_end_is_kept_as_it_is() {
        // Byte 4 falls inside the two-byte `ñ`: slicing there would panic.
        assert_eq!(bare_doi("abcñ and more"), "abcñ and more");
        assert_eq!(bare_doi("DOI:10.1/X"), "10.1/X");
    }
}
