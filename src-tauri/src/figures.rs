//! Pictures that come into the open document (S19.2): chosen, pasted or dropped. Placing them is
//! `abstract_tex_import::picture`; these are only the commands. (`pictures.rs` is something else: the small
//! pictures of page one that Home shows, S17.15.)

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use abstract_tex_import::picture::{place_picture, png_from_rgba, PictureError, Placed, Source};
use abstract_tex_import::thumbnail::{find_picture as find_picture_in, Thumbnails};
use serde::Serialize;
use tauri::State;

use crate::commands::{project_root, to_message};
use crate::AppState;

/// Where a picture went, as the window needs it.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlacedPicture {
    /// What goes in `\includegraphics{…}`.
    pub written: String,
    pub converted: bool,
    pub copied: bool,
}

/// Why a picture did not come in. A tagged enum (`{"kind": "tooLarge", ...}` in JSON), so the window says
/// each in its own words.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PictureFailure {
    NoDocument,
    Kind {
        extension: String,
    },
    TooLarge {
        bytes: u64,
    },
    Read,
    Write,
    /// Something this app did wrong, with its sentence for the log.
    Other {
        message: String,
    },
}

impl From<PictureError> for PictureFailure {
    fn from(error: PictureError) -> Self {
        match error {
            PictureError::Kind { extension } => PictureFailure::Kind { extension },
            PictureError::TooLarge { bytes } => PictureFailure::TooLarge { bytes },
            PictureError::Read(_) => PictureFailure::Read,
            PictureError::Write(_) => PictureFailure::Write,
        }
    }
}

impl From<Placed> for PlacedPicture {
    fn from(placed: Placed) -> Self {
        PlacedPicture {
            written: placed.written,
            converted: placed.converted,
            copied: placed.copied,
        }
    }
}

/// The folder new pictures go in, and how their names are written: see [`folder_for`].
fn destination(root_dir: &Path, root_file: &Path) -> (String, String) {
    folder_for(abstract_tex_includes::read_settings(root_dir, root_file).graphics_paths)
}

/// The first `\graphicspath` folder that is inside the document and ends in `/` (graphicx puts the name right
/// after it), with names written bare, as graphicx then finds them; or else `figures/`.
fn folder_for(graphics_paths: Vec<String>) -> (String, String) {
    let usable = |folder: &String| {
        folder.ends_with('/')
            && Path::new(folder).components().all(|part| {
                matches!(
                    part,
                    std::path::Component::Normal(_) | std::path::Component::CurDir
                )
            })
    };
    match graphics_paths.into_iter().find(usable) {
        Some(folder) => (folder, String::new()),
        None => ("figures".to_string(), "figures/".to_string()),
    }
}

fn open_document(state: &AppState) -> Result<(PathBuf, PathBuf), PictureFailure> {
    match project_root(state) {
        Ok(Some((root_dir, root_file, _))) => Ok((root_dir, root_file)),
        Ok(None) => Err(PictureFailure::NoDocument),
        Err(message) => Err(PictureFailure::Other { message }),
    }
}

/// A picture chosen or dropped: copied in, or used where it is. On a thread of its own: a photo can be large,
/// and a disk slow.
#[tauri::command]
pub async fn place_picture_file(
    state: State<'_, AppState>,
    path: String,
) -> Result<PlacedPicture, PictureFailure> {
    let (root_dir, root_file) = open_document(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (folder, prefix) = destination(&root_dir, &root_file);
        place_picture(&root_dir, &folder, &prefix, Source::File(Path::new(&path)))
            .map(PlacedPicture::from)
            .map_err(PictureFailure::from)
    })
    .await
    .map_err(|error| PictureFailure::Other {
        message: to_message(error),
    })?
}

/// A pasted picture. Its bytes come as the raw body of the call, not as JSON (a list of numbers would be
/// several times their size), and its name, if the clipboard had one, in the `x-picture-name` header.
#[tauri::command]
pub async fn place_picture_bytes(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<PlacedPicture, PictureFailure> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(PictureFailure::Other {
            message: "a picture's bytes were not sent raw".to_string(),
        });
    };
    let bytes = bytes.clone();
    let name = request
        .headers()
        .get("x-picture-name")
        .and_then(|value| value.to_str().ok())
        .and_then(percent_decoded)
        .filter(|name| !name.is_empty());
    let (root_dir, root_file) = open_document(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (folder, prefix) = destination(&root_dir, &root_file);
        place_picture(
            &root_dir,
            &folder,
            &prefix,
            Source::Bytes {
                bytes: &bytes,
                name: name.as_deref(),
            },
        )
        .map(PlacedPicture::from)
        .map_err(PictureFailure::from)
    })
    .await
    .map_err(|error| PictureFailure::Other {
        message: to_message(error),
    })?
}

/// A paste that reached the window with nothing in it: WebKitGTK passes the page text, but never a
/// picture. The picture is read from the clipboard here. `None` when the clipboard holds text (the editor
/// has pasted it already) or no picture.
#[tauri::command]
pub async fn place_clipboard_picture(
    state: State<'_, AppState>,
) -> Result<Option<PlacedPicture>, PictureFailure> {
    let (root_dir, root_file) = open_document(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(png) = clipboard_picture() else {
            return Ok(None);
        };
        let (folder, prefix) = destination(&root_dir, &root_file);
        place_picture(
            &root_dir,
            &folder,
            &prefix,
            Source::Bytes {
                bytes: &png,
                name: None,
            },
        )
        .map(|placed| Some(placed.into()))
        .map_err(PictureFailure::from)
    })
    .await
    .map_err(|error| PictureFailure::Other {
        message: to_message(error),
    })?
}

/// The clipboard's picture as a PNG, when it holds one and no text.
fn clipboard_picture() -> Option<Vec<u8>> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    if clipboard.get_text().is_ok_and(|text| !text.trim().is_empty()) {
        return None;
    }
    let picture = clipboard.get_image().ok()?;
    png_from_rgba(
        u32::try_from(picture.width).ok()?,
        u32::try_from(picture.height).ok()?,
        picture.bytes.into_owned(),
    )
}

/// The file an `\includegraphics` line shows (S19.7), and whether the window draws it with pdf.js.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct FoundPicture {
    pub file: String,
    /// `"image"` or `"pdf"`.
    pub kind: &'static str,
}

/// Small pictures already made, for the whole app: the last 200, at most 200 pixels tall.
fn thumbnails() -> &'static Thumbnails {
    static MADE: OnceLock<Thumbnails> = OnceLock::new();
    MADE.get_or_init(|| Thumbnails::new(200, 200))
}

/// A PDF picture larger than this is not drawn under its line.
const LARGEST_PDF: u64 = 20 * 1024 * 1024;

/// Where `\includegraphics{written}` finds its file, as the engine would; `None` when it is not there.
#[tauri::command]
pub async fn find_picture(
    state: State<'_, AppState>,
    written: String,
) -> Result<Option<FoundPicture>, PictureFailure> {
    let (root_dir, root_file) = open_document(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let settings = abstract_tex_includes::read_settings(&root_dir, &root_file);
        find_picture_in(&root_dir, &settings.graphics_paths, &written).map(|file| FoundPicture {
            kind: if file
                .extension()
                .is_some_and(|ending| ending.eq_ignore_ascii_case("pdf"))
            {
                "pdf"
            } else {
                "image"
            },
            file: file.to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(|error| PictureFailure::Other {
        message: to_message(error),
    })
}

/// A file of the open document's folder, and only of it: the window names it, and could name any file.
fn inside_document(state: &AppState, file: &str) -> Result<PathBuf, PictureFailure> {
    let (root_dir, _) = open_document(state)?;
    inside(&root_dir, file).ok_or(PictureFailure::Read)
}

/// `file` on its real path, if that is in `root_dir`.
fn inside(root_dir: &Path, file: &str) -> Option<PathBuf> {
    let root = root_dir.canonicalize().ok()?;
    let file = Path::new(file).canonicalize().ok()?;
    file.starts_with(&root).then_some(file)
}

/// A PDF's bytes, if it is no larger than `largest`.
fn pdf_bytes(file: &Path, largest: u64) -> Result<Vec<u8>, PictureFailure> {
    let length = std::fs::metadata(file).map_err(|_| PictureFailure::Read)?.len();
    if length > largest {
        return Err(PictureFailure::TooLarge { bytes: length });
    }
    std::fs::read(file).map_err(|_| PictureFailure::Read)
}

/// The small picture of a file `find_picture` found, as raw PNG bytes.
#[tauri::command]
pub async fn picture_thumbnail(
    state: State<'_, AppState>,
    file: String,
) -> Result<tauri::ipc::Response, PictureFailure> {
    let file = inside_document(&state, &file)?;
    let made = tauri::async_runtime::spawn_blocking(move || thumbnails().get(&file))
        .await
        .map_err(|error| PictureFailure::Other {
            message: to_message(error),
        })??;
    Ok(tauri::ipc::Response::new(made.as_ref().clone()))
}

/// A PDF picture's bytes, raw, for pdf.js to draw its first page; refused over 20 MB.
#[tauri::command]
pub async fn picture_pdf(
    state: State<'_, AppState>,
    file: String,
) -> Result<tauri::ipc::Response, PictureFailure> {
    let file = inside_document(&state, &file)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || pdf_bytes(&file, LARGEST_PDF))
        .await
        .map_err(|error| PictureFailure::Other {
            message: to_message(error),
        })??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// A header holds ASCII only, so the window sends the name as `encodeURIComponent` writes it. `None` when it
/// is not that.
fn percent_decoded(encoded: &str) -> Option<String> {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let hex = encoded.get(at + 1..at + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_file_of_the_document_is_given_to_the_window() {
        let document = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(document.path().join("a.png"), b"a").unwrap();
        std::fs::write(outside.path().join("b.png"), b"b").unwrap();
        let a = document.path().join("a.png");
        assert!(inside(document.path(), a.to_str().unwrap()).is_some());
        let b = outside.path().join("b.png");
        assert_eq!(inside(document.path(), b.to_str().unwrap()), None);
        let escape = document
            .path()
            .join("../")
            .join(outside.path().file_name().unwrap())
            .join("b.png");
        assert_eq!(inside(document.path(), escape.to_str().unwrap()), None);
    }

    #[test]
    fn new_pictures_go_to_a_graphicspath_folder_only_when_the_engine_finds_them_there() {
        let to = |paths: &[&str]| folder_for(paths.iter().map(|p| p.to_string()).collect());
        assert_eq!(to(&[]), ("figures".into(), "figures/".into()));
        assert_eq!(to(&["images/"]), ("images/".into(), String::new()));
        assert_eq!(to(&["./plots/", "images/"]), ("./plots/".into(), String::new()));
        // Out of the document: the picture could not be written there. No `/` at its end: graphicx would
        // look for `imagesa.png`.
        assert_eq!(to(&["../shared/"]), ("figures".into(), "figures/".into()));
        assert_eq!(to(&["/home/a/pictures/"]), ("figures".into(), "figures/".into()));
        assert_eq!(to(&["images", "plots/"]), ("plots/".into(), String::new()));
        assert_eq!(to(&[""]), ("figures".into(), "figures/".into()));
    }

    #[test]
    fn a_pdf_over_the_limit_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("a.pdf");
        std::fs::write(&pdf, b"%PDF-1.4 twelve").unwrap();
        assert_eq!(pdf_bytes(&pdf, 15).unwrap().len(), 15);
        assert_eq!(pdf_bytes(&pdf, 14), Err(PictureFailure::TooLarge { bytes: 15 }));
    }

    #[test]
    fn a_name_comes_percent_encoded() {
        assert_eq!(
            percent_decoded("Foto%20a%C3%A7%C3%A3o.png").as_deref(),
            Some("Foto ação.png")
        );
        assert_eq!(percent_decoded("a%2").as_deref(), None);
        assert_eq!(percent_decoded("%FF").as_deref(), None);
    }

    #[test]
    fn a_failure_is_said_by_its_kind() {
        let json = serde_json::to_string(&PictureFailure::from(PictureError::Kind {
            extension: "heic".into(),
        }))
        .unwrap();
        assert_eq!(json, r#"{"kind":"kind","extension":"heic"}"#);
        let json = serde_json::to_string(&PictureFailure::TooLarge { bytes: 3 }).unwrap();
        assert_eq!(json, r#"{"kind":"tooLarge","bytes":3}"#);
    }

    #[test]
    fn a_placed_picture_is_written_in_camel_case() {
        let json = serde_json::to_string(&PlacedPicture {
            written: "figures/a.png".into(),
            converted: true,
            copied: true,
        })
        .unwrap();
        assert_eq!(
            json,
            r#"{"written":"figures/a.png","converted":true,"copied":true}"#
        );
    }
}
