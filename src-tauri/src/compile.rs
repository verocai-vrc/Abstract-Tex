//! The compile orchestrator (DESIGN.md §3, §5.1).
//!
//! Owns exactly one rule: **one build in flight per project**. A new request cancels the running
//! build and starts over; nothing is ever queued. Typing bursts therefore produce one compile,
//! not forty, and the PDF on screen always corresponds to the latest text the author saved.
//!
//! Since S9.9 a build of a chapter also runs a one-chapter *draft* beside it (DESIGN.md §5.1
//! rung 4, `abstract_tex_engine::draft`): same generation, same cancel, and a `Draft` event that
//! can only ever arrive before that generation's `Finished`, never after.
//!
//! This module reports through a callback, not through Tauri directly, so it can be tested with
//! a fake engine and a channel. The `commands` module supplies a callback that emits a window
//! event. It must never read the log beyond handing it to `texlog`, and never touch the editor.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use abstract_tex_engine::draft::{self, DraftJob};
use abstract_tex_engine::latexmk::{EngineChoice, Latexmk};
use abstract_tex_engine::tectonic::Tectonic;
use abstract_tex_engine::{first_build_needs_the_internet, BuildJob, Engine, EngineError};
use serde::Serialize;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tracing::{debug, info};

/// What the frontend hears about a build. `generation` increases with every request so the
/// frontend can ignore anything older than the last one it asked for.
///
/// `#[serde(tag = "status")]` serialises as `{"status": "started", ...}`: one JSON shape the
/// TypeScript side can switch on.
// `rename_all` on the enum renames the *variant tags* (`Finished` -> `finished`), not the
// fields inside each variant: without `rename_all_fields`, `pdf_path` serialised as
// `pdf_path` while `src/lib/ipc.ts` declared `pdfPath`. TypeScript read `undefined`, the
// frontend never set `app.pdfUrl`, and the PDF pane stayed blank on a perfectly good build
// — silently, because nothing had failed. Both attributes are needed.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CompileEvent {
    Started {
        generation: u64,
        root_file: String,
    },
    /// One line of engine stderr, as it arrives (DESIGN.md §6: a cold package fetch is stated
    /// plainly, never a silent hang). There can be many of these between `Started` and
    /// `Finished`; the frontend keeps only the latest.
    Progress {
        generation: u64,
        message: String,
    },
    Finished {
        generation: u64,
        success: bool,
        /// Absolute path to the PDF, if one exists. The frontend converts it to an asset URL.
        pdf_path: Option<String>,
        log_path: Option<String>,
        /// One entry per problem, already explained in sentences by `texlog`'s rule catalog
        /// (S2.6). Errors and warnings both; the frontend tells them apart by `severity`.
        /// Carries a line but not yet a file — the paren-stack resolver is S5.2 — so the
        /// frontend attributes every one to the root file until then.
        diagnostics: Vec<texlog::Diagnostic>,
        duration_ms: u64,
        /// Engine stderr, for the "raw output" view that is one click away.
        stderr: String,
    },
    /// A one-chapter draft of this generation's document is ready (S9.9): a stand-in to show
    /// until `Finished` replaces it. Only ever sent before this generation's `Finished` or
    /// `Failed`, and only for a draft that succeeded — a failed draft says nothing, because the
    /// full build's diagnostics are the only ones the author should see.
    Draft {
        generation: u64,
        /// The chapter it typeset, as its `\include` wrote it (`chapters/03-method`).
        chapter: String,
        /// Absolute path to the draft's PDF, under `.abstract-tex/draft/`.
        pdf_path: String,
        duration_ms: u64,
    },
    /// The build could not run at all: no engine, or it failed to spawn, or had nothing to run with.
    Failed {
        generation: u64,
        message: String,
        /// What the window has words of its own for. `None`: `message` is all there is to say.
        reason: Option<FailedReason>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FailedReason {
    /// The parts of LaTeX have not been fetched yet, and there is no internet (S17.14).
    NeedsInternetOnce,
}

/// For whoever has no words for [`FailedReason::NeedsInternetOnce`].
const NEEDS_INTERNET_ONCE: &str =
    "The first PDF needs the internet, once, to fetch the parts of LaTeX it uses. It cannot be reached now.";

/// Shared between the orchestrator and the tasks it spawns.
///
/// `Arc` ("atomically reference counted") lets several owners share one value; the last one
/// dropped frees it. We need it because each spawned build task must outlive the `&self` borrow
/// of the command that started it.
struct Inner {
    /// Behind a `Mutex` since S9.4: opening a project chooses its engine, so the one set at
    /// startup can be replaced. A running build keeps the `Arc` it cloned and finishes on the
    /// engine it started with.
    engine: Mutex<Option<Arc<dyn Engine>>>,
    /// The token for the build currently running, tagged with its generation.
    in_flight: Mutex<Option<(u64, CancellationToken)>>,
    /// Monotonic counter. `AtomicU64` gives us increment-and-read without a lock.
    generation: AtomicU64,
    /// The task running the last request's build and its draft. Each request's task waits for
    /// the one before it (S9.9): cancelling only *asks* a build to stop, and a draft still
    /// writing into `.abstract-tex/draft/` while the next request's `draft::prepare` clears it
    /// would mix two drafts in one folder. The wait is short — a superseded build was cancelled
    /// first, and a cancelled engine is one `kill` away from gone.
    last_task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

/// The engine a project's `engine` setting asks for (S9.4), and a sentence when it cannot have
/// it. Falls back to the bundled Tectonic rather than to no engine: a project that asked for
/// `pdflatex` on a machine without TeX Live should still build, and say why it built
/// differently. `None` only when Tectonic itself is missing too.
pub fn engine_for(setting: Option<&str>) -> (Option<Arc<dyn Engine>>, Option<String>) {
    let tectonic = || {
        Tectonic::locate()
            .ok()
            .map(|engine| Arc::new(engine) as Arc<dyn Engine>)
    };
    match EngineChoice::parse(setting) {
        Ok(EngineChoice::Tectonic) => (tectonic(), None),
        Ok(EngineChoice::System(program)) => match Latexmk::locate(program) {
            Ok(engine) => (Some(Arc::new(engine)), None),
            Err(_) => (
                tectonic(),
                Some(format!(
                    "This document asks for {}, but no latexmk with {} was found on this machine; \
                     building with the bundled Tectonic instead.",
                    program.binary_name(),
                    program.binary_name()
                )),
            ),
        },
        Err(sentence) => (
            tectonic(),
            Some(format!("{sentence} Building with the bundled Tectonic.")),
        ),
    }
}

pub struct Orchestrator {
    inner: Arc<Inner>,
}

impl Orchestrator {
    pub fn new(engine: Option<Arc<dyn Engine>>) -> Self {
        Self {
            inner: Arc::new(Inner {
                engine: Mutex::new(engine),
                in_flight: Mutex::new(None),
                generation: AtomicU64::new(0),
                last_task: Mutex::new(None),
            }),
        }
    }

    pub fn engine(&self) -> Option<Arc<dyn Engine>> {
        self.inner.engine.lock().unwrap().clone()
    }

    /// Replace the engine for every build from now on (S9.4: a project's `engine` setting).
    pub fn set_engine(&self, engine: Option<Arc<dyn Engine>>) {
        *self.inner.engine.lock().unwrap() = engine;
    }

    /// Start a build, cancelling whichever one was running. Returns the new generation number.
    /// With `draft`, also typeset that one chapter beside it, if the engine and the last full
    /// build allow (`draft::prepare` decides; most of the time they do not, and nothing is said).
    ///
    /// `on_event` is called from a background task, so it must be `Send + Sync + 'static`:
    /// safe to hand to another thread and not borrowing anything short-lived.
    pub fn request<F>(&self, job: BuildJob, draft: Option<DraftJob>, on_event: F) -> u64
    where
        F: Fn(CompileEvent) + Send + Sync + 'static,
    {
        let generation = self.inner.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let token = CancellationToken::new();

        // Swap our token in and cancel whatever was there. The lock is held for nanoseconds.
        if let Some((old_generation, old_token)) = self
            .inner
            .in_flight
            .lock()
            .unwrap()
            .replace((generation, token.clone()))
        {
            debug!(
                old_generation,
                new_generation = generation,
                "cancelling superseded build"
            );
            old_token.cancel();
        }

        let Some(engine) = self.engine() else {
            on_event(CompileEvent::Failed {
                generation,
                message: "No TeX engine is available. The bundled Tectonic binary was not found.".to_string(),
                reason: None,
            });
            return generation;
        };

        // The engine writes its outputs into this folder, and a link standing at its name sends them
        // (and `main.pdf`, `.aux`, `.log`... over any files of those names) to another folder. A
        // cloned repository can carry one, and a `sync` can bring one, so this is asked on every
        // request and not only when the project opens (R8.10). `symlink_metadata` looks at the name
        // itself; a folder that does not exist yet is not a link and is made by the engine.
        if std::fs::symlink_metadata(&job.out_dir).is_ok_and(|found| found.file_type().is_symlink()) {
            on_event(CompileEvent::Failed {
                generation,
                message: format!(
                    "{} is a link, and Abstract-Tex keeps the build files there. Remove the link (or rename it) and press Update PDF.",
                    job.out_dir.display()
                ),
                reason: None,
            });
            return generation;
        }

        on_event(CompileEvent::Started {
            generation,
            root_file: job.root_file.to_string_lossy().replace('\\', "/"),
        });

        // `on_event` is called from two places now: this task, when the build finishes, and
        // the forwarder task below, for every progress line. `Arc` lets both hold a copy
        // without either owning it outright.
        let on_event = Arc::new(on_event);

        // Progress lines arrive on a channel rather than through `on_event` directly, because
        // the engine only knows how to send lines — it must never know it is even talking to
        // Tauri (abstract-tex-engine's module doc). This task's only job is to relay each one as a
        // `CompileEvent::Progress` until the sender side (in the build task below) is dropped.
        let (progress_tx, mut progress_rx) = mpsc::unbounded_channel::<String>();
        let progress_on_event = Arc::clone(&on_event);
        // `tauri::async_runtime::spawn`, not `tokio::spawn`: `request` is called from the
        // synchronous `compile` command, where there is no Tokio context to pick up, and bare
        // `tokio::spawn` panics with "there is no reactor running" the moment a build starts.
        // Tauri's own handle always has a runtime behind it. (Found by running the app: the
        // copy-into-a-throwaway-crate check that S2.2 and S2.7 relied on swaps exactly this
        // call, so it is the one line that verification could not see.)
        let progress_task = tauri::async_runtime::spawn(async move {
            while let Some(message) = progress_rx.recv().await {
                progress_on_event(CompileEvent::Progress { generation, message });
            }
        });

        // Set once this generation has said `Finished` or `Failed`, and read by the draft before
        // it says `Draft`. Both emits happen *while holding this lock*, so they cannot interleave:
        // either the draft got in first, or it sees the flag and stays quiet. A draft arriving
        // after the full PDF would replace a finished build with a partial one.
        let full_reported = Arc::new(Mutex::new(false));

        let inner = Arc::clone(&self.inner);
        let mut last_task = self.inner.last_task.lock().unwrap();
        let previous_task = last_task.take();
        // Tauri's runtime is Tokio; this works in tests too, where Tauri lazily creates one.
        *last_task = Some(tauri::async_runtime::spawn(async move {
            if let Some(previous_task) = previous_task {
                let _ = previous_task.await;
            }
            // Superseded while waiting: a newer request already said `Started`, so say nothing,
            // lay nothing out and spawn nothing. Returning drops `progress_tx`, which ends the
            // forwarder task too.
            if token.is_cancelled() {
                return;
            }

            // The draft is laid out before the full build starts, never beside it: the full build
            // rewrites the `.aux` files `prepare` copies (the `draft` module doc says why).
            let draft_run =
                draft
                    .and_then(|draft_job| lay_out_draft(&job, draft_job))
                    .map(|(chapter, layout)| {
                        // A child token is cancelled with its parent (a newer request), and can also be
                        // cancelled alone — below, once the full build has made the draft pointless.
                        let draft_token = token.child_token();
                        let engine = Arc::clone(&engine);
                        let job = job.clone();
                        let on_event = Arc::clone(&on_event);
                        let full_reported = Arc::clone(&full_reported);
                        let cancel = draft_token.clone();
                        let handle = tauri::async_runtime::spawn(async move {
                            let Ok(Some(outcome)) = engine.build_draft(&job, &layout, cancel).await else {
                                return; // no draft mode, cancelled, or could not run: silent, all three
                            };
                            // A failed draft is silent: the full build's diagnostics are the ones to show.
                            if !outcome.success {
                                return;
                            }
                            let Some(pdf) = outcome.pdf else { return };
                            let full_reported = full_reported.lock().unwrap();
                            if !*full_reported {
                                on_event(CompileEvent::Draft {
                                    generation,
                                    chapter,
                                    pdf_path: pdf.to_string_lossy().into_owned(),
                                    duration_ms: outcome.duration.as_millis() as u64,
                                });
                            }
                        });
                        (draft_token, handle)
                    });

            // Before the build, not after: `main.blg` is only read when this build wrote it.
            let build_started = SystemTime::now();
            let result = engine.build(&job, token, Some(progress_tx)).await;

            // `build` dropped its end of the progress channel on the way out (whether it
            // returned `Ok` or `Err`), so the forwarder task above is guaranteed to run to
            // completion once it is polled. Waiting for it here means every `Progress` event
            // a build sent is relayed to the frontend before `Finished`/`Failed` is — without
            // this, the two run on independent tasks with no ordering between them.
            let _ = progress_task.await;

            // Only the build that is still current gets to clear the slot; a superseded build
            // finishing late must not clobber the newer token.
            {
                let mut slot = inner.in_flight.lock().unwrap();
                if slot.as_ref().is_some_and(|(g, _)| *g == generation) {
                    *slot = None;
                }
            }

            {
                let mut full_reported = full_reported.lock().unwrap();
                *full_reported = true;
                match result {
                    Ok(outcome) => {
                        let diagnostics: Vec<texlog::Diagnostic> = outcome
                            .log
                            .as_deref()
                            .map(|log| {
                                let mut diagnostics = read_diagnostics(log, &job.project_dir, &job.root_file);
                                diagnostics.extend(read_bibtex_diagnostics(
                                    log,
                                    &job.project_dir,
                                    &job.root_file,
                                    build_started,
                                ));
                                diagnostics
                            })
                            .unwrap_or_default();
                        info!(
                            generation,
                            success = outcome.success,
                            diagnostics = diagnostics.len(),
                            "build finished"
                        );
                        // Only of a build that says nothing else: a log with a problem in it is of
                        // an engine that ran, and explains itself. Unless the log is an older build's:
                        // an engine with no internet stops before it writes one.
                        let log_is_older = outcome
                            .log
                            .as_deref()
                            .is_some_and(|log| !was_written_since(log, build_started));
                        if !outcome.success
                            && (diagnostics.is_empty() || log_is_older)
                            && first_build_needs_the_internet(&outcome.stderr)
                        {
                            on_event(CompileEvent::Failed {
                                generation,
                                message: NEEDS_INTERNET_ONCE.to_string(),
                                reason: Some(FailedReason::NeedsInternetOnce),
                            });
                        } else {
                            on_event(CompileEvent::Finished {
                                generation,
                                success: outcome.success,
                                pdf_path: outcome.pdf.map(|p| p.to_string_lossy().into_owned()),
                                log_path: outcome.log.map(|p| p.to_string_lossy().into_owned()),
                                diagnostics,
                                duration_ms: outcome.duration.as_millis() as u64,
                                stderr: outcome.stderr,
                            });
                        }
                    }
                    Err(EngineError::Cancelled) => {
                        // Silence is correct: the frontend already received `Started` for the
                        // build that replaced this one.
                        debug!(generation, "build cancelled");
                    }
                    Err(error) => {
                        on_event(CompileEvent::Failed {
                            generation,
                            message: error.to_string(),
                            reason: None,
                        });
                    }
                }
            }

            // A draft still running once the full PDF exists has nothing left to show. Stop it,
            // and wait, so this task ending means its draft has ended too (`Inner::last_task`).
            if let Some((draft_token, draft_handle)) = draft_run {
                draft_token.cancel();
                let _ = draft_handle.await;
            }
        }));

        generation
    }

    /// Cancel the running build, if any. Idempotent.
    pub fn cancel(&self) {
        if let Some((generation, token)) = self.inner.in_flight.lock().unwrap().take() {
            debug!(generation, "cancel requested");
            token.cancel();
        }
    }

    /// Cancel the running build and wait until it has actually stopped (S11.4c). `cancel` only
    /// *asks*; a comparison about to delete the folder the previous one is still building from
    /// needs the engine gone first — on Windows, a file another process has open cannot be
    /// deleted at all. Taking the task out of `last_task` is safe: once it has been awaited here,
    /// the next `request` has nothing left to wait for.
    pub async fn cancel_and_wait(&self) {
        self.cancel();
        // The guard is a temporary of this one statement, so it is dropped before the `.await`
        // below: a `std::sync::Mutex` must never be held across one.
        let previous_task = self.inner.last_task.lock().unwrap().take();
        if let Some(previous_task) = previous_task {
            let _ = previous_task.await;
        }
    }
}

/// Write the draft's wrapper and seed its folder, or say why not in the debug log. `None` is the
/// common case — no full build to borrow numbering from yet, an engine with no draft mode — and
/// never an error the author hears about: the full build runs either way.
fn lay_out_draft(job: &BuildJob, draft_job: DraftJob) -> Option<(String, draft::DraftLayout)> {
    match draft::prepare(job, &draft_job) {
        Ok(Some(layout)) => Some((draft_job.chapter, layout)),
        Ok(None) => None,
        Err(error) => {
            debug!(%error, "no draft: its folder could not be laid out");
            None
        }
    }
}

fn read_diagnostics(log_path: &Path, project_dir: &Path, root_file: &Path) -> Vec<texlog::Diagnostic> {
    match std::fs::read(log_path) {
        // TeX logs are not reliably UTF-8; lossy conversion keeps the parser simple.
        Ok(bytes) => {
            let mut diagnostics = texlog::diagnostics(&String::from_utf8_lossy(&bytes));
            respell_files(&mut diagnostics, project_dir);
            place_unlocated_errors(&mut diagnostics, root_file, project_dir);
            // After the respelling above: it reads `file` from `project_dir`, so the name must be
            // the project's own.
            crate::fragile_command::offer_missing_fixes(&mut diagnostics, project_dir);
            diagnostics
        }
        Err(_) => Vec::new(),
    }
}

/// Spell every file a diagnostic names, and every file on its stack, the way the project does.
///
/// The whole stack, and not only `file`: the frontend matches every entry against the include
/// graph (E1), so a `./main.tex` or an absolute path anywhere in it would miss its tab.
fn respell_files(diagnostics: &mut [texlog::Diagnostic], project_dir: &Path) {
    for diagnostic in diagnostics.iter_mut() {
        if let Some(file) = diagnostic.file.as_mut() {
            *file = as_the_project_spells_it(file, project_dir);
        }
        for file in diagnostic.open_files.iter_mut() {
            *file = as_the_project_spells_it(file, project_dir);
        }
    }
}

/// E3: what BibTeX said about this build, from the root document's own `.blg`.
///
/// BibTeX writes its errors to `main.blg`, beside the engine's `main.log`, and `texlog::diagnostics`
/// is never given it. Only the **root's** `.blg` is read, which is the one named like the log: with
/// `\include`, every chapter's `.aux` is also run through BibTeX and each of those logs carries
/// three errors that are not the author's (`texlog/src/blg.rs` says which).
///
/// It is read when this build wrote it (a second of slack, because some filesystems keep
/// timestamps to a coarse resolution). A build that does not run BibTeX leaves the previous `.blg`
/// where it was, and there are two reasons for that, which look the same from the file:
///
/// - The author deleted `\bibliography`. The old file describes something no longer true, and
///   reading it would show a card nothing would ever clear.
/// - `latexmk` found the `.aux` and the `.bib` unchanged (a text-only edit) and did not need to run
///   BibTeX. The old answer is still true, and dropping it made a repeated-entry warning vanish
///   after the next keystroke (review finding R1.2).
///
/// They are told apart by asking whether the root file still names a bibliography; if it does, and
/// this very file was read before, the answer then given is given again. A file never read in this
/// session is not trusted (nothing to repeat).
fn read_bibtex_diagnostics(
    log_path: &Path,
    project_dir: &Path,
    root_file: &Path,
    build_started: SystemTime,
) -> Vec<texlog::Diagnostic> {
    let blg_path = log_path.with_extension("blg");
    let Ok(modified) = std::fs::metadata(&blg_path).and_then(|metadata| metadata.modified()) else {
        return Vec::new();
    };
    if modified + Duration::from_secs(1) < build_started {
        // Not rewritten by this build. Repeat the answer from when it was, if it still applies.
        let still_wants_a_bibliography = std::fs::read_to_string(project_dir.join(root_file))
            .map(|text| !crate::bibliography::scan_bib_resources(&text).is_empty())
            .unwrap_or(false);
        let remembered = last_blg_answers()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        return match remembered.get(&blg_path) {
            Some((read_at, diagnostics)) if *read_at == modified && still_wants_a_bibliography => {
                diagnostics.clone()
            }
            _ => Vec::new(),
        };
    }
    let Ok(bytes) = std::fs::read(&blg_path) else {
        return Vec::new();
    };
    let mut diagnostics = texlog::bibtex_diagnostics(&String::from_utf8_lossy(&bytes));
    respell_files(&mut diagnostics, project_dir);
    place_bibliography_style(&mut diagnostics, root_file, project_dir);
    // Whatever is still without a place goes where every other placeless error goes.
    place_unlocated_errors(&mut diagnostics, root_file, project_dir);
    last_blg_answers()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(blg_path, (modified, diagnostics.clone()));
    diagnostics
}

/// Whether a file was written by a build that started at `build_started`, give or take the second to which
/// some disks keep the time.
fn was_written_since(file: &Path, build_started: SystemTime) -> bool {
    std::fs::metadata(file)
        .and_then(|metadata| metadata.modified())
        .is_ok_and(|modified| modified + Duration::from_secs(1) >= build_started)
}

/// What was last read from one `.blg`: when the file was written, and what it said.
type BlgAnswers = std::collections::HashMap<std::path::PathBuf, (SystemTime, Vec<texlog::Diagnostic>)>;

/// For each `.blg` read, when it was last written and what it said, so a build that leaves it alone
/// can say it again. Process-wide because the build task that reads it has no handle on the
/// orchestrator's state; a stale entry is harmless (it is only used when the file's time still
/// matches). `OnceLock` builds the map on first use, since `HashMap::new` is not `const`.
fn last_blg_answers() -> &'static Mutex<BlgAnswers> {
    static ANSWERS: std::sync::OnceLock<Mutex<BlgAnswers>> = std::sync::OnceLock::new();
    ANSWERS.get_or_init(|| Mutex::new(BlgAnswers::new()))
}

/// BibTeX reports a missing style against a line of the `.aux`, which the author never opens. The
/// line they can act on is `\bibliographystyle{name}`, and when it is in the root file it is found
/// by reading for it. When it is not (an included file, a macro), the diagnostic is left unplaced
/// and `place_unlocated_errors` files it at the end of the root, which is honest if unhelpful.
fn place_bibliography_style(diagnostics: &mut [texlog::Diagnostic], root_file: &Path, project_dir: &Path) {
    let Ok(root_text) = std::fs::read_to_string(project_dir.join(root_file)) else {
        return;
    };
    for diagnostic in diagnostics.iter_mut() {
        if diagnostic.rule != Some("bibtex-style-not-found") || diagnostic.file.is_some() {
            continue;
        }
        let Some(style) = diagnostic
            .raw_message
            .strip_prefix("I couldn't open style file ")
            .map(|name| name.trim().trim_end_matches(".bst"))
        else {
            continue;
        };
        let command = format!("\\bibliographystyle{{{style}}}");
        // A commented-out copy must not win: everything from a `%` on is not the document.
        let found = root_text
            .lines()
            .position(|line| line.split('%').next().unwrap_or("").contains(&command));
        if let Some(index) = found {
            diagnostic.file = Some(root_file.to_string_lossy().replace('\\', "/"));
            diagnostic.line = Some(index as u32 + 1);
        }
    }
}

/// Give an error that TeX reported with no file and no line somewhere to go: the root file, at
/// its last line.
///
/// Some mistakes are only noticed when TeX runs out of input (`File ended while scanning use of
/// \emph`): the log's file trail is already closed and there is no `l.NN` marker, so `texlog`
/// honestly reports neither. A card with nowhere to go is worse than a card that goes somewhere
/// close, and the end of the root file is where TeX stopped reading. Its explanation already says
/// the real culprit is earlier in the file.
///
/// Only errors are moved. A warning with no place stays unplaced, and so does anything that
/// already names a file or a line.
///
/// `&mut [T]` (a mutable slice) rather than `&mut Vec<T>`: this edits elements in place and never
/// adds or removes one, so it does not need to promise more than that.
fn place_unlocated_errors(diagnostics: &mut [texlog::Diagnostic], root_file: &Path, project_dir: &Path) {
    // Read lazily and at most once: most builds have no such error and never touch the disk here.
    let mut last_line_of_root: Option<Option<u32>> = None;
    for diagnostic in diagnostics.iter_mut() {
        let is_unplaced_error = diagnostic.severity == texlog::Severity::Error
            && diagnostic.file.is_none()
            && diagnostic.line.is_none();
        if !is_unplaced_error {
            continue;
        }
        let last_line = *last_line_of_root.get_or_insert_with(|| {
            let text = std::fs::read_to_string(project_dir.join(root_file)).ok()?;
            Some(text.lines().count().max(1) as u32)
        });
        // Only when the root file could be read: a file name with no line would still mislead.
        if last_line.is_some() {
            diagnostic.file = Some(root_file.to_string_lossy().replace('\\', "/"));
            diagnostic.line = last_line;
        }
    }
}

/// One file name from a log, spelled the way the project spells it: relative to the project
/// folder, with no leading `./`.
///
/// `texlog` hands names on exactly as TeX printed them, and is chartered never to change that —
/// it never reads a file and has no idea where the project is (`resolver.rs`). This is the first
/// place that does know, and the drawer downstream needs it: `diagnosticTarget` in `drawer.ts`
/// matches `Diagnostic.file` against the include graph's paths, which are project-relative, so a
/// name spelled any other way silently matches no tab and the diagnostic loses its file.
///
/// Two spellings arrive that way, both from a system `latexmk` (S9.12), neither from the bundled
/// Tectonic, which is why this is only being written now:
///
/// - **An absolute path**, from a build with shell escape on. That build runs in the build folder
///   rather than the project (`latexmk.rs` says why), so kpathsea finds `sections/intro.tex`
///   through `TEXINPUTS` and writes down where it found it.
/// - **A `./` prefix**, from every `pdflatex` build. Tectonic writes `main.tex`; `pdflatex`
///   writes `./main.tex`. Found while doing the above; logged separately, since it made every
///   diagnostic from a system engine miss its tab, shell escape or not.
///
/// A name that is not inside the project is left exactly as it is — a package's own file under
/// `/usr/share/texlive` stays absolute, which is what `drawer.ts` already expects of a name that
/// is not one of the author's tabs.
fn as_the_project_spells_it(file: &str, project_dir: &Path) -> String {
    let path = Path::new(file);
    let inside_project = path.strip_prefix(project_dir).ok();
    let trimmed = inside_project.unwrap_or_else(|| path.strip_prefix(".").unwrap_or(path));
    // `to_string_lossy` and not `display()`: the result is compared against paths the frontend
    // sent us, and those went through the same conversion.
    trimmed.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn error_with_no_place() -> texlog::Diagnostic {
        texlog::diagnostics("! File ended while scanning use of \\emph.\n")
            .into_iter()
            .next()
            .expect("the rule catalog explains this error")
    }

    /// A runaway argument is only noticed when TeX runs out of file, and the log then names no file
    /// and no line (`bugs-issues-fixes.md`, 9 Nov 2026). The card used to sit under "Not inside any
    /// file" and go nowhere; it is now filed under the root file, at its last line.
    #[test]
    fn an_error_with_no_place_is_filed_under_the_root_file_at_its_last_line() {
        let project = tempfile::tempdir().unwrap();
        std::fs::write(project.path().join("main.tex"), "one\ntwo\nthree\n").unwrap();
        let mut found = vec![error_with_no_place()];
        assert_eq!(
            (found[0].file.clone(), found[0].line),
            (None, None),
            "the premise of this test"
        );

        place_unlocated_errors(&mut found, Path::new("main.tex"), project.path());

        assert_eq!(found[0].file.as_deref(), Some("main.tex"));
        assert_eq!(found[0].line, Some(3));
    }

    #[test]
    fn an_error_that_already_has_a_place_is_left_alone() {
        let project = tempfile::tempdir().unwrap();
        std::fs::write(project.path().join("main.tex"), "one\ntwo\n").unwrap();
        let mut found = vec![error_with_no_place()];
        found[0].file = Some("sections/a.tex".to_string());
        found[0].line = Some(7);

        place_unlocated_errors(&mut found, Path::new("main.tex"), project.path());

        assert_eq!(found[0].file.as_deref(), Some("sections/a.tex"));
        assert_eq!(found[0].line, Some(7));
    }

    #[test]
    fn a_warning_with_no_place_is_not_moved() {
        let project = tempfile::tempdir().unwrap();
        std::fs::write(project.path().join("main.tex"), "one\n").unwrap();
        let mut found = vec![error_with_no_place()];
        found[0].severity = texlog::Severity::Warning;

        place_unlocated_errors(&mut found, Path::new("main.tex"), project.path());

        assert_eq!(found[0].file, None);
    }

    /// S9.12. Whatever the engine called a file, the drawer is handed the project's own spelling,
    /// because that is the only spelling `drawer.ts` can match against a tab.
    #[test]
    fn a_diagnostics_file_is_spelled_the_way_the_project_spells_it() {
        let project = Path::new("/home/ada/thesis");

        // A shell-escape latexmk build runs in the build folder, so kpathsea writes down where it
        // found each file — in full.
        assert_eq!(
            as_the_project_spells_it("/home/ada/thesis/sections/intro.tex", project),
            "sections/intro.tex"
        );
        // Every pdflatex build, shell escape or not, prefixes the root file with `./`.
        assert_eq!(as_the_project_spells_it("./main.tex", project), "main.tex");
        // Tectonic's spelling is already the project's, and must survive untouched.
        assert_eq!(
            as_the_project_spells_it("sections/intro.tex", project),
            "sections/intro.tex"
        );
        // A file that is not the author's stays exactly as the log had it: `drawer.ts` expects a
        // name it cannot match to a tab, and says so rather than guessing.
        assert_eq!(
            as_the_project_spells_it("/usr/share/texlive/texmf-dist/tex/latex/base/report.cls", project),
            "/usr/share/texlive/texmf-dist/tex/latex/base/report.cls"
        );
        // Nor is a project whose name merely starts the same way the project itself.
        assert_eq!(
            as_the_project_spells_it("/home/ada/thesis-old/main.tex", project),
            "/home/ada/thesis-old/main.tex"
        );
    }

    /// E1. The whole stack of open files travels with each diagnostic so the frontend can pick the
    /// innermost one the project has — and it matches them against the include graph exactly as it
    /// matches `file`, so a `./main.tex` or an absolute path in the stack would miss its tab just
    /// as it did for `file` itself.
    #[test]
    fn every_file_in_a_diagnostics_stack_is_spelled_the_way_the_project_spells_it() {
        let project = tempfile::tempdir().unwrap();
        let log_path = project.path().join("main.log");
        let log = format!(
            "(./main.tex\n({}/sections/intro.tex\n(/usr/share/texlive/pkg.sty\n\
             ! Undefined control sequence.\nl.1 \\x\n",
            project.path().display()
        );
        std::fs::write(&log_path, log).unwrap();

        let found = read_diagnostics(&log_path, project.path(), Path::new("main.tex"));

        assert_eq!(
            found[0].open_files,
            vec!["main.tex", "sections/intro.tex", "/usr/share/texlive/pkg.sty"]
        );
        assert_eq!(
            found[0].file.as_deref(),
            Some("/usr/share/texlive/pkg.sty"),
            "`file` is still the innermost entry, spelled the same way"
        );
    }

    /// E7. TeX prints only the last 50 characters of the line it failed on, so for a realistic
    /// section title `\footnote` is cut off, `texlog` names no command, and no fix is offered.
    /// `read_diagnostics` is where the source is at hand to read it back off the line.
    #[test]
    fn a_fragile_command_cut_off_by_texs_context_is_still_offered_a_fix() {
        let project = tempfile::tempdir().unwrap();
        std::fs::write(
            project.path().join("main.tex"),
            "\\documentclass{article}\n\\begin{document}\n\
             \\section{A long title for a real thesis chapter\\footnote{a note}}\n",
        )
        .unwrap();
        let log_path = project.path().join("main.log");
        std::fs::write(
            &log_path,
            "(main.tex\n! Argument of \\@sect has an extra }.\n<inserted text> \n                \\par \n\
             l.3 ...a long title for a real thesis chapter{a note}}\n\nNo pages of output.\n",
        )
        .unwrap();

        let found = read_diagnostics(&log_path, project.path(), Path::new("main.tex"));

        assert_eq!(found.len(), 1, "{found:?}");
        let fix = found[0].fix.as_ref().expect("the source line names the command");
        assert_eq!(
            (fix.find.as_str(), fix.replace.as_str()),
            ("\\footnote", "\\protect\\footnote")
        );
    }

    // ---- E3: BibTeX's own log, the root's `main.blg` ----

    /// A project whose build log sits beside a `main.blg`, written at `blg_age` before now.
    fn project_with_blg(
        main_tex: &str,
        blg: &str,
        blg_age: std::time::Duration,
    ) -> (tempfile::TempDir, std::path::PathBuf) {
        let project = tempfile::tempdir().unwrap();
        std::fs::write(project.path().join("main.tex"), main_tex).unwrap();
        let log_path = project.path().join("main.log");
        std::fs::write(&log_path, "This is XeTeX\n").unwrap();
        let blg_file = std::fs::File::create(project.path().join("main.blg")).unwrap();
        std::io::Write::write_all(&mut &blg_file, blg.as_bytes()).unwrap();
        blg_file
            .set_modified(std::time::SystemTime::now() - blg_age)
            .unwrap();
        (project, log_path)
    }

    const STYLE_NOT_FOUND_BLG: &str = "This is BibTeX, Version 0.99d\n\
        The top-level auxiliary file: main.aux\n\
        I couldn't open style file nosuchstyle.bst\n\
        ---line 3 of file main.aux\n";

    #[test]
    fn a_missing_bibliography_style_is_placed_on_its_own_line_in_the_root_file() {
        let (project, log_path) = project_with_blg(
            "\\documentclass{article}\n\\begin{document}\n\\bibliographystyle{nosuchstyle}\n\\end{document}\n",
            STYLE_NOT_FOUND_BLG,
            std::time::Duration::ZERO,
        );
        let started = std::time::SystemTime::now() - std::time::Duration::from_secs(5);

        let found = read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), started);

        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].rule, Some("bibtex-style-not-found"));
        assert_eq!(found[0].file.as_deref(), Some("main.tex"));
        assert_eq!(found[0].line, Some(3));
    }

    #[test]
    fn a_commented_out_style_line_is_not_the_one_that_is_found() {
        let (project, log_path) = project_with_blg(
            "% \\bibliographystyle{nosuchstyle}\nbody\n\\bibliographystyle{nosuchstyle} % the real one\n",
            STYLE_NOT_FOUND_BLG,
            std::time::Duration::ZERO,
        );
        let started = std::time::SystemTime::now() - std::time::Duration::from_secs(5);

        let found = read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), started);

        assert_eq!(found[0].line, Some(3));
    }

    #[test]
    fn a_missing_style_named_in_no_root_file_line_falls_back_to_the_end_of_the_root() {
        // The `\bibliographystyle` line lives in an included file, which this does not search.
        let (project, log_path) = project_with_blg(
            "one\ntwo\nthree\n",
            STYLE_NOT_FOUND_BLG,
            std::time::Duration::ZERO,
        );
        let started = std::time::SystemTime::now() - std::time::Duration::from_secs(5);

        let found = read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), started);

        assert_eq!(
            (found[0].file.as_deref(), found[0].line),
            (Some("main.tex"), Some(3))
        );
    }

    #[test]
    fn a_repeated_entry_keeps_its_bib_file_spelled_the_projects_way() {
        let blg = "Repeated entry---line 2 of file ./refs.bib\n : @article{a\n :           ,\n";
        let (project, log_path) = project_with_blg("x\n", blg, std::time::Duration::ZERO);
        let started = std::time::SystemTime::now() - std::time::Duration::from_secs(5);

        let found = read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), started);

        assert_eq!(found[0].file.as_deref(), Some("refs.bib"));
        assert_eq!(found[0].open_files, vec!["refs.bib".to_string()]);
        assert_eq!(found[0].line, Some(2));
    }

    /// A build that does not run BibTeX leaves the last build's `main.blg` where it was. Reading
    /// it would show a card for a problem the author has since fixed (or a `\bibliography` line
    /// they have since deleted), and nothing would ever clear it.
    #[test]
    fn a_blg_older_than_this_build_is_not_this_builds_and_is_ignored() {
        let (project, log_path) = project_with_blg(
            "\\bibliographystyle{nosuchstyle}\n",
            STYLE_NOT_FOUND_BLG,
            std::time::Duration::from_secs(60),
        );
        let started = std::time::SystemTime::now() - std::time::Duration::from_secs(5);

        assert!(
            read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), started).is_empty()
        );
    }

    // Review finding R1.2. `latexmk` runs BibTeX only when the `.aux` or a `.bib` changed, so after a
    // text-only edit `main.blg` is not rewritten, and a repeated-entry warning that is still true
    // vanished from the drawer. The last answer read from a given `.blg` is kept, and shown again
    // while the file is untouched and the document still asks for a bibliography.
    #[test]
    fn a_blg_that_this_build_did_not_rewrite_still_speaks_while_the_document_wants_a_bibliography() {
        let (project, log_path) = project_with_blg(
            "\\bibliography{refs}\n\\bibliographystyle{nosuchstyle}\n",
            STYLE_NOT_FOUND_BLG,
            std::time::Duration::from_secs(0),
        );
        let first_build = std::time::SystemTime::now() - std::time::Duration::from_secs(10);
        let first = read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), first_build);
        assert_eq!(first.len(), 1, "read when this build wrote it");

        // The next build is a text-only edit: BibTeX does not run, the .blg keeps its old time.
        let next_build = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        let again = read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), next_build);

        assert_eq!(again, first, "the same card is still there");
    }

    #[test]
    fn a_blg_nobody_has_read_is_not_trusted_and_neither_is_one_for_a_deleted_bibliography() {
        // Never read in this session: nothing to show.
        let (project, log_path) = project_with_blg(
            "\\bibliography{refs}\n",
            STYLE_NOT_FOUND_BLG,
            std::time::Duration::from_secs(60),
        );
        let later = std::time::SystemTime::now();
        assert!(read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), later).is_empty());

        // Read once, then the author deletes the \bibliography line: the card must go.
        let (project, log_path) = project_with_blg(
            "\\bibliography{refs}\n\\bibliographystyle{nosuchstyle}\n",
            STYLE_NOT_FOUND_BLG,
            std::time::Duration::from_secs(0),
        );
        let during = std::time::SystemTime::now() - std::time::Duration::from_secs(10);
        assert_eq!(
            read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), during).len(),
            1
        );
        std::fs::write(
            project.path().join("main.tex"),
            "\\bibliographystyle{nosuchstyle}\n",
        )
        .unwrap();
        let next = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        assert!(read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), next).is_empty());
    }

    #[test]
    fn no_blg_at_all_is_no_diagnostics() {
        let project = tempfile::tempdir().unwrap();
        let log_path = project.path().join("main.log");
        std::fs::write(&log_path, "x\n").unwrap();
        let started = std::time::SystemTime::now();

        assert!(
            read_bibtex_diagnostics(&log_path, project.path(), Path::new("main.tex"), started).is_empty()
        );
    }

    /// The frontend reads `event.pdfPath`; serde must spell it that way.
    ///
    /// This test exists because the app shipped with `rename_all = "camelCase"` alone, which
    /// renames variant *tags* and not the fields inside them. Every field of `Finished`
    /// reached TypeScript as snake_case, `event.pdfPath` was `undefined`, and the PDF pane
    /// stayed blank after a build that had succeeded — with no error anywhere, because
    /// nothing had failed. 94 Rust tests and 93 Vitest tests passed throughout: nothing
    /// asserted on the wire format, which is the one thing the two languages must agree on.
    #[test]
    fn finished_serialises_its_fields_in_camel_case() {
        let event = CompileEvent::Finished {
            generation: 1,
            success: true,
            pdf_path: Some("/tmp/main.pdf".to_string()),
            log_path: Some("/tmp/main.log".to_string()),
            diagnostics: Vec::new(),
            duration_ms: 1234,
            stderr: String::new(),
        };
        let json = serde_json::to_value(&event).expect("event serialises");

        // The names `src/lib/ipc.ts` declares, and the tag the frontend switches on.
        assert_eq!(json["status"], "finished");
        assert_eq!(json["pdfPath"], "/tmp/main.pdf");
        assert_eq!(json["logPath"], "/tmp/main.log");
        assert_eq!(json["durationMs"], 1234);

        // The snake_case spellings must not be there at all: a field present under both
        // names would let the frontend keep working while the contract silently rotted.
        assert!(json.get("pdf_path").is_none(), "pdf_path leaked: {json}");
        assert!(json.get("log_path").is_none(), "log_path leaked: {json}");
        assert!(json.get("duration_ms").is_none(), "duration_ms leaked: {json}");
    }

    /// `Started` carries the other two-word field the frontend reads.
    #[test]
    fn started_serialises_root_file_as_camel_case() {
        let event = CompileEvent::Started {
            generation: 7,
            root_file: "main.tex".to_string(),
        };
        let json = serde_json::to_value(&event).expect("event serialises");
        assert_eq!(json["status"], "started");
        assert_eq!(json["rootFile"], "main.tex");
        assert!(json.get("root_file").is_none(), "root_file leaked: {json}");
    }

    /// `Draft` carries two-word fields too; `src/lib/ipc.ts` reads them as `pdfPath`/`durationMs`.
    #[test]
    fn draft_serialises_its_fields_in_camel_case() {
        let event = CompileEvent::Draft {
            generation: 3,
            chapter: "chapters/one".into(),
            pdf_path: "/d/main.pdf".into(),
            duration_ms: 2060,
        };
        let json = serde_json::to_value(&event).expect("event serialises");
        assert_eq!(json["status"], "draft");
        assert_eq!(json["chapter"], "chapters/one");
        assert_eq!(json["pdfPath"], "/d/main.pdf");
        assert_eq!(json["durationMs"], 2060);
    }

    use abstract_tex_engine::{BuildOutcome, EngineInfo};
    use std::path::PathBuf;
    use std::time::Duration;
    use tokio::sync::mpsc;

    /// An engine that "builds" by sleeping. Lets the tests control timing precisely.
    struct SleepyEngine {
        delay: Duration,
    }

    #[async_trait::async_trait]
    impl Engine for SleepyEngine {
        async fn probe(&self) -> Result<EngineInfo, EngineError> {
            Ok(EngineInfo {
                name: "sleepy".into(),
                version: "0".into(),
                path: PathBuf::new(),
            })
        }

        async fn build(
            &self,
            _job: &BuildJob,
            cancel: CancellationToken,
            _progress: Option<abstract_tex_engine::ProgressSink>,
        ) -> Result<BuildOutcome, EngineError> {
            tokio::select! {
                _ = tokio::time::sleep(self.delay) => Ok(BuildOutcome {
                    success: true, pdf: None, log: None, synctex: None,
                    stderr: String::new(), exit_code: Some(0), duration: self.delay,
                    steps: Default::default(),
                }),
                _ = cancel.cancelled() => Err(EngineError::Cancelled),
            }
        }
    }

    /// An engine that reports two progress lines before finishing, so the forwarding path in
    /// `request()` — the whole point of this loop — has something to prove itself against.
    struct ChattyEngine;

    #[async_trait::async_trait]
    impl Engine for ChattyEngine {
        async fn probe(&self) -> Result<EngineInfo, EngineError> {
            Ok(EngineInfo {
                name: "chatty".into(),
                version: "0".into(),
                path: PathBuf::new(),
            })
        }

        async fn build(
            &self,
            _job: &BuildJob,
            _cancel: CancellationToken,
            progress: Option<abstract_tex_engine::ProgressSink>,
        ) -> Result<BuildOutcome, EngineError> {
            if let Some(sink) = &progress {
                let _ = sink.send("Downloading amsmath.sty".to_string());
                let _ = sink.send("Downloading hyperref.sty".to_string());
            }
            Ok(BuildOutcome {
                success: true,
                pdf: None,
                log: None,
                synctex: None,
                stderr: String::new(),
                exit_code: Some(0),
                duration: Duration::from_millis(1),
                steps: Default::default(),
            })
        }
    }

    fn job() -> BuildJob {
        BuildJob {
            project_dir: PathBuf::from("."),
            root_file: PathBuf::from("main.tex"),
            out_dir: PathBuf::from("./.abstract-tex/build"),
            synctex: false,
            shell_escape: false,
        }
    }

    fn status(event: &CompileEvent) -> (&'static str, u64) {
        match event {
            CompileEvent::Started { generation, .. } => ("started", *generation),
            CompileEvent::Progress { generation, .. } => ("progress", *generation),
            CompileEvent::Finished { generation, .. } => ("finished", *generation),
            CompileEvent::Draft { generation, .. } => ("draft", *generation),
            CompileEvent::Failed { generation, .. } => ("failed", *generation),
        }
    }

    /// An engine with no log of its own that fails with what Tectonic prints when it has nothing
    /// cached and no network. With `log`, it wrote that too.
    struct OfflineEngine {
        log: Option<PathBuf>,
        success: bool,
    }

    #[async_trait::async_trait]
    impl Engine for OfflineEngine {
        async fn probe(&self) -> Result<EngineInfo, EngineError> {
            Err(EngineError::NotFound)
        }

        async fn build(
            &self,
            _job: &BuildJob,
            _cancel: CancellationToken,
            _progress: Option<abstract_tex_engine::ProgressSink>,
        ) -> Result<BuildOutcome, EngineError> {
            Ok(BuildOutcome {
                success: self.success,
                pdf: None,
                log: self.log.clone(),
                synctex: None,
                stderr: include_str!(
                    "../../crates/abstract-tex-engine/tests/fixtures/offline-first-build.stderr"
                )
                .to_string(),
                exit_code: Some(101),
                duration: Duration::from_millis(1),
                steps: Default::default(),
            })
        }
    }

    /// The last thing a build with `engine` says.
    async fn last_event(engine: OfflineEngine) -> CompileEvent {
        let orchestrator = Orchestrator::new(Some(Arc::new(engine)));
        let (tx, mut rx) = mpsc::unbounded_channel();
        orchestrator.request(job(), None, move |event| {
            let _ = tx.send(event);
        });
        let mut last = None;
        // Ends when the build's task drops the callback, and `tx` with it.
        while let Some(event) = rx.recv().await {
            last = Some(event);
        }
        last.expect("a build says something")
    }

    #[tokio::test]
    async fn an_offline_first_build_says_failed_and_not_finished() {
        let event = last_event(OfflineEngine {
            log: None,
            success: false,
        })
        .await;
        let CompileEvent::Failed { reason, message, .. } = &event else {
            panic!("{event:?}")
        };
        assert_eq!(*reason, Some(FailedReason::NeedsInternetOnce));
        assert!(!message.contains("panicked"), "{message}");
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["reason"], "needsInternetOnce");
    }

    #[tokio::test]
    async fn a_build_with_diagnostics_is_never_taken_for_an_offline_one() {
        let folder = tempfile::tempdir().unwrap();
        let log = folder.path().join("main.log");
        std::fs::write(
            &log,
            "! Undefined control sequence.\nl.3 \\nonsense\n\nThe control sequence\n",
        )
        .unwrap();
        let event = last_event(OfflineEngine {
            log: Some(log),
            success: false,
        })
        .await;
        let CompileEvent::Finished {
            success, diagnostics, ..
        } = &event
        else {
            panic!("{event:?}")
        };
        assert!(!success);
        assert!(!diagnostics.is_empty());
    }

    /// The cache of packages was emptied, and the problem in the log is of a build before that.
    #[tokio::test]
    async fn a_log_of_an_earlier_build_does_not_hide_that_there_is_no_internet() {
        let folder = tempfile::tempdir().unwrap();
        let log = folder.path().join("main.log");
        let text = "! Undefined control sequence.\nl.3 \\nonsense\n\nThe control sequence\n";
        std::fs::write(&log, text).unwrap();
        let an_hour_ago = SystemTime::now() - Duration::from_secs(60 * 60);
        let file = std::fs::File::options().write(true).open(&log).unwrap();
        file.set_modified(an_hour_ago).unwrap();
        let event = last_event(OfflineEngine {
            log: Some(log),
            success: false,
        })
        .await;
        assert!(
            matches!(
                event,
                CompileEvent::Failed {
                    reason: Some(FailedReason::NeedsInternetOnce),
                    ..
                }
            ),
            "{event:?}"
        );
    }

    #[tokio::test]
    async fn a_build_that_succeeded_is_never_taken_for_an_offline_one() {
        let event = last_event(OfflineEngine {
            log: None,
            success: true,
        })
        .await;
        assert!(
            matches!(event, CompileEvent::Finished { success: true, .. }),
            "{event:?}"
        );
    }

    #[tokio::test]
    async fn a_second_request_cancels_the_first_and_only_the_second_finishes() {
        let orchestrator = Orchestrator::new(Some(Arc::new(SleepyEngine {
            delay: Duration::from_secs(5),
        })));
        let (tx, mut rx) = mpsc::unbounded_channel();

        let tx1 = tx.clone();
        let first = orchestrator.request(job(), None, move |e| {
            let _ = tx1.send(e);
        });
        tokio::time::sleep(Duration::from_millis(50)).await;

        // The second engine call has the same 5 s delay; we cancel it explicitly below. What we
        // want to see is that the *first* never reports Finished.
        let orchestrator_fast = Orchestrator::new(Some(Arc::new(SleepyEngine {
            delay: Duration::from_millis(50),
        })));
        let _ = orchestrator_fast; // (kept simple: a second request on the same orchestrator follows)

        let tx2 = tx.clone();
        let second = orchestrator.request(job(), None, move |e| {
            let _ = tx2.send(e);
        });
        assert_eq!(second, first + 1);

        // Collect for a short window; the first build would take 5 s, so nothing from it can
        // legitimately arrive as Finished in that time.
        let mut seen = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_millis(400);
        while let Ok(Some(event)) = tokio::time::timeout_at(deadline, rx.recv()).await {
            seen.push(status(&event));
        }
        assert_eq!(seen, vec![("started", first), ("started", second)]);

        // Cancel the second and make sure cancellation is silent, not an error event.
        orchestrator.cancel();
        let quiet = tokio::time::timeout(Duration::from_millis(300), rx.recv()).await;
        assert!(
            quiet.is_err(),
            "cancellation must not emit an event, got {:?}",
            quiet
        );
    }

    #[tokio::test]
    async fn a_build_that_completes_reports_finished_with_its_generation() {
        let orchestrator = Orchestrator::new(Some(Arc::new(SleepyEngine {
            delay: Duration::from_millis(30),
        })));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let generation = orchestrator.request(job(), None, move |e| {
            let _ = tx.send(e);
        });

        let started = rx.recv().await.unwrap();
        assert_eq!(status(&started), ("started", generation));
        let finished = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(status(&finished), ("finished", generation));
        if let CompileEvent::Finished { success, .. } = finished {
            assert!(success);
        }
    }

    #[tokio::test]
    async fn progress_lines_arrive_between_started_and_finished_in_order() {
        let orchestrator = Orchestrator::new(Some(Arc::new(ChattyEngine)));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let generation = orchestrator.request(job(), None, move |e| {
            let _ = tx.send(e);
        });

        let mut messages = Vec::new();
        loop {
            match tokio::time::timeout(Duration::from_secs(2), rx.recv())
                .await
                .unwrap()
                .unwrap()
            {
                CompileEvent::Started { generation: g, .. } => assert_eq!(g, generation),
                CompileEvent::Progress {
                    generation: g,
                    message,
                } => {
                    assert_eq!(g, generation);
                    messages.push(message);
                }
                finished @ CompileEvent::Finished { .. } => {
                    assert_eq!(status(&finished), ("finished", generation));
                    break;
                }
                other => panic!("unexpected event: {other:?}"),
            }
        }
        assert_eq!(
            messages,
            vec!["Downloading amsmath.sty", "Downloading hyperref.sty"]
        );
    }

    #[tokio::test]
    async fn no_engine_reports_failed_immediately() {
        let orchestrator = Orchestrator::new(None);
        let (tx, mut rx) = mpsc::unbounded_channel();
        orchestrator.request(job(), None, move |e| {
            let _ = tx.send(e);
        });
        let event = rx.recv().await.unwrap();
        assert_eq!(status(&event).0, "failed");
    }

    /// An engine that only counts how often it was asked to build.
    struct CountingEngine {
        builds: Arc<std::sync::atomic::AtomicUsize>,
    }

    #[async_trait::async_trait]
    impl Engine for CountingEngine {
        async fn probe(&self) -> Result<EngineInfo, EngineError> {
            Ok(EngineInfo {
                name: "counting".into(),
                version: "0".into(),
                path: PathBuf::new(),
            })
        }

        async fn build(
            &self,
            _job: &BuildJob,
            _cancel: CancellationToken,
            _progress: Option<abstract_tex_engine::ProgressSink>,
        ) -> Result<BuildOutcome, EngineError> {
            self.builds.fetch_add(1, Ordering::SeqCst);
            Ok(BuildOutcome {
                success: true,
                pdf: None,
                log: None,
                synctex: None,
                stderr: String::new(),
                exit_code: Some(0),
                duration: Duration::from_millis(1),
                steps: Default::default(),
            })
        }
    }

    /// R8.10: the engine writes its outputs into the build folder, so through a link at that name they
    /// land in another folder, over files of the same names. A link is refused with a sentence and the
    /// engine is never asked.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_build_folder_that_is_a_link_is_refused_and_the_engine_is_never_asked() {
        let project = tempfile::tempdir().unwrap();
        let someone_elses = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(project.path().join(".abstract-tex")).unwrap();
        std::os::unix::fs::symlink(someone_elses.path(), project.path().join(".abstract-tex/build")).unwrap();
        let builds = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let orchestrator = Orchestrator::new(Some(Arc::new(CountingEngine {
            builds: builds.clone(),
        })));
        let (tx, mut rx) = mpsc::unbounded_channel();

        let mut linked = job();
        linked.project_dir = project.path().to_path_buf();
        linked.out_dir = project.path().join(".abstract-tex/build");
        orchestrator.request(linked, None, move |e| {
            let _ = tx.send(e);
        });

        match rx.recv().await.unwrap() {
            CompileEvent::Failed { message, .. } => assert!(message.contains("is a link"), "{message}"),
            other => panic!("expected a refusal, got {other:?}"),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(
            builds.load(Ordering::SeqCst),
            0,
            "the engine was asked to build through a link"
        );
    }

    /// And an ordinary folder still builds: the check is for a link, not for a folder that is not there yet.
    #[tokio::test]
    async fn a_build_folder_that_is_a_real_folder_or_not_made_yet_builds() {
        let project = tempfile::tempdir().unwrap();
        let builds = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let orchestrator = Orchestrator::new(Some(Arc::new(CountingEngine {
            builds: builds.clone(),
        })));
        for made in [false, true] {
            let out_dir = project.path().join(".abstract-tex/build");
            if made {
                std::fs::create_dir_all(&out_dir).unwrap();
            }
            let (tx, mut rx) = mpsc::unbounded_channel();
            let mut ordinary = job();
            ordinary.project_dir = project.path().to_path_buf();
            ordinary.out_dir = out_dir;
            orchestrator.request(ordinary, None, move |e| {
                let _ = tx.send(e);
            });
            let mut finished = false;
            while let Some(event) = rx.recv().await {
                if status(&event).0 == "finished" {
                    finished = true;
                    break;
                }
            }
            assert!(finished, "made={made}");
        }
        assert_eq!(builds.load(Ordering::SeqCst), 2);
    }

    // ---- the draft beside the build (S9.9) ----

    /// A full build and a draft that each take as long as the test says, and a draft that
    /// succeeds or fails as told. It never looks at the draft's layout: `prepare` is real and
    /// tested in its own crate; what is under test here is only the order of the events.
    struct DraftingEngine {
        full: Duration,
        draft: Duration,
        draft_succeeds: bool,
    }

    #[async_trait::async_trait]
    impl Engine for DraftingEngine {
        async fn probe(&self) -> Result<EngineInfo, EngineError> {
            Ok(EngineInfo {
                name: "drafting".into(),
                version: "0".into(),
                path: PathBuf::new(),
            })
        }

        async fn build(
            &self,
            job: &BuildJob,
            cancel: CancellationToken,
            _progress: Option<abstract_tex_engine::ProgressSink>,
        ) -> Result<BuildOutcome, EngineError> {
            SleepyEngine { delay: self.full }.build(job, cancel, None).await
        }

        async fn build_draft(
            &self,
            _job: &BuildJob,
            _layout: &draft::DraftLayout,
            cancel: CancellationToken,
        ) -> Result<Option<BuildOutcome>, EngineError> {
            tokio::select! {
                _ = tokio::time::sleep(self.draft) => Ok(Some(BuildOutcome {
                    success: self.draft_succeeds, pdf: Some(PathBuf::from("/proj/.abstract-tex/draft/build/main.pdf")),
                    log: None, synctex: None, stderr: String::new(), exit_code: Some(0), duration: self.draft,
                    steps: Default::default(),
                })),
                _ = cancel.cancelled() => Err(EngineError::Cancelled),
            }
        }
    }

    /// A project whose last full build succeeded, so `draft::prepare` agrees to lay a draft out.
    fn warm_project() -> (tempfile::TempDir, BuildJob, DraftJob) {
        let project = tempfile::tempdir().unwrap();
        let build = project.path().join(".abstract-tex/build");
        std::fs::create_dir_all(&build).unwrap();
        std::fs::write(build.join("main.aux"), "\\relax\n").unwrap();
        std::fs::write(build.join(abstract_tex_engine::incremental::WARM_MARKER), "").unwrap();
        let job = BuildJob {
            project_dir: project.path().to_path_buf(),
            root_file: PathBuf::from("main.tex"),
            out_dir: build,
            synctex: true,
            shell_escape: false,
        };
        let draft = DraftJob {
            chapter: "chapters/one".into(),
            dir: project.path().join(".abstract-tex/draft"),
        };
        (project, job, draft)
    }

    /// Every event one request produces, until its `Finished` and a short quiet spell after it,
    /// so a draft that arrived late would be caught rather than missed.
    async fn events_of(
        engine: DraftingEngine,
        job: BuildJob,
        draft: Option<DraftJob>,
    ) -> Vec<(&'static str, u64)> {
        let orchestrator = Orchestrator::new(Some(Arc::new(engine)));
        let (tx, mut rx) = mpsc::unbounded_channel();
        orchestrator.request(job, draft, move |e| {
            let _ = tx.send(e);
        });
        let mut seen = Vec::new();
        while let Ok(Some(event)) = tokio::time::timeout(Duration::from_millis(400), rx.recv()).await {
            if let CompileEvent::Draft {
                chapter, pdf_path, ..
            } = &event
            {
                assert_eq!(chapter, "chapters/one");
                assert!(pdf_path.ends_with("main.pdf"));
            }
            seen.push(status(&event));
        }
        seen
    }

    #[tokio::test]
    async fn a_draft_faster_than_the_full_build_arrives_between_started_and_finished() {
        let (_project, job, draft) = warm_project();
        let engine = DraftingEngine {
            full: Duration::from_millis(150),
            draft: Duration::from_millis(20),
            draft_succeeds: true,
        };
        assert_eq!(
            events_of(engine, job, Some(draft)).await,
            vec![("started", 1), ("draft", 1), ("finished", 1)]
        );
    }

    #[tokio::test]
    async fn a_draft_slower_than_the_full_build_is_never_shown() {
        let (_project, job, draft) = warm_project();
        let engine = DraftingEngine {
            full: Duration::from_millis(20),
            draft: Duration::from_millis(150),
            draft_succeeds: true,
        };
        assert_eq!(
            events_of(engine, job, Some(draft)).await,
            vec![("started", 1), ("finished", 1)]
        );
    }

    #[tokio::test]
    async fn a_failed_draft_says_nothing() {
        let (_project, job, draft) = warm_project();
        let engine = DraftingEngine {
            full: Duration::from_millis(150),
            draft: Duration::from_millis(20),
            draft_succeeds: false,
        };
        assert_eq!(
            events_of(engine, job, Some(draft)).await,
            vec![("started", 1), ("finished", 1)]
        );
    }

    #[tokio::test]
    async fn no_draft_without_a_warm_full_build_to_borrow_numbering_from() {
        let (project, job, draft) = warm_project();
        std::fs::remove_file(job.out_dir.join(abstract_tex_engine::incremental::WARM_MARKER)).unwrap();
        let engine = DraftingEngine {
            full: Duration::from_millis(150),
            draft: Duration::from_millis(20),
            draft_succeeds: true,
        };
        assert_eq!(
            events_of(engine, job, Some(draft)).await,
            vec![("started", 1), ("finished", 1)]
        );
        assert!(
            !project.path().join(".abstract-tex/draft").exists(),
            "nothing laid out"
        );
    }

    // ---- choosing the engine (S9.4) ----

    #[test]
    fn the_default_setting_asks_for_nothing_and_says_nothing() {
        let (_, notice) = engine_for(None);
        assert_eq!(notice, None);
        let (_, notice) = engine_for(Some("tectonic"));
        assert_eq!(notice, None);
    }

    #[test]
    fn a_setting_it_does_not_know_is_explained_not_ignored() {
        let (_, notice) = engine_for(Some("pdftex"));
        let notice = notice.expect("an unknown engine must be reported");
        assert!(
            notice.contains("\"pdftex\"") && notice.contains("Tectonic"),
            "{notice}"
        );
    }

    #[test]
    fn a_system_engine_this_machine_lacks_falls_back_with_a_sentence() {
        use abstract_tex_engine::latexmk::TexProgram;
        // Only meaningful where there is no TeX Live: on a machine that has one, the engine is
        // simply used and there is nothing to fall back from.
        if Latexmk::locate(TexProgram::LuaLatex).is_ok() {
            return;
        }
        let (_, notice) = engine_for(Some("lualatex"));
        let notice = notice.expect("a missing system engine must be reported");
        assert!(
            notice.contains("lualatex") && notice.contains("bundled Tectonic"),
            "{notice}"
        );
    }

    #[test]
    fn set_engine_replaces_the_engine_for_later_builds() {
        let orchestrator = Orchestrator::new(None);
        assert!(orchestrator.engine().is_none());
        orchestrator.set_engine(Some(Arc::new(SleepyEngine {
            delay: Duration::from_millis(1),
        })));
        assert!(orchestrator.engine().is_some());
    }
}
