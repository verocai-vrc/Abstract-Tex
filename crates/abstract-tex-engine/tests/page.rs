//! S18.18: what the Page window writes, built for real. Every choice a class offers, made on a copy of a
//! template or a small document, must build, and must lose no letter the document printed before: the
//! Letters block above all, whose two halves serve two kinds of engine.
//!
//! Ignored by default like every other real-engine test here: it needs the fetched Tectonic sidecar and,
//! on a cold cache, the network. pdfLaTeX and LuaLaTeX are tried too where they are on the `PATH`.
//! `cargo test -p abstract-tex-engine --test page -- --ignored` runs it.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use abstract_tex_includes::{
    apply_line_edits, plan_page, read_page, read_settings, Letters, LineEdit, Margins, Page, PageChange,
    Paper, Reading, Spacing,
};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// A template of the repository, or a small document of a class, in a folder of its own.
fn document(template: Option<&str>, class: &str) -> tempfile::TempDir {
    let folder = tempfile::tempdir().unwrap();
    match template {
        Some(name) => {
            for entry in fs::read_dir(repo_root().join("templates").join(name)).unwrap() {
                let entry = entry.unwrap();
                if entry.path().is_file() {
                    fs::copy(entry.path(), folder.path().join(entry.file_name())).unwrap();
                }
            }
        }
        None => {
            let main = format!(
                "\\documentclass{{{class}}}\n\\usepackage{{amsmath}}\n\\begin{{document}}\n\\chapter*{{A}}\nWords “quoted” — and dashed, ﬁne.\n\\end{{document}}\n"
            );
            let main = if class.starts_with("scrart") {
                main.replace("\\chapter*{A}\n", "")
            } else {
                main
            };
            fs::write(folder.path().join("main.tex"), main).unwrap();
        }
    }
    folder
}

fn page_of(folder: &Path) -> Page {
    read_page(folder, &read_settings(folder, Path::new("main.tex")))
}

fn offered<T>(reading: &Reading<T>) -> bool {
    !matches!(reading, Reading::NotOffered)
}

/// Every choice the class offers, with these letters.
fn everything(page: &Page, letters: Option<Letters>) -> PageChange {
    PageChange {
        letters: offered(&page.letters).then_some(letters),
        size: Some(12),
        spacing: offered(&page.spacing).then_some(Spacing::OneAndAHalf),
        paper: offered(&page.paper).then_some(Paper::A4),
        margins: offered(&page.margins).then_some(Margins {
            left: 3.0,
            right: 2.0,
            top: 3.0,
            bottom: 2.0,
        }),
    }
}

fn apply(folder: &Path, edits: &[LineEdit]) {
    let mut files: Vec<&str> = edits.iter().map(|edit| edit.file.as_str()).collect();
    files.dedup();
    for file in files {
        let text = fs::read_to_string(folder.join(file)).unwrap();
        let mine: Vec<&LineEdit> = edits.iter().filter(|edit| edit.file == file).collect();
        fs::write(folder.join(file), apply_line_edits(&text, &mine).unwrap()).unwrap();
    }
}

/// Builds `main.tex` with an engine: whether it built, what it said, and the characters it could not print.
fn build(folder: &Path, engine: &str) -> (bool, String, BTreeSet<String>) {
    let out = folder.join("out");
    fs::create_dir_all(&out).unwrap();
    let run = if engine == "tectonic" {
        let tectonic = abstract_tex_sidecar::in_repo_binaries("tectonic", &repo_root())
            .expect("run `pnpm fetch-engine` first");
        Command::new(tectonic)
            .args([
                "--outdir",
                "out",
                "--keep-logs",
                "--chatter",
                "minimal",
                "main.tex",
            ])
            .current_dir(folder)
            .output()
    } else {
        Command::new(engine)
            .args([
                "-interaction=nonstopmode",
                "-halt-on-error",
                "-output-directory=out",
                "main.tex",
            ])
            .current_dir(folder)
            .output()
    }
    .unwrap();
    let log = fs::read_to_string(out.join("main.log")).unwrap_or_default();
    let missing = log
        .lines()
        .filter(|line| line.starts_with("Missing character"))
        .map(str::to_string)
        .collect();
    let tail: String = log
        .chars()
        .rev()
        .take(2500)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    (
        run.status.success(),
        format!("{}\n{tail}", String::from_utf8_lossy(&run.stderr)),
        missing,
    )
}

fn on_path(engine: &str) -> bool {
    Command::new(engine)
        .arg("--version")
        .output()
        .is_ok_and(|run| run.status.success())
}

#[test]
#[ignore]
fn every_choice_builds_and_loses_no_letter() {
    let documents = [
        (Some("essay"), "article"),
        (Some("thesis"), "report"),
        (Some("letter"), "letter"),
        (Some("cv"), "moderncv"),
        (Some("slides"), "beamer"),
        (None, "scrartcl"),
        (None, "memoir"),
    ];
    for (template, class) in documents {
        let engines: Vec<&str> = std::iter::once("tectonic")
            .chain(
                ["pdflatex", "lualatex"]
                    .into_iter()
                    .filter(|engine| template.is_none() && on_path(engine)),
            )
            .collect();
        for engine in engines {
            let before = document(template, class);
            let (built, said, missing_before) = build(before.path(), engine);
            assert!(built, "{class} as it is, {engine}: {said}");

            for letters in [
                Some(Letters::Times),
                Some(Letters::Palatino),
                Some(Letters::Helvetica),
                None,
            ] {
                let folder = document(template, class);
                let page = page_of(folder.path());
                let change = everything(&page, letters);
                let settings = read_settings(folder.path(), Path::new("main.tex"));
                let edits = plan_page(folder.path(), &settings, &page, &change)
                    .unwrap_or_else(|refusal| panic!("{class} {letters:?}: {refusal:?}"));
                apply(folder.path(), &edits);
                let (built, said, missing) = build(folder.path(), engine);
                assert!(built, "{class} {letters:?}, {engine}: {said}");
                let lost: Vec<&String> = missing.difference(&missing_before).collect();
                assert!(lost.is_empty(), "{class} {letters:?}, {engine}: {lost:?}");
            }
        }
    }
}
