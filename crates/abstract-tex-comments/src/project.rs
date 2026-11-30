//! Opening the one repository a document's comments live in, from its folder (S18.15): the
//! document's own Git repository when the folder is one, or else a store of our own, so that a
//! document with no Git can be commented on too. When the folder becomes a repository later, what
//! was kept in our store is brought across the first time both are there, and our store is kept.
//! Which repository a folder *is* is `abstract-tex-snapshot`'s answer, because it is a guard and
//! must be the same one everywhere.
//!
//! Every function here is the `&Path`-based sibling of one in [`crate::store`], so a caller that
//! only has a project folder — `src-tauri` — never needs to know what a `git2::Repository` is.

use std::path::Path;

use abstract_tex_snapshot::repository_at;
use git2::Repository;

use crate::store::{self, CommentRecord, CommentsError, LoadedComment, MergeOutcome};

/// Where comments are kept for a folder that is not itself a Git repository: a bare repository
/// of our own, under the folder DESIGN.md §5.8 already reserves for us.
///
/// A different physical repository from `abstract-tex-snapshot`'s own `.abstract-tex/snapshots.git`
/// — each hidden-ref crate owns its own, so one never has to know the other's ref names to avoid
/// colliding with them.
const OWN_REPOSITORY: &str = ".abstract-tex/comments.git";

/// Where a document's comments are kept (S18.15).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeptIn {
    /// The folder is a Git repository: in its history, on a ref of their own, and sent by *Sync*.
    TheDocumentsGit,
    /// It is not, or is only somewhere inside a larger one: in our own store, on this computer only.
    ThisComputer,
}

/// Where `project_dir`'s comments are kept. Only a repository whose folder is exactly this one
/// counts: a document inside a folder of papers must not write its notes into that folder's history.
pub fn kept_in(project_dir: &Path) -> KeptIn {
    if repository_at(project_dir).is_some() {
        KeptIn::TheDocumentsGit
    } else {
        KeptIn::ThisComputer
    }
}

/// Our own store, if one was ever made.
fn ours(project_dir: &Path) -> Option<Repository> {
    Repository::open_bare(project_dir.join(OWN_REPOSITORY)).ok()
}

/// The document's own repository, with what was kept on this computer brought across first: the
/// folder may have become a Git repository since. The old store is left as it was.
fn theirs(project_dir: &Path) -> Result<Option<Repository>, CommentsError> {
    let Some(theirs) = repository_at(project_dir) else {
        return Ok(None);
    };
    if let Some(ours) = ours(project_dir) {
        store::carry_across(&ours, &theirs)?;
    }
    Ok(Some(theirs))
}

/// The repository a comment is *written* into: the document's own, or ours, made the first time.
fn open_or_create(project_dir: &Path) -> Result<Repository, CommentsError> {
    if let Some(theirs) = theirs(project_dir)? {
        return Ok(theirs);
    }
    match ours(project_dir) {
        Some(repository) => Ok(repository),
        None => Repository::init_bare(project_dir.join(OWN_REPOSITORY)).map_err(CommentsError::Write),
    }
}

/// The repository comments would be *read* from, without making one — asking "does this project
/// have any comments?" must never itself leave a repository behind where there was none, the same
/// reasoning `abstract-tex-snapshot::open_existing`'s own doc gives.
fn open_existing(project_dir: &Path) -> Result<Option<Repository>, CommentsError> {
    Ok(theirs(project_dir)?.or_else(|| ours(project_dir)))
}

/// The name a comment is signed with: the one Git has for this person, else the one chosen in the
/// app's Preferences, else "Author". Writing a comment never asks anyone to configure Git.
pub fn author(project_dir: &Path, chosen: &str) -> String {
    let named_by_git = match open_existing(project_dir).ok().flatten() {
        Some(repository) => repository
            .signature()
            .ok()
            .and_then(|who| who.name().map(str::to_string)),
        None => git2::Config::open_default()
            .and_then(|config| config.get_string("user.name"))
            .ok(),
    };
    [named_by_git.unwrap_or_default(), chosen.to_string()]
        .into_iter()
        .map(|name| name.trim().to_string())
        .find(|name| !name.is_empty())
        .unwrap_or_else(|| "Author".to_string())
}

/// [`store::add`] against the repository `project_dir` names.
pub fn add(project_dir: &Path, record: &CommentRecord) -> Result<String, CommentsError> {
    store::add(&open_or_create(project_dir)?, record)
}

/// [`store::resolve`] against the repository `project_dir` names.
pub fn resolve(
    project_dir: &Path,
    comment_id: &str,
    author: &str,
    resolved: bool,
    created: i64,
) -> Result<String, CommentsError> {
    store::resolve(
        &open_or_create(project_dir)?,
        comment_id,
        author,
        resolved,
        created,
    )
}

/// [`store::load`] against the repository `project_dir` names — an empty list, not an error, for
/// a project that has no comments repository at all yet (nobody has commented, or fetched anyone
/// else's comment, so there is nothing to open and nothing to report).
pub fn load(
    project_dir: &Path,
    read_file: impl Fn(&str) -> Option<String>,
) -> Result<Vec<LoadedComment>, CommentsError> {
    match open_existing(project_dir)? {
        Some(repository) => store::load(&repository, read_file),
        None => Ok(Vec::new()),
    }
}

/// The repository *Sync* exchanges comments through: the document's own Git, with what was kept on
/// this computer already brought in, or `None` where they are kept on this computer only.
pub fn shared(project_dir: &Path) -> Result<Option<Repository>, CommentsError> {
    theirs(project_dir)
}

/// Fetch, merge, and push — in that order, the same order `abstract-tex-git::sync` already uses
/// for the author's own branch — against the document's own repository. *Sync*'s own explicit
/// refspec (DESIGN.md §5.6): this never rides along with a branch push or fetch, and a branch sync
/// never sends this ref either. Comments kept on this computer go nowhere: nothing is asked of the
/// network for them.
pub fn sync(project_dir: &Path, remote_name: &str) -> Result<MergeOutcome, CommentsError> {
    let Some(repository) = shared(project_dir)? else {
        return Ok(MergeOutcome::NothingToMerge);
    };
    store::fetch(&repository, remote_name)?;
    let outcome = store::merge_from(&repository, remote_name)?;
    store::push(&repository, remote_name)?;
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn record(file: &str, quote_in: &str, author: &str, body: &str) -> CommentRecord {
        let start = quote_in.find("result").unwrap();
        let end = start + "result".len();
        CommentRecord {
            file: file.to_string(),
            anchor: crate::Anchor::capture(quote_in, start, end).unwrap(),
            author: author.to_string(),
            body: body.to_string(),
            created: 0,
        }
    }

    #[test]
    fn a_project_with_no_comments_yet_loads_as_an_empty_list_and_creates_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let loaded = load(tmp.path(), |_| None).unwrap();
        assert_eq!(loaded, Vec::new());
        assert!(
            !tmp.path().join(OWN_REPOSITORY).exists(),
            "a read must never create the repository it is asking about"
        );
    }

    #[test]
    fn adding_a_comment_to_a_project_with_no_git_repository_uses_our_own() {
        let tmp = tempfile::tempdir().unwrap();
        let text = "the result was significant";
        fs::write(tmp.path().join("main.tex"), text).unwrap();

        add(tmp.path(), &record("main.tex", text, "ada", "says who?")).unwrap();

        assert!(tmp.path().join(OWN_REPOSITORY).exists());
        let files: std::collections::HashMap<&str, &str> = [("main.tex", text)].into_iter().collect();
        let loaded = load(tmp.path(), |f| files.get(f).map(|s| s.to_string())).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].record.body, "says who?");
    }

    #[test]
    fn adding_a_comment_to_a_project_that_is_already_a_git_repository_uses_that_one() {
        let tmp = tempfile::tempdir().unwrap();
        Repository::init(tmp.path()).unwrap();
        let text = "the result stands";
        fs::write(tmp.path().join("main.tex"), text).unwrap();

        add(tmp.path(), &record("main.tex", text, "ada", "?")).unwrap();

        assert!(
            !tmp.path().join(OWN_REPOSITORY).exists(),
            "an author's own repository must not grow a second, unused one alongside it"
        );
        let repository = Repository::open(tmp.path()).unwrap();
        assert_eq!(store::load_all(&repository).unwrap().len(), 1);
    }

    fn loaded(dir: &Path, text: &str) -> Vec<LoadedComment> {
        load(dir, |file| (file == "main.tex").then(|| text.to_string())).unwrap()
    }

    #[test]
    fn a_folder_with_no_git_keeps_comments_in_its_own_store() {
        let tmp = tempfile::tempdir().unwrap();
        let text = "the result was significant";
        fs::write(tmp.path().join("main.tex"), text).unwrap();

        add(tmp.path(), &record("main.tex", text, "ada", "says who?")).unwrap();

        assert_eq!(loaded(tmp.path(), text).len(), 1);
        assert!(!tmp.path().join(".git").exists(), "no Git repository is made");
        assert_eq!(kept_in(tmp.path()), KeptIn::ThisComputer);
    }

    #[test]
    fn a_folder_inside_a_larger_repository_keeps_its_own_too() {
        let tmp = tempfile::tempdir().unwrap();
        Repository::init(tmp.path()).unwrap();
        let paper = tmp.path().join("papers").join("draft");
        fs::create_dir_all(&paper).unwrap();
        let text = "the result improves on prior work";
        fs::write(paper.join("main.tex"), text).unwrap();

        add(&paper, &record("main.tex", text, "ada", "?")).unwrap();

        assert_eq!(kept_in(&paper), KeptIn::ThisComputer);
        assert_eq!(loaded(&paper, text).len(), 1);
        let larger = Repository::open(tmp.path()).unwrap();
        assert!(
            larger.find_reference(store::COMMENTS_REF).is_err(),
            "the larger repository's history is not written to"
        );
    }

    #[test]
    fn reading_makes_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(loaded(tmp.path(), ""), Vec::new());
        assert!(!tmp.path().join(".abstract-tex").exists());
        assert!(!tmp.path().join(".git").exists());
    }

    #[test]
    fn when_git_arrives_they_come_across_once_and_the_old_store_stays() {
        let tmp = tempfile::tempdir().unwrap();
        let text = "the result stands";
        fs::write(tmp.path().join("main.tex"), text).unwrap();
        let first = add(tmp.path(), &record("main.tex", text, "ada", "one")).unwrap();
        add(tmp.path(), &record("main.tex", text, "ada", "two")).unwrap();
        resolve(tmp.path(), &first, "ada", true, 1).unwrap();

        let theirs = Repository::init(tmp.path()).unwrap();
        assert_eq!(kept_in(tmp.path()), KeptIn::TheDocumentsGit);
        let listed = loaded(tmp.path(), text);
        assert_eq!(listed.len(), 2);
        assert!(listed
            .iter()
            .any(|comment| comment.id == first && comment.resolved));
        assert_eq!(
            store::load_all(&theirs).unwrap().len(),
            2,
            "they are in the document's Git now"
        );
        assert!(tmp.path().join(OWN_REPOSITORY).exists(), "the old store stays");

        let ours = Repository::open_bare(tmp.path().join(OWN_REPOSITORY)).unwrap();
        assert_eq!(
            store::carry_across(&ours, &theirs).unwrap(),
            0,
            "a second time, nothing is copied"
        );
    }

    #[test]
    fn comments_made_on_both_sides_are_all_there() {
        let tmp = tempfile::tempdir().unwrap();
        let text = "the result stands";
        fs::write(tmp.path().join("main.tex"), text).unwrap();
        add(tmp.path(), &record("main.tex", text, "ada", "here")).unwrap();
        let theirs = Repository::init(tmp.path()).unwrap();
        store::add(&theirs, &record("main.tex", text, "bo", "there")).unwrap();

        let listed = loaded(tmp.path(), text);
        let mut bodies: Vec<&str> = listed
            .iter()
            .map(|comment| comment.record.body.as_str())
            .collect();
        bodies.sort();
        assert_eq!(bodies, vec!["here", "there"]);
        assert!(listed
            .iter()
            .all(|comment| comment.status != store::AnchorStatus::FileMissing));
    }

    #[test]
    fn syncing_a_store_of_our_own_sends_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let text = "the result stands";
        fs::write(tmp.path().join("main.tex"), text).unwrap();
        add(tmp.path(), &record("main.tex", text, "ada", "?")).unwrap();
        // A remote that cannot be reached: asking it anything would be an error.
        let ours = Repository::open_bare(tmp.path().join(OWN_REPOSITORY)).unwrap();
        ours.remote("origin", "file:///nowhere/at/all").unwrap();

        assert_eq!(sync(tmp.path(), "origin").unwrap(), MergeOutcome::NothingToMerge);
    }

    #[test]
    fn the_author_is_the_one_chosen_in_the_app_when_git_names_none() {
        let tmp = tempfile::tempdir().unwrap();
        let repository = Repository::init(tmp.path()).unwrap();
        // An empty name here hides whatever this computer's own Git settings say.
        repository.config().unwrap().set_str("user.name", "").unwrap();
        assert_eq!(author(tmp.path(), "Ana"), "Ana");
        assert_eq!(author(tmp.path(), "  "), "Author");
        repository.config().unwrap().set_str("user.name", "Bo").unwrap();
        assert_eq!(author(tmp.path(), "Ana"), "Bo");
    }

    #[test]
    fn resolving_through_the_project_wrapper_folds_into_a_load_the_same_way() {
        let tmp = tempfile::tempdir().unwrap();
        let text = "the result stands";
        fs::write(tmp.path().join("main.tex"), text).unwrap();
        let id = add(tmp.path(), &record("main.tex", text, "ada", "?")).unwrap();

        resolve(tmp.path(), &id, "bo", true, 1).unwrap();

        let files: std::collections::HashMap<&str, &str> = [("main.tex", text)].into_iter().collect();
        let loaded = load(tmp.path(), |f| files.get(f).map(|s| s.to_string())).unwrap();
        assert!(loaded[0].resolved);
    }

    #[test]
    fn syncing_two_projects_that_each_commented_offline_leaves_both_with_everything() {
        let origin_dir = tempfile::tempdir().unwrap();
        Repository::init_bare(origin_dir.path()).unwrap();
        let origin_url = format!("file://{}", origin_dir.path().display());

        let ada_dir = tempfile::tempdir().unwrap();
        Repository::init(ada_dir.path()).unwrap();
        fs::write(ada_dir.path().join("main.tex"), "the result was clear").unwrap();
        {
            let repository = open_or_create(ada_dir.path()).unwrap();
            repository.remote("origin", &origin_url).unwrap();
        }
        add(
            ada_dir.path(),
            &record("main.tex", "the result was clear", "ada", "ada's note"),
        )
        .unwrap();

        let bo_dir = tempfile::tempdir().unwrap();
        Repository::init(bo_dir.path()).unwrap();
        fs::write(bo_dir.path().join("main.tex"), "the result was odd").unwrap();
        {
            let repository = open_or_create(bo_dir.path()).unwrap();
            repository.remote("origin", &origin_url).unwrap();
        }
        add(
            bo_dir.path(),
            &record("main.tex", "the result was odd", "bo", "bo's note"),
        )
        .unwrap();

        sync(ada_dir.path(), "origin").unwrap();
        sync(bo_dir.path(), "origin").unwrap();
        sync(ada_dir.path(), "origin").unwrap();

        let mut ada_bodies: Vec<String> = load(ada_dir.path(), |_| None)
            .unwrap()
            .into_iter()
            .map(|c| c.record.body)
            .collect();
        ada_bodies.sort();
        assert_eq!(ada_bodies, vec!["ada's note", "bo's note"]);

        let mut bo_bodies: Vec<String> = load(bo_dir.path(), |_| None)
            .unwrap()
            .into_iter()
            .map(|c| c.record.body)
            .collect();
        bo_bodies.sort();
        assert_eq!(bo_bodies, vec!["ada's note", "bo's note"]);
    }
}
