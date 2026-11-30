//! What the open document's settings say, for the toolbar (S18.6): the reading is
//! `abstract_tex_includes::settings`, and this is only the command. The Page window's reading (S18.17)
//! is `abstract_tex_includes::page`.

use abstract_tex_includes::{
    plan_page, read_page, read_settings, LineEdit, Page, PageChange, PageRefusal, Settings,
};
use serde::Serialize;
use tauri::State;

use crate::commands::{project_root, to_message, CommandResult};
use crate::AppState;

/// The settings as they are on disk, or `None` when the folder has no main file. On a thread of its own:
/// a disk that does not answer must not hold the window.
#[tauri::command]
pub async fn document_settings(state: State<'_, AppState>) -> CommandResult<Option<Settings>> {
    let Some((root_dir, root_file, _)) = project_root(&state)? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || Some(read_settings(&root_dir, &root_file)))
        .await
        .map_err(to_message)
}

/// What the whole document's page is, for the Page window (S18.17): read from the disk, which the window
/// has every tab saved to first. `None` when the folder has no main file.
#[tauri::command]
pub async fn document_page(state: State<'_, AppState>) -> CommandResult<Option<Page>> {
    let Some((root_dir, root_file, _)) = project_root(&state)? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let settings = read_settings(&root_dir, &root_file);
        Some(read_page(&root_dir, &settings))
    })
    .await
    .map_err(to_message)
}

/// What the Page window is to write, or why nothing (S18.18).
#[derive(Debug, Serialize)]
pub struct PagePlan {
    edits: Vec<LineEdit>,
    refused: Option<PageRefusal>,
}

/// The edits that make the page what was chosen, planned from the disk, which the window has every tab
/// saved to first, and tried on a copy. `None` when the folder has no main file.
#[tauri::command]
pub async fn page_plan(state: State<'_, AppState>, change: PageChange) -> CommandResult<Option<PagePlan>> {
    let Some((root_dir, root_file, _)) = project_root(&state)? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let settings = read_settings(&root_dir, &root_file);
        let page = read_page(&root_dir, &settings);
        Some(match plan_page(&root_dir, &settings, &page, &change) {
            Ok(edits) => PagePlan { edits, refused: None },
            Err(refusal) => PagePlan {
                edits: Vec::new(),
                refused: Some(refusal),
            },
        })
    })
    .await
    .map_err(to_message)
}
