//! The Abstract-Tex application crate: wires the Rust core to the Tauri window.
//!
//! Module map (each module's own doc comment says what it owns and must never do):
//! - [`project`]  — a folder on disk: file tree, root `.tex` detection, `abstract-tex.toml`.
//! - [`compile`]  — the orchestrator: one build in flight, cancel-and-restart, events.
//! - [`fragile_command`] — finds the `\protect` fix `texlog` cannot, by reading the source line.
//! - [`latexdiff`] — change review between two commits: the diff lane and its folder.
//! - [`lsp`]      — the TexLab session: one per open project, its events forwarded to the window.
//! - [`watcher`]  — filesystem events, with our own writes filtered out.
//! - [`git`]      — which repository the open project is in, for the Source Control view.
//! - [`github`]   — the GitHub sign-in session: the waiting, and the events it reports through.
//! - [`opening`]  — which opening is the current one, and whether it was stopped.
//! - [`synctex`]  — cursor-to-PDF and PDF-to-cursor lookups over `abstract-tex-synctex`.
//! - [`document_settings`] — what the document's settings say, for the toolbar.
//! - [`figures`] — pictures coming into the document: chosen, pasted or dropped (S19.2).
//! - [`bibliography`] — the `.bib` index: files, entries, citations, rebuilt from disk on change.
//! - [`preferences`] — what the person chose for the app on this computer.
//! - [`recents`]  — the documents used last, in the app's own config folder.
//! - [`start`]    — the start screen's commands.
//! - [`commands`] — the `#[tauri::command]` functions the frontend calls. Thin by design.
//!
//! State that lives for the whole app is in [`AppState`], handed to Tauri with `.manage()` and
//! borrowed by commands as `State<'_, AppState>`.

pub mod assistant;
pub mod assistant_explain;
pub mod assistant_review;
pub mod bibliography;
pub mod commands;
pub mod comments;
pub mod compile;
pub mod consent;
pub mod crash;
pub mod document_settings;
pub mod figures;
pub mod finished_pdf;
pub mod first_paint;
pub mod fragile_command;
pub mod git;
pub mod github;
pub mod latexdiff;
pub mod lfs;
pub mod lsp;
pub mod opening;
pub mod paste;
pub mod pictures;
pub mod preferences;
pub mod project;
pub mod recents;
pub mod references_file;
pub mod snapshots;
pub mod start;
pub mod synctex;
pub mod templates;
pub mod watcher;
pub mod word_count;

use std::sync::{Arc, Mutex};

use abstract_tex_engine::tectonic::Tectonic;
use abstract_tex_engine::Engine;
use tauri::Manager;
use tracing_subscriber::EnvFilter;

use crate::compile::Orchestrator;
use crate::finished_pdf::FinishedPdf;
use crate::github::GitHubSession;
use crate::latexdiff::DiffLane;
use crate::lsp::LspSession;
use crate::opening::Openings;
use crate::project::Project;
use crate::watcher::{ProjectWatcher, WrittenHashes};

/// Everything shared between commands.
///
/// `Mutex` and not `RwLock` because contention is nil: a command runs, takes the lock for
/// microseconds, releases it. Simpler is better here. `std::sync::Mutex` rather than tokio's
/// because we never hold it across an `.await`.
pub struct AppState {
    /// The open project, if any. `None` until the user opens a folder.
    pub project: Mutex<Option<Project>>,
    /// Which opening is being read, so that it can be stopped (S17.2).
    pub openings: Openings,
    /// Runs builds. Constructed once with whatever engine was found at startup.
    pub orchestrator: Orchestrator,
    /// The last good PDF, and saving it (S17.7).
    pub finished_pdf: FinishedPdf,
    /// Runs change-review builds (S11.4c), beside the live ones and never in their way.
    pub diff_lane: DiffLane,
    /// Keeps the watcher alive; dropping it stops watching.
    pub watcher: Mutex<Option<ProjectWatcher>>,
    /// Content hashes of files *we* wrote, so the watcher can tell our writes from external ones.
    pub written: WrittenHashes,
    /// The language server for the open project. Empty until the frontend asks for one: the
    /// editor must open and compile without TexLab (DESIGN.md §2, commitment 6).
    pub lsp: LspSession,
    /// The GitHub sign-in (S10.4b). Not per project: an account belongs to the person and the
    /// machine, and its token is in the keychain rather than in here. In an `Arc` so a command can
    /// hand a copy of the handle to a thread of its own (`github_sign_out`).
    pub github: Arc<GitHubSession>,
}

impl AppState {
    fn new() -> Self {
        // Find an engine now so the UI can say "Tectonic 0.17.0, bundled" before the first build.
        let engine: Option<Arc<dyn Engine>> = match Tectonic::locate() {
            Ok(tectonic) => Some(Arc::new(tectonic)),
            Err(error) => {
                tracing::warn!(%error, "no TeX engine found at startup");
                None
            }
        };
        Self {
            project: Mutex::new(None),
            openings: Openings::default(),
            orchestrator: Orchestrator::new(engine.clone()),
            finished_pdf: FinishedPdf::default(),
            diff_lane: DiffLane::new(engine),
            watcher: Mutex::new(None),
            written: WrittenHashes::default(),
            lsp: LspSession::default(),
            github: Arc::new(GitHubSession::default()),
        }
    }
}

/// Entry point called by `main.rs`.
pub fn run() {
    // `RUST_LOG=abstract_tex=debug pnpm tauri dev` turns on verbose output; default is info.
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,abstract_tex=debug")),
        )
        .init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // S10.4b: opening the person's browser at github.com/login/device.
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::new())
        // S9.8: consent lives in the app's own config folder, which only exists once the app
        // does — hence `setup`, not `AppState::new`. Never in a project (`consent.rs`).
        .setup(|app| {
            let config = app.path().app_config_dir()?;
            // S16.3: from here on, a panic leaves a local report (`crash.rs`); nothing is sent.
            crash::install(config.join("crash-reports"));
            app.manage(recents::RecentDocuments::at(config.join("recent-documents.toml")));
            let preferences = preferences::PreferencesFile::at(config.join("preferences.toml"));
            app.manage(preferences.clone());
            app.manage(start::PresenceChecks::default());
            app.manage(abstract_tex_import::SlowPlaces::default());
            let pictures = app.path().app_local_data_dir()?.join("recent-pictures");
            // The window shows them as images, which only come from folders that are allowed.
            app.asset_protocol_scope().allow_directory(&pictures, false)?;
            app.manage(pictures::Pictures::at(pictures));
            app.manage(consent::ShellEscapeConsent::at(config.join("shell-escape.toml")));
            // S12.1b: the assistant's settings are per machine, in the same folder and for the same
            // reason; its key goes to the OS keychain and nowhere else (`assistant.rs`).
            app.manage(assistant::AssistantSettings::at(config.join("assistant.json")));
            app.manage(assistant_review::AssistantReviews::default());
            app.manage(assistant::AssistantKeys(std::sync::Arc::new(
                abstract_tex_assistant::Keychain::for_this_app(),
            )));
            // Last, because its page may call any command at once.
            first_paint::open_window(app, &preferences)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::initial_project,
            commands::engine_info,
            commands::open_project,
            commands::stop_opening,
            commands::refresh_tree,
            commands::read_file,
            commands::write_file,
            commands::create_file,
            commands::set_root_file,
            commands::compile,
            commands::cancel_compile,
            commands::shell_escape_allowed,
            commands::allow_shell_escape,
            commands::disallow_shell_escape,
            commands::read_log,
            assistant::assistant_status,
            assistant::assistant_save_provider,
            assistant::assistant_clear_key,
            assistant::assistant_set_enabled,
            assistant::assistant_set_inspect_first,
            assistant::assistant_test,
            assistant_review::assistant_prepare,
            assistant_explain::assistant_prepare_explain,
            assistant_explain::assistant_send_explain,
            assistant_review::assistant_send,
            assistant_review::assistant_cancel_prepared,
            assistant_review::assistant_apply,
            assistant_review::assistant_discard,
            commands::cancel_comparison,
            commands::read_comparison_log,
            commands::diff_ops,
            commands::synctex_forward,
            commands::synctex_places,
            commands::synctex_inverse,
            commands::lsp_start,
            commands::lsp_request,
            commands::lsp_notify,
            commands::lsp_respond,
            document_settings::document_settings,
            document_settings::document_page,
            document_settings::page_plan,
            figures::place_picture_file,
            figures::place_picture_bytes,
            figures::place_clipboard_picture,
            figures::find_picture,
            figures::picture_thumbnail,
            figures::picture_pdf,
            commands::bibliography_index,
            commands::write_references_file,
            commands::references_style,
            commands::set_references_style,
            commands::bibliography_health,
            commands::document_word_count,
            commands::count_words,
            commands::identify_paste,
            commands::paste_cite,
            commands::add_reference_with_key,
            commands::detect_zotero,
            commands::list_zotero_libraries,
            commands::link_zotero_collection,
            commands::unlink_bib_file,
            commands::git_status,
            commands::git_stage,
            commands::git_unstage,
            commands::git_discard,
            commands::git_branch,
            commands::git_branches,
            commands::git_create_branch,
            commands::git_switch_branch,
            commands::git_create_tag,
            commands::git_log,
            commands::git_commit,
            commands::git_commit_file,
            commands::git_amend,
            commands::git_prose_summary,
            commands::git_initialise,
            commands::git_our_folder_is_ignored,
            commands::git_ignore_our_folder,
            commands::github_account,
            commands::github_sign_in,
            commands::github_cancel_sign_in,
            commands::github_sign_out,
            commands::github_create_repository,
            commands::github_list_repositories,
            commands::git_clone,
            commands::template_list,
            commands::template_create,
            start::recent_documents,
            start::save_page_picture,
            start::recent_is_here,
            start::recent_moved,
            start::forget_recent,
            start::clear_recents,
            finished_pdf::suggested_pdf_path,
            finished_pdf::save_pdf,
            finished_pdf::open_saved_pdf,
            finished_pdf::show_saved_pdf,
            start::inspect_choice,
            start::unpack_zip,
            start::apply_text_size,
            start::copy_stray,
            start::preferences,
            start::set_preferences,
            start::show_recent_in_folder,
            start::document_title,
            commands::git_diff_sides,
            commands::crash_pending,
            commands::crash_dismiss,
            commands::comments_list,
            commands::comment_add,
            commands::comments_sync,
            commands::comment_set_resolved,
            commands::snapshot_list,
            commands::snapshot_files,
            commands::snapshot_read,
            commands::snapshot_restore,
            commands::git_origin_url,
            commands::git_push,
            commands::git_sync,
            commands::git_large_files,
            commands::git_track_with_lfs,
            commands::compare_revisions,
            commands::save_comparison_pdf,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Abstract-Tex window")
        .run(|app, event| {
            // An ordinary exit: whatever panics this session reported were caught, so the next launch
            // must not call them a crash (`crash::set_aside_session_reports`). A real crash never
            // gets here, and its report is still offered.
            if let tauri::RunEvent::Exit = event {
                if let Ok(config) = app.path().app_config_dir() {
                    let _ = crash::set_aside_session_reports(
                        &config.join("crash-reports"),
                        crash::session_started_seconds(),
                    );
                }
            }
        });
}
