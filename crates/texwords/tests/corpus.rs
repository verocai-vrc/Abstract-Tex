//! Every `.tex` file of the templates and the fixtures: the new counts agree with `count_prose`, which
//! Git's history has used since S10.3c, and the spans under the headings add up to the whole file.

use std::fs;
use std::path::{Path, PathBuf};

fn tex_files(folder: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            tex_files(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "tex") {
            found.push(path);
        }
    }
}

#[test]
fn every_template_and_fixture_counts_the_same_three_ways() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut files = Vec::new();
    tex_files(&root.join("templates"), &mut files);
    tex_files(&root.join("fixtures"), &mut files);
    assert!(files.len() > 20, "found only {} files", files.len());

    let mut failures = Vec::new();
    for path in files {
        // A fixture that is deliberately not UTF-8 is skipped: callers never pass one either.
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let words = texwords::count_prose(&text);
        let counted = texwords::count(&text).words;
        let by_heading: usize = texwords::count_by_heading(&text)
            .iter()
            .map(|span| span.count.words)
            .sum();
        if counted != words || by_heading != words {
            failures.push(format!(
                "{}: count_prose {words}, count {counted}, by heading {by_heading}",
                path.display()
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
