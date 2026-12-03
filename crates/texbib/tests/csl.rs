//! `texbib::csl` on real references: the thirty examples the Sprint 21 brainstorm took from the APA 7
//! manual, IEEE's reference guide and ABNT's standards (`tests/csl-examples/`), and every `.bib` this
//! crate and the repository's fixtures already keep. Each example is checked on the fields its style
//! prints, as JSON, because JSON is what the formatter is handed.

use std::fs;
use std::path::Path;

use serde_json::{json, Value};

/// Every entry of one example file as CSL-JSON, keyed by citation key.
fn items(file: &str) -> std::collections::HashMap<String, Value> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/csl-examples")
        .join(file);
    let source = fs::read_to_string(&path).unwrap();
    let bibliography = texbib::parse(&source);
    bibliography
        .entries()
        .map(|entry| {
            let item = texbib::csl::to_csl(entry, None, &bibliography);
            (entry.key.clone(), serde_json::to_value(item).unwrap())
        })
        .collect()
}

#[test]
fn a_book_with_a_subtitle_and_a_particle() {
    let abnt = items("abnt.bib");
    assert_eq!(
        abnt["santos2007"],
        json!({
            "id": "santos2007",
            "type": "book",
            "author": [{"family": "Santos", "given": "Antonio Raimundo", "dropping-particle": "dos"}],
            "title": "Metodologia científica",
            "subtitle": "a construção do conhecimento",
            "edition": "7",
            "publisher": "Lamparina",
            "publisher-place": "Rio de Janeiro",
            "issued": {"date-parts": [[2007]]}
        })
    );
}

#[test]
fn an_article_with_an_article_number_a_doi_and_a_date_it_was_seen() {
    let abnt = items("abnt.bib");
    let moura = &abnt["moura2018"];
    assert_eq!(moura["type"], "article-journal");
    assert_eq!(moura["container-title"], "Revista da Escola de Enfermagem da USP");
    assert_eq!(moura["number"], "e03304");
    assert_eq!(moura.get("page"), None);
    assert_eq!(moura["DOI"], "10.1590/S1980-220X2017020403304");
    assert_eq!(moura["accessed"], json!({"date-parts": [[2023, 4, 7]]}));
    assert_eq!(moura["author"].as_array().unwrap().len(), 4);
}

#[test]
fn an_organisation_in_braces_is_one_literal_name() {
    let abnt = items("abnt.bib");
    assert_eq!(
        abnt["abnt2018"]["author"],
        json!([{"literal": "Associação Brasileira de Normas Técnicas"}])
    );
    assert_eq!(abnt["ibge2023"]["type"], "webpage");
}

#[test]
fn a_chapter_keeps_its_book_and_editors() {
    let abnt = items("abnt.bib");
    let romano = &abnt["romano1996"];
    assert_eq!(romano["type"], "chapter");
    assert_eq!(romano["container-title"], "História dos jovens 2");
    assert_eq!(romano["container-subtitle"], "a época contemporânea");
    assert_eq!(
        romano["editor"][1],
        json!({"family": "Schmidt", "given": "Jean-Claude"})
    );
    assert_eq!(romano["page"], "7-16");
}

#[test]
fn a_thesis_its_degree_and_an_event_paper() {
    let abnt = items("abnt.bib");
    assert_eq!(abnt["silva2015"]["type"], "thesis");
    assert_eq!(abnt["silva2015"]["genre"], "Tese (Doutorado em Educação)");
    assert_eq!(
        abnt["silva2015"]["publisher"],
        "Faculdade de Educação, Universidade de São Paulo"
    );
    assert_eq!(abnt["silva2015"]["author"][0]["dropping-particle"], "da");

    let apa = items("apa.bib");
    assert_eq!(apa["zambrano2016"]["degree"], "doctoral");
    assert_eq!(apa["zambrano2016"].get("genre"), None);

    let brayner = &abnt["brayner1994"];
    assert_eq!(brayner["type"], "paper-conference");
    assert_eq!(brayner["event-title"], "Simpósio Brasileiro de Banco de Dados");
    assert_eq!(brayner["event-place"], "São Paulo");
    assert_eq!(brayner["number"], "9");
    assert_eq!(brayner["container-title"], "Anais");
}

#[test]
fn apa_examples_quotes_issues_and_web_pages() {
    let apa = items("apa.bib");
    assert_eq!(apa["grady2019"]["issue"], "3");
    assert_eq!(apa["grady2019"]["title"], "Emotions in storybooks: A comparison of storybooks that represent ethnic and racial groups in the United States");
    assert_eq!(
        apa["jerrentrup2018"]["title"],
        "Teaching medicine with the help of “Dr. House”"
    );
    assert_eq!(apa["jerrentrup2018"]["number"], "e0193972");
    assert_eq!(apa["jerrentrup2018"]["author"].as_array().unwrap().len(), 7);
    assert_eq!(apa["bologna2019"]["container-title"], "HuffPost");
    assert_eq!(
        apa["bologna2019"]["issued"],
        json!({"date-parts": [[2019, 10, 31]]})
    );
    assert_eq!(apa["jackson2019"]["subtitle"], "From attitudes to social action");
}

#[test]
fn ieee_examples_month_macros_and_hyphenated_given_names() {
    let ieee = items("ieee.bib");
    assert_eq!(ieee["liu1997"]["issued"], json!({"date-parts": [[1997, 6]]}));
    assert_eq!(
        ieee["liu1997"]["title"],
        "TDM and TWDM de Bruijn networks and shufflenets for optical communications"
    );
    assert_eq!(
        ieee["chen1993"]["author"],
        json!([{"family": "Chen", "given": "W.-K."}])
    );
    assert_eq!(ieee["klaus1986"]["publisher-place"], "Cambridge, MA, USA");
    assert_eq!(
        ieee["williams1993"]["publisher"],
        "Dept. Elect. Eng., Harvard Univ."
    );
}

#[test]
fn latex_accents_and_marks_become_text() {
    let source = r#"@article{x, author = {M{\"u}ller, J{\'o}zef and \c{C}elik, Ay{\c s}e and von Neumann, John},
        title = {\emph{Homo sapiens} --- a {\"U}ber-review of na\"ive ``views''}, journal = {J. Q\&A}, year = 2001,
        pages = {1--5}}"#;
    let bibliography = texbib::parse(source);
    let entry = bibliography.entries().next().unwrap();
    let item = serde_json::to_value(texbib::csl::to_csl(entry, None, &bibliography)).unwrap();
    assert_eq!(item["author"][0], json!({"family": "Müller", "given": "Józef"}));
    assert_eq!(item["author"][1], json!({"family": "Çelik", "given": "Ayşe"}));
    assert_eq!(
        item["author"][2],
        json!({"family": "Neumann", "given": "John", "non-dropping-particle": "von"})
    );
    assert_eq!(
        item["title"],
        "<i>Homo sapiens</i> — a Über-review of naïve “views”"
    );
    assert_eq!(item["container-title"], "J. Q&A");
    assert_eq!(item["page"], "1-5");
}

#[test]
fn a_crossref_parent_lends_what_the_child_lacks() {
    let source =
        "@inproceedings{child, author = {A, B}, title = {Paper}, crossref = {proc}, pages = {3--4}}\n\
                  @proceedings{proc, title = {Proceedings of Things}, year = 2020, publisher = {P}}";
    let bibliography = texbib::parse(source);
    let child = bibliography.entry("child").unwrap();
    let parent = bibliography.entry("proc");
    let item = serde_json::to_value(texbib::csl::to_csl(child, parent, &bibliography)).unwrap();
    assert_eq!(item["title"], "Paper");
    assert_eq!(item["container-title"], "Proceedings of Things");
    assert_eq!(item["issued"], json!({"date-parts": [[2020]]}));
    assert_eq!(item["publisher"], "P");
}

#[test]
fn every_kept_bib_file_maps_with_an_id_and_a_type() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files: Vec<_> = Vec::new();
    for folder in [
        root.join("fixtures"),
        root.join("../../fixtures"),
        root.join("tests/csl-examples"),
    ] {
        for dir in fs::read_dir(&folder).unwrap().flatten() {
            let path = dir.path();
            if path.extension().is_some_and(|e| e == "bib") {
                files.push(path);
            } else if path.is_dir() {
                for inner in fs::read_dir(&path).unwrap().flatten() {
                    if inner.path().extension().is_some_and(|e| e == "bib") {
                        files.push(inner.path());
                    }
                }
            }
        }
    }
    assert!(files.len() > 10, "found only {files:?}");
    for file in files {
        let source = fs::read_to_string(&file).unwrap();
        let bibliography = texbib::parse(&source);
        for entry in bibliography.entries() {
            let item = texbib::csl::to_csl(entry, None, &bibliography);
            assert_eq!(item.id, entry.key, "{}", file.display());
            assert!(!item.item_type.is_empty());
        }
    }
}

/// The formatter's tests (`src/lib/references/*.test.ts`) read these examples as JSON made by
/// `cargo run -p texbib --example csl_json`; this keeps that JSON what the mapping makes today. Skipped
/// where the application's sources are not beside the crate (the crate as published).
#[test]
fn the_formatters_test_items_are_what_the_mapping_makes() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/lib/references/test-items");
    if !folder.is_dir() {
        return;
    }
    for set in ["abnt", "apa", "ieee"] {
        let kept: Value =
            serde_json::from_str(&fs::read_to_string(folder.join(format!("{set}.json"))).unwrap()).unwrap();
        let source = fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/csl-examples/{set}.bib")),
        )
        .unwrap();
        let bibliography = texbib::parse(&source);
        let made: Vec<_> = bibliography
            .entries()
            .map(|entry| texbib::csl::to_csl(entry, None, &bibliography))
            .collect();
        assert_eq!(
            kept,
            serde_json::to_value(made).unwrap(),
            "{set}.json is out of date: cargo run -p texbib --example csl_json -- tests/csl-examples/{set}.bib"
        );
    }
}
