//! Prints a `.bib` file's entries as CSL-JSON, the way the application hands them to its formatter:
//! `cargo run -p texbib --example csl_json -- references.bib`. The formatter's tests are fed files made
//! with it (`src/lib/references/test-items/`), so they read exactly what Rust sends.

use std::{env, fs, process};

fn main() {
    let Some(path) = env::args().nth(1) else {
        eprintln!("usage: csl_json <file.bib>");
        process::exit(2);
    };
    let source = fs::read_to_string(&path).unwrap_or_else(|error| {
        eprintln!("could not read {path}: {error}");
        process::exit(1);
    });
    let bibliography = texbib::parse(&source);
    let items: Vec<_> = bibliography
        .entries()
        .map(|entry| texbib::csl::to_csl(entry, None, &bibliography))
        .collect();
    println!(
        "{}",
        serde_json::to_string_pretty(&items).expect("CSL items always serialise")
    );
}
