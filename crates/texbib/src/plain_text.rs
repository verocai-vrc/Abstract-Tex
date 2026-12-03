//! LaTeX in a `.bib` field read as plain text, the reverse of what `tex_text.rs` does: accents composed
//! (`{\"o}` → `ö`, `\c{c}` → `ç`), quotes and dashes typeset (``` `` ``` → `“`, `--` → `–`), braces
//! dropped, `~` a no-break space, and the three font commands a title carries — `\emph`, `\textbf`,
//! `\textsc` — turned into the `<i>`, `<b>` and small-caps marks a citation style's formatter reads
//! inside a field. Any other command keeps its argument and loses its name.
//!
//! **What it owns:** that reading, one character at a time. **What it must never do:** guess at maths:
//! `$x_1$` is read like any other text, its dollars kept. Text in, text out, like the rest of the crate.

/// A field's LaTeX as plain text: accents composed, quotes and dashes typeset, braces dropped, and the
/// three font commands a title carries — `\emph`, `\textbf`, `\textsc` — as the `<i>`, `<b>` and
/// small-caps marks CSL's formatters understand inside a field. Any other command keeps its argument and
/// loses its name.
pub fn tex_to_text(tex: &str) -> String {
    let characters: Vec<char> = tex.chars().collect();
    let mut text = String::with_capacity(tex.len());
    let mut at = 0;
    while at < characters.len() {
        let character = characters[at];
        match character {
            '\\' => at = command(&characters, at, &mut text),
            '{' | '}' => at += 1,
            '~' => {
                text.push('\u{a0}');
                at += 1;
            }
            '-' => {
                let run = characters[at..].iter().take_while(|&&c| c == '-').count();
                text.push_str(match run {
                    1 => "-",
                    2 => "–",
                    _ => "—",
                });
                at += run.min(3);
            }
            '`' | '\'' if characters.get(at + 1) == Some(&character) => {
                text.push(if character == '`' { '“' } else { '”' });
                at += 2;
            }
            '`' => {
                text.push('‘');
                at += 1;
            }
            _ => {
                text.push(character);
                at += 1;
            }
        }
    }
    // ASCII spaces only: the no-break space a `~` made is a character, not a gap to close.
    text.split_ascii_whitespace().collect::<Vec<_>>().join(" ")
}

/// One command starting at the backslash at `at`, written into `text`; returns where reading goes on.
fn command(characters: &[char], at: usize, text: &mut String) -> usize {
    let Some(&next) = characters.get(at + 1) else {
        return at + 1;
    };
    if "'`^\"~=.".contains(next) {
        let (base, after) = accent_base(characters, at + 2);
        text.push_str(&compose(next, &base));
        return after;
    }
    if !next.is_ascii_alphabetic() {
        // `\&`, `\%`, `\_` and the rest print their character; `\\`, `\,` and `\ ` print a space.
        match next {
            '&' | '%' | '$' | '#' | '_' | '{' | '}' => text.push(next),
            '-' | '/' => {}
            _ => text.push(' '),
        }
        return at + 2;
    }
    let name_end = (at + 1..characters.len())
        .find(|&i| !characters[i].is_ascii_alphabetic())
        .unwrap_or(characters.len());
    let name: String = characters[at + 1..name_end].iter().collect();
    // TeX swallows the spaces after a command's name.
    let mut after = name_end;
    while characters.get(after) == Some(&' ') {
        after += 1;
    }
    if name.len() == 1 && "cvuHkrdb".contains(name.as_str()) {
        let (base, after) = accent_base(characters, after);
        text.push_str(&compose(name.chars().next().unwrap_or(' '), &base));
        return after;
    }
    let symbol = match name.as_str() {
        "ss" => Some("ß"),
        "o" => Some("ø"),
        "O" => Some("Ø"),
        "ae" => Some("æ"),
        "AE" => Some("Æ"),
        "oe" => Some("œ"),
        "OE" => Some("Œ"),
        "aa" => Some("å"),
        "AA" => Some("Å"),
        "l" => Some("ł"),
        "L" => Some("Ł"),
        "i" => Some("ı"),
        "ldots" | "dots" | "textellipsis" => Some("…"),
        "textendash" => Some("–"),
        "textemdash" => Some("—"),
        "textquoteright" => Some("’"),
        "textquoteleft" => Some("‘"),
        "S" => Some("§"),
        "textasciitilde" => Some("~"),
        _ => None,
    };
    if let Some(symbol) = symbol {
        text.push_str(symbol);
        return after;
    }
    let mark = match name.as_str() {
        "emph" | "textit" | "textsl" | "mkbibemph" => Some(("<i>", "</i>")),
        "textbf" | "mkbibbold" => Some(("<b>", "</b>")),
        "textsc" => Some(("<span style=\"font-variant:small-caps;\">", "</span>")),
        _ => None,
    };
    match (mark, characters.get(after)) {
        (Some((open, close)), Some('{')) => {
            let inner_end = matching(characters, after).unwrap_or(characters.len());
            let inner: String = characters[after + 1..inner_end].iter().collect();
            text.push_str(open);
            text.push_str(&tex_to_text(&inner));
            text.push_str(close);
            inner_end + 1
        }
        // Any other command: its name goes and its argument, braces and all, is read as text.
        _ => after,
    }
}

/// The letter an accent sits on, `o` in `\"o`, `\"{o}` or `\" o`, and where reading goes on after it.
/// `\i` in `\'{\i}` is the dotless i, which takes the accent as an i.
fn accent_base(characters: &[char], mut at: usize) -> (String, usize) {
    while characters.get(at) == Some(&' ') {
        at += 1;
    }
    match characters.get(at) {
        Some('{') => {
            let end = matching(characters, at).unwrap_or(characters.len());
            let inner: String = characters[at + 1..end].iter().collect();
            let base = if inner.trim() == "\\i" {
                "i".to_string()
            } else {
                tex_to_text(&inner)
            };
            (base, end + 1)
        }
        Some('\\') if characters.get(at + 1) == Some(&'i') => ("i".to_string(), at + 2),
        Some(&base) => (base.to_string(), at + 1),
        None => (String::new(), at),
    }
}

/// The index of the `}` that closes the `{` at `open` in `characters`.
fn matching(characters: &[char], open: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (at, &character) in characters.iter().enumerate().skip(open) {
        match character {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
    }
    None
}

/// A letter with an accent, as one precomposed character when there is one, or else the letter
/// followed by the combining accent.
fn compose(accent: char, base: &str) -> String {
    const PRECOMPOSED: [(char, &str, &str); 13] = [
        ('\'', "aeiouyAEIOUYcCnNsSzZlLrR", "áéíóúýÁÉÍÓÚÝćĆńŃśŚźŹĺĹŕŔ"),
        ('`', "aeiouAEIOU", "àèìòùÀÈÌÒÙ"),
        ('^', "aeiouAEIOU", "âêîôûÂÊÎÔÛ"),
        ('"', "aeiouyAEIOUY", "äëïöüÿÄËÏÖÜŸ"),
        ('~', "aonAON", "ãõñÃÕÑ"),
        ('c', "cCsStT", "çÇşŞţŢ"),
        ('v', "cCsSzZrReEnNdD", "čČšŠžŽřŘěĚňŇďĎ"),
        ('u', "aAgG", "ăĂğĞ"),
        ('H', "oOuU", "őŐűŰ"),
        ('r', "aAuU", "åÅůŮ"),
        ('k', "aAeE", "ąĄęĘ"),
        ('.', "zZeEI", "żŻėĖİ"),
        ('=', "aeiouAEIOU", "āēīōūĀĒĪŌŪ"),
    ];
    let mut letters = base.chars();
    let (Some(letter), None) = (letters.next(), letters.next()) else {
        return base.to_string();
    };
    for (mark, plain, accented) in PRECOMPOSED {
        if mark == accent {
            if let Some(index) = plain.chars().position(|c| c == letter) {
                if let Some(composed) = accented.chars().nth(index) {
                    return composed.to_string();
                }
            }
        }
    }
    let combining = match accent {
        '\'' => '\u{301}',
        '`' => '\u{300}',
        '^' => '\u{302}',
        '"' => '\u{308}',
        '~' => '\u{303}',
        '=' => '\u{304}',
        '.' => '\u{307}',
        'c' => '\u{327}',
        'v' => '\u{30c}',
        'u' => '\u{306}',
        'H' => '\u{30b}',
        'k' => '\u{328}',
        'r' => '\u{30a}',
        'd' => '\u{323}',
        _ => '\u{331}',
    };
    format!("{letter}{combining}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dashes_quotes_and_spaces() {
        assert_eq!(
            tex_to_text("1--5 and A---B, `one' and ``two''"),
            "1–5 and A—B, ‘one' and “two”"
        );
        assert_eq!(tex_to_text("Fig.~3"), "Fig.\u{a0}3");
        assert_eq!(
            tex_to_text("{\\'E}cole \\c{c}a \\v{S}koda {\\aa}"),
            "École ça Škoda å"
        );
        assert_eq!(tex_to_text("\\'{\\i}ndice \\~{a}"), "índice ã");
        assert_eq!(
            tex_to_text("a \\& b 50\\% \\textbf{bold}"),
            "a & b 50% <b>bold</b>"
        );
        assert_eq!(tex_to_text("\\d{a}"), "a\u{323}");
    }
}
