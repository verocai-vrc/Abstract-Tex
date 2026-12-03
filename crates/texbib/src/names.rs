//! BibTeX's names: an `author` or `editor` field split into people, and each person into family name,
//! given names, particle and suffix, in any of the three forms BibTeX accepts ("First von Last",
//! "von Last, First", "von Last, Jr, First"). A name wholly in braces, `{World Health Organization}`,
//! is a body's and kept whole.
//!
//! The parts are the ones the Citation Style Language names, and serialise as CSL-JSON does, because a
//! citation style is what reads them (`csl.rs`).
//!
//! **What it must never do:** guess beyond BibTeX's own rules — a lower-case word before the family name
//! is a particle, braces protect — or change the spelling it was given.

use serde::Serialize;

use crate::tex_to_text;

/// A person, or a body written as one name ("Associação Brasileira de Normas Técnicas").
///
/// `#[serde(untagged)]` writes each variant as its fields alone, with no name for the variant, which is
/// what CSL-JSON expects: `{"family": …, "given": …}` or `{"literal": …}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum Name {
    /// Someone with a family name.
    Person(Person),
    /// A body's name, printed as it is.
    Literal {
        /// The whole name.
        literal: String,
    },
}

/// A person's name in its parts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub struct Person {
    /// The family name, without its particle.
    pub family: String,
    /// The given names or initials.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub given: Option<String>,
    /// "dos" in "Santos, Antonio Raimundo dos": left out when only the family name is printed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dropping_particle: Option<String>,
    /// "von" in "von Neumann": kept with the family name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub non_dropping_particle: Option<String>,
    /// "Jr.", "III".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suffix: Option<String>,
}

/// A name field split at each ` and ` outside braces: `{Barnes and Noble} and Smith, J.` is two names.
pub fn split_names(raw: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut current = String::new();
    let mut depth = 0usize;
    for word in raw.split_whitespace() {
        if depth == 0 && word.eq_ignore_ascii_case("and") && !current.is_empty() {
            names.push(std::mem::take(&mut current));
            continue;
        }
        for character in word.chars() {
            match character {
                '{' => depth += 1,
                '}' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(word);
    }
    if !current.is_empty() {
        names.push(current);
    }
    names
}

/// The particles of Portuguese names, which ABNT leaves after the given names ("SANTOS, Antonio
/// Raimundo dos") and out of a citation ("Santos, 2007"). Any other lower-case particle, such as
/// "von" or "van der", stays with the family name.
const DROPPING_PARTICLES: [&str; 5] = ["da", "das", "de", "do", "dos"];

/// One name in any of BibTeX's three forms: "First von Last", "von Last, First", "von Last, Jr, First".
/// A name wholly in braces is a body's name and kept whole.
pub fn parse_name(raw: &str) -> Name {
    let trimmed = raw.trim();
    if trimmed.starts_with('{') && closing_brace(trimmed, 0) == Some(trimmed.len() - 1) {
        return Name::Literal {
            literal: tex_to_text(&trimmed[1..trimmed.len() - 1]),
        };
    }
    let parts = split_outside_braces(trimmed, ',');
    let (family_words, given, suffix): (Vec<&str>, Option<String>, Option<String>) = match parts.as_slice() {
        [whole] => {
            let words: Vec<&str> = whole.split_whitespace().collect();
            // The particle starts at the first lower-case word before the last one.
            let last = words.len().saturating_sub(1);
            let particle_at = words[..last]
                .iter()
                .position(|word| starts_lower_case(word))
                .unwrap_or(last);
            let given = (particle_at > 0).then(|| words[..particle_at].join(" "));
            (words[particle_at..].to_vec(), given, None)
        }
        [family, given] => (family.split_whitespace().collect(), Some(given.to_string()), None),
        [family, suffix, given, ..] => (
            family.split_whitespace().collect(),
            Some(given.to_string()),
            Some(suffix.to_string()),
        ),
        [] => (Vec::new(), None, None),
    };
    // Leading lower-case words of the family part are its particle, but never all of it.
    let particle_words = family_words
        .iter()
        .take(family_words.len().saturating_sub(1))
        .take_while(|word| starts_lower_case(word))
        .count();
    let particle = family_words[..particle_words].join(" ");
    let mut person = Person {
        family: tex_to_text(&family_words[particle_words..].join(" ")),
        given: given
            .map(|given| tex_to_text(&given))
            .filter(|given| !given.is_empty()),
        suffix: suffix
            .map(|suffix| tex_to_text(&suffix))
            .filter(|suffix| !suffix.is_empty()),
        ..Person::default()
    };
    if !particle.is_empty() {
        let particle = tex_to_text(&particle);
        if particle
            .split_whitespace()
            .all(|word| DROPPING_PARTICLES.contains(&word))
        {
            person.dropping_particle = Some(particle);
        } else {
            person.non_dropping_particle = Some(particle);
        }
    }
    Name::Person(person)
}

/// Whether a name word starts with a lower-case letter, as BibTeX decides a "von" part: a word that
/// starts with a brace is never one.
fn starts_lower_case(word: &str) -> bool {
    word.chars().next().is_some_and(char::is_lowercase)
}

/// `text` split at each `separator` outside braces, each part trimmed.
fn split_outside_braces(text: &str, separator: char) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0usize;
    let mut start = 0;
    for (at, character) in text.char_indices() {
        match character {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            _ if character == separator && depth == 0 => {
                parts.push(text[start..at].trim());
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(text[start..].trim());
    parts
}

/// The byte index of the `}` that closes the `{` at `open`, if there is one.
fn closing_brace(text: &str, open: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (at, character) in text[open..].char_indices() {
        match character {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(open + at);
                }
            }
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_in_their_three_forms() {
        let person = |raw: &str| match parse_name(raw) {
            Name::Person(person) => person,
            Name::Literal { literal } => panic!("{raw} read as a body: {literal}"),
        };
        let first_last = person("Ludwig van Beethoven");
        assert_eq!(first_last.family, "Beethoven");
        assert_eq!(first_last.given.as_deref(), Some("Ludwig"));
        assert_eq!(first_last.non_dropping_particle.as_deref(), Some("van"));
        let with_suffix = person("King, Jr., Martin Luther");
        assert_eq!(with_suffix.suffix.as_deref(), Some("Jr."));
        assert_eq!(with_suffix.given.as_deref(), Some("Martin Luther"));
        assert_eq!(person("Plato").family, "Plato");
        assert_eq!(
            split_names("{Barnes and Noble} and Smith, J."),
            vec!["{Barnes and Noble}", "Smith, J."]
        );
    }

    #[test]
    fn portuguese_particles_drop_and_a_braced_body_stays_whole() {
        match parse_name("da Silva, Roberto") {
            Name::Person(person) => {
                assert_eq!(person.family, "Silva");
                assert_eq!(person.dropping_particle.as_deref(), Some("da"));
                assert_eq!(person.non_dropping_particle, None);
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(
            parse_name("{World Health Organization}"),
            Name::Literal {
                literal: "World Health Organization".to_string()
            }
        );
    }
}
