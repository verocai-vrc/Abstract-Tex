//! The generated references file (S21.6): `abstract-references.tex`, beside the main file, which a
//! document with one of the app's reference styles reads with `\input{abstract-references}`.
//!
//! The window makes the file's text (the formatter runs there, in a Worker); this module owns only
//! where the file goes and writing it when its text changed. A build follows a write, so writing the
//! same text again would cost the author a build for nothing.
//!
//! It must never decide what the file says, and the bibliography index must never read it as the
//! author's text: it defines `\citep` and redefines `\bibliography`, which a scan would take for a
//! citation and a `.bib` file. [`is_generated`] is how the index tells. (The word count does not
//! need to: it counts what follows `\begin{document}`, and the file is read among the settings.)

use std::path::{Path, PathBuf};

use crate::project::write_atomically;

/// The file's name. The window's `REFERENCES_FILE` (`src/lib/references/references-file.ts`) is the same.
pub const FILE_NAME: &str = "abstract-references.tex";

/// Where the file goes: beside the main file, since `\input` is read relative to the folder the
/// engine runs in, which is the main file's.
pub fn path_beside(root_file: &Path) -> PathBuf {
    root_file.with_file_name(FILE_NAME)
}

/// Whether a project file is the generated one, by its name, wherever it is.
pub fn is_generated(path: &Path) -> bool {
    path.file_name().is_some_and(|name| name == FILE_NAME)
}

/// Write `text` to `path` unless the file there already holds exactly it; true when it wrote.
///
/// A file that differs is written over whatever made it differ, a hand edit included: its first
/// comment says a change made there is lost. `before_write` is told the path and the bytes just
/// before the write, so the caller can remember the write and its watcher can ignore the echo.
///
/// `impl FnOnce(..)` takes any closure that is called at most once. A plain function pointer would
/// do for a test, but the app's caller has to capture the project's write memory, which only a
/// closure can.
pub fn write_if_changed(
    path: &Path,
    text: &str,
    before_write: impl FnOnce(&Path, &[u8]),
) -> std::io::Result<bool> {
    // A file that cannot be read (there is none yet, most often) is simply written.
    if let Ok(on_disk) = std::fs::read(path) {
        if on_disk == text.as_bytes() {
            return Ok(false);
        }
    }
    before_write(path, text.as_bytes());
    write_atomically(path, text)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_goes_beside_the_main_file() {
        assert_eq!(
            path_beside(Path::new("thesis/main.tex")),
            Path::new("thesis/abstract-references.tex")
        );
        assert!(is_generated(Path::new("thesis/abstract-references.tex")));
        assert!(!is_generated(Path::new("thesis/references.tex")));
    }

    #[test]
    fn the_same_text_is_written_once() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE_NAME);
        let mut told = 0;
        assert!(write_if_changed(&path, "% one\n", |_, _| told += 1).unwrap());
        assert!(!write_if_changed(&path, "% one\n", |_, _| told += 1).unwrap());
        assert_eq!(told, 1);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "% one\n");
    }

    #[test]
    fn a_hand_edited_file_is_written_again() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE_NAME);
        write_if_changed(&path, "% made\n", |_, _| {}).unwrap();
        std::fs::write(&path, "% made\n% and a line the author added\n").unwrap();
        assert!(write_if_changed(&path, "% made\n", |_, _| {}).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "% made\n");
    }
}
