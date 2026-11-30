//! Pictures that come into the open document (S19.2): chosen, pasted or dropped. Placing them is
//! `abstract_tex_import::picture`; these are only the commands. (`pictures.rs` is something else: the small
//! pictures of page one that Home shows, S17.15.)

use std::path::{Path, PathBuf};

use abstract_tex_import::picture::{place_picture, png_from_rgba, PictureError, Placed, Source};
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

/// The folder new pictures go in, and how their names are written: the first folder the document names
/// in `\graphicspath`, with names written bare, as graphicx then finds them; or else `figures/`.
fn destination(root_dir: &Path, root_file: &Path) -> (String, String) {
    let settings = abstract_tex_includes::read_settings(root_dir, root_file);
    match settings
        .graphics_paths
        .into_iter()
        .find(|folder| !folder.is_empty())
    {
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
