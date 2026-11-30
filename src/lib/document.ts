// The session document (DESIGN.md §5.6): one open file as a Yjs text, with a debounced save
// back to disk and a way to fold external changes in as CRDT edits.
//
// Disk is authoritative. This object is a session-lifetime view of the file, never storage.
// It knows nothing about CodeMirror; the editor binds to `ytext` through y-codemirror.next.
// It also knows nothing about Tauri: it talks to a `DocumentBackend` so tests can use a fake.

import * as Y from 'yjs';
import {
  BYTE_ORDER_MARK,
  bufferTextOf,
  hasByteOrderMark,
  inDiskForm,
  lineEndingOf,
  type LineEnding,
} from './disk-form';
import { locateFix } from './fix';
import type { Fix, TextOp } from './ipc';
import { words } from './words';

// The tests, and anyone asking how a file ends its lines, have always found these here.
export { lineEndingOf, type LineEnding };

/** Transaction origins that are *not* the author typing. */
export const ORIGIN_LOAD = 'abstract-tex:load';
export const ORIGIN_EXTERNAL = 'abstract-tex:external';
/** An edit of the author's that is in no undo history: a line added to the settings later than its press. */
export const ORIGIN_UNTRACKED = 'abstract-tex:untracked';

/** How long the keyboard must be idle before we write to disk (DESIGN.md §3). */
export const SAVE_DELAY_MS = 700;
/** How long to wait before trying again after a write failed. */
const RETRY_AFTER_FAILED_SAVE_MS = 5000;
/** How long a write may go unanswered before that is said. A drive that was unplugged or a network folder
 * that went away may never answer. */
const SLOW_SAVE_MS = 5000;

export interface DocumentBackend {
  writeFile(path: string, contents: string): Promise<void>;
  diffOps(oldText: string, newText: string): Promise<TextOp[]>;
  /** Called after a successful write. The controller uses it to trigger a compile. */
  afterSave?(path: string): void;
}

/** Why a document is not being written for now. `disk`: an external change is being looked at, or a
 * conflict bar is waiting for an answer. `opening`: another folder is being opened (S17.2), and once
 * Rust has swapped the project a write would land in the new one. Two reasons can hold at once, and
 * the end of one must not let go of the other. */
export type HoldReason = 'disk' | 'opening';

/** A line to add to a file, or lines to put in the place of others. `text` and `expected` may be several. */
export interface LineEdit {
  file: string;
  /** 1-based: where `expected` begins. */
  line: number;
  /** What must still stand there. */
  expected: string;
  text: string;
  how: 'after' | 'before' | 'replace';
}

/** The outcome of the decision table below. */
export type ExternalChange = 'ignore' | 'apply' | 'conflict' | 'vanished';

/** Everything we know about a file the watcher reported. */
export interface ExternalChangeFacts {
  /** Is this the file currently in the editor? Other files only refresh the tree. */
  isOpenFile: boolean;
  existsOnDisk: boolean;
  /** Does the disk text already equal the buffer? (Our own write, echoed back.) */
  sameAsBuffer: boolean;
  bufferDirty: boolean;
}

/**
 * What to do when a file changes underneath us (DESIGN.md §5.6). The whole policy is this
 * table, so that the one rule that must never bend — a dirty buffer plus a changed file is a
 * question, not a merge — is visible in four lines instead of spread through the controller.
 *
 * | open file? | on disk? | same as buffer? | dirty? | decision |
 * |---|---|---|---|---|
 * | no  | –   | –   | –   | `ignore`   |
 * | yes | no  | –   | –   | `vanished` |
 * | yes | yes | yes | –   | `ignore`   |
 * | yes | yes | no  | no  | `apply`    |
 * | yes | yes | no  | yes | `conflict` |
 */
export function decideExternalChange(facts: ExternalChangeFacts): ExternalChange {
  if (!facts.isOpenFile) return 'ignore';
  if (!facts.existsOnDisk) return 'vanished';
  if (facts.sameAsBuffer) return 'ignore';
  return facts.bufferDirty ? 'conflict' : 'apply';
}

/**
 * One open file. **The buffer always uses `\n`** (review finding R7.11): CodeMirror counts a line break
 * as one position however the file spells it, and `y-codemirror.next` gives those positions to the
 * `Y.Text` unchanged, so a `Y.Text` holding `\r\n` (two positions) made every edit after the first line
 * break land one character early per break. The file's own line ending is remembered instead and put
 * back when the text is written, so a CRLF file is read, edited and saved as CRLF and one that nobody
 * touched is never rewritten. A file that mixes the two is written back with the majority's, which
 * changes the line endings of the minority and nothing else.
 *
 * **The buffer never holds a byte-order mark either** (R8.1). It is not text: it is three bytes at the
 * start of the file that say how the rest is encoded. Held as a character it sat at position 0, so a
 * line typed at the top of the file went in front of it and the file was written with the mark in the
 * middle, where the engine reads it as a character of the document. Like the line ending, it is
 * remembered and put back first when the text is written.
 */
export class OpenDocument {
  readonly ydoc = new Y.Doc();
  readonly ytext: Y.Text;
  readonly undo: Y.UndoManager;

  /** True while the buffer holds edits not yet written to disk. */
  dirty = false;
  onDirtyChange?: (dirty: boolean) => void;

  /** Fired on *every* observed change to `ytext`, including `ORIGIN_LOAD` and `ORIGIN_EXTERNAL` —
   * the two origins `onChange` below deliberately does not dirty the buffer for. The Document
   * map (S4.2) needs to notice a `git checkout` that changes the outline under the author's feet
   * even though it is not a dirty-buffer event; the controller is what debounces this before it
   * touches anything expensive, keeping it off the <16 ms keystroke path (DESIGN.md §2). */
  onTextChange?: () => void;

  /** Called once when an autosave fails (or a save that was asked for, each time), not on every retry: the text is still in the buffer and
   * still dirty, and the author should hear that it is not on disk (review finding R4.5). */
  onSaveError?: (error: unknown) => void;
  /** Called when a save works again after `onSaveError`, so the message can be taken back. */
  onSaveRecovered?: () => void;

  /**
   * The text we believe is on disk, or `null` for "nothing on disk matches this buffer" — which
   * is the state after the file is deleted underneath us. `null` is not the same as the empty
   * string: an empty file on disk is a real state whose save we should skip, a missing file is
   * one whose save we must not.
   */
  private lastSavedText: string | null;
  /** The line ending the file on disk has, learned whenever disk text is seen (R7.11). */
  private lineEnding: LineEnding;
  /** Whether the file on disk starts with a byte-order mark, learned the same way (R8.1). */
  private byteOrderMark: boolean;
  /** Whether the last autosave failed and has not yet been followed by one that worked. */
  private saveFailing = false;
  /** The file was deleted by something else while nothing here was unsaved, and nothing was typed since.
   * The buffer is dirty, but it must not be written back unasked. */
  isOnlyGone = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Ends, whichever way, with the write the disk has been given and not yet answered. */
  private writing: Promise<void> | null = null;
  private disposed = false;
  private readonly heldFor = new Set<HoldReason>();

  constructor(
    readonly path: string,
    initialText: string,
    private readonly backend: DocumentBackend,
    private readonly saveDelayMs = SAVE_DELAY_MS,
  ) {
    this.ytext = this.ydoc.getText('content');
    this.lineEnding = lineEndingOf(initialText);
    this.byteOrderMark = hasByteOrderMark(initialText);
    const text = bufferTextOf(initialText);
    this.ydoc.transact(() => this.ytext.insert(0, text), ORIGIN_LOAD);
    this.lastSavedText = text;

    // The undo manager tracks the author's own edits. y-codemirror adds its own origin to it;
    // loads and external changes use origins it never tracks, so Ctrl-Z cannot undo a
    // `git checkout` that happened while the author was away.
    this.undo = new Y.UndoManager(this.ytext, { captureTimeout: 500 });

    this.ytext.observe((_event, transaction) => this.onChange(transaction.origin));
  }

  text(): string {
    return this.ytext.toString();
  }

  /** The text we believe is on disk, or `null` if none of it is. */
  get savedText(): string | null {
    return this.lastSavedText;
  }

  /**
   * The text as the file on disk spells it, with its own line endings. For the one caller that has
   * a byte offset Rust counted in the file on disk (a bibliography finding's jump) and needs the
   * line it falls on: the buffer's `\n`-only text would put it a line further on per line break.
   */
  textAsOnDisk(): string {
    return this.asOnDisk(this.text());
  }

  /** `bufferText` as the file spells it: its line ending, and its byte-order mark first if it has one. */
  private asOnDisk(bufferText: string): string {
    return inDiskForm(bufferText, { lineEnding: this.lineEnding, byteOrderMark: this.byteOrderMark });
  }

  /**
   * Whether `diskText` is what the buffer holds, apart from how it ends its lines and whether it
   * starts with a byte-order mark. Also learns both from it: a file checked out again with the other
   * ending is still this file, and the next save should keep what is on disk now rather than turn it back.
   */
  matchesDisk(diskText: string): boolean {
    const same = bufferTextOf(diskText) === this.text();
    if (same) {
      this.lineEnding = lineEndingOf(diskText);
      this.byteOrderMark = hasByteOrderMark(diskText);
    }
    return same;
  }

  private onChange(origin: unknown) {
    if (this.disposed) return;
    // Every observed change reaches the outline, load and external changes included; only the
    // dirty/save path below cares which origin this was.
    this.onTextChange?.();
    if (origin === ORIGIN_LOAD || origin === ORIGIN_EXTERNAL) return;
    this.isOnlyGone = false;
    this.setDirty(true);
    this.scheduleSave();
  }

  private setDirty(dirty: boolean) {
    if (this.dirty === dirty) return;
    this.dirty = dirty;
    this.onDirtyChange?.(dirty);
  }

  private scheduleSave(delayMs = this.saveDelayMs) {
    if (this.heldFor.size > 0) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.saveOrSay();
    }, delayMs);
  }

  /**
   * The timer's save. A failed write used to be an unhandled rejection: nobody was told and nothing
   * tried again until the next keystroke (review finding R4.5). Now the first failure is reported,
   * the buffer stays dirty, and the save is tried again every few seconds until it lands.
   *
   * Never rejects. `asked` is for a save someone pressed a key for: its failure is said each time.
   */
  async saveOrSay(asked = false): Promise<void> {
    try {
      await this.save();
    } catch (error) {
      if (this.disposed) return;
      if (asked || !this.saveFailing) {
        this.saveFailing = true;
        this.onSaveError?.(error);
      }
      // `save` has already put the retry on the timer
    }
  }

  /** What is in the buffer is on disk: take back what was said about a save that failed. */
  private savedAgain() {
    if (!this.saveFailing) return;
    this.saveFailing = false;
    this.onSaveRecovered?.();
  }

  /** Ends when no write is waiting for the disk. A read before that may get the text from before it. */
  async whenWritten(): Promise<void> {
    while (this.writing) await this.writing;
  }

  /**
   * Stop writing to disk until `releaseSaves` of the same reason, cancelling any pending debounce. The controller
   * holds saves while it decides what an external change means, and keeps them held for as long
   * as a conflict bar is on screen: otherwise the 700 ms timer would fire behind the author's
   * back and answer the question for them, which is exactly the automatic merge DESIGN.md §5.6
   * forbids.
   */
  holdSaves(reason: HoldReason = 'disk'): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.heldFor.add(reason);
  }

  /** This reason is gone. With none left, writes are allowed again, and the debounce is rescheduled if
   * the buffer is still dirty. */
  releaseSaves(reason: HoldReason = 'disk'): void {
    if (!this.heldFor.delete(reason) || this.heldFor.size > 0) return;
    if (this.dirty && !this.isOnlyGone) this.scheduleSave();
  }

  /**
   * Forget what is on disk without touching the buffer. Called when the file was deleted or
   * renamed away underneath us: the text is still the author's, but no file now holds it, so
   * the next save has to write even though the buffer has not changed since the last one.
   */
  forgetDiskState(): void {
    this.lastSavedText = null;
    if (!this.dirty) this.isOnlyGone = true;
    this.setDirty(true);
  }

  /**
   * Write now if anything changed. Returns whether a write happened. Safe to call any time.
   *
   * `notify = false` skips the `afterSave` callback — the hook the controller uses to trigger a
   * recompile after a save. `DocumentManager.saveAll` passes it when a caller (`triggerCompile`,
   * S2.3's save-all-on-compile) is about to compile anyway once every tab is flushed: without
   * it, each tab's own save would *also* call `afterSave` and kick off another `triggerCompile`,
   * which calls `saveAll` again while the first one is still in flight — redundant at best, and
   * a real race at worst.
   *
   * One write at a time: a save waits for the one before it and then writes the newest text, if that
   * is not on disk yet. Rust answers each write on a thread of its own, so two at once could land in
   * either order, and what is on disk is not known until the first has landed.
   */
  async save(notify = true): Promise<boolean> {
    // No `await` when there is nothing to wait for: a save that can start at once does.
    // The one of several waiting saves that goes on first has set `writing` again before the others look.
    while (this.writing) await this.writing;
    if (this.disposed || this.heldFor.size > 0) return false;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const snapshot = this.text();
    if (snapshot === this.lastSavedText) {
      this.setDirty(false);
      this.savedAgain();
      return false;
    }
    let endWriting!: () => void;
    this.writing = new Promise((resolve) => (endWriting = resolve));
    let isSlow = false;
    const slowTimer = setTimeout(() => {
      if (this.disposed || this.saveFailing) return; // it has been said that this is not on disk
      isSlow = true;
      this.saveFailing = true;
      this.onSaveError?.(words.diskNotAnswering);
    }, SLOW_SAVE_MS);
    try {
      await this.backend.writeFile(this.path, this.asOnDisk(snapshot));
    } catch (error) {
      if (isSlow) this.saveFailing = false; // now there is an answer, and it has not been said
      // The timer was cancelled above, so whoever is saving, a failed write has to leave one behind:
      // `saveOrSay` used to be the only caller that re-armed it, and a build's save-all, a closing tab
      // or a New-project check that failed took the retry with it (R6.23). A debounce already waiting
      // (typing went on during the write) is sooner than the retry and is left alone.
      if (!this.disposed && !this.saveTimer) this.scheduleSave(RETRY_AFTER_FAILED_SAVE_MS);
      throw error;
    } finally {
      clearTimeout(slowTimer);
      // Whoever waits for this goes on after the lines below, which nothing interrupts.
      this.writing = null;
      endWriting();
    }
    this.lastSavedText = snapshot;
    this.isOnlyGone = false;
    this.savedAgain();
    // Typing may have continued during the write. If so, stay dirty and let the debounce
    // timer (already restarted by onChange) take care of it.
    if (this.text() === snapshot) this.setDirty(false);
    if (notify) this.backend.afterSave?.(this.path);
    return true;
  }

  /**
   * Fold a new on-disk version into the document as CRDT edits, preserving undo history and
   * any future remote peers' positions. The caller must have decided this is safe
   * (see `decideExternalChange`); this method never checks `dirty`.
   *
   * Returns whether the disk text is now what the buffer holds. `false` means the author kept
   * typing while the diff was being computed, on every one of the attempts: nothing was applied
   * and nothing was recorded as saved, so the caller must treat the change as a conflict and ask,
   * never save over it (review finding R4.6: the old code recorded the disk text as saved and let
   * the next autosave overwrite it).
   */
  async applyExternal(rawDiskText: string): Promise<boolean> {
    // The buffer and its diff are `\n`-only and start with no byte-order mark (R7.11, R8.1); only the
    // file on disk has a say in the line ending and the mark.
    const diskText = bufferTextOf(rawDiskText);
    // The diff is computed asynchronously (in Rust). If the author types in between, the ops
    // would land on the wrong indices, so we re-check and retry a couple of times.
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = this.text();
      if (current !== diskText) {
        const ops = await this.backend.diffOps(current, diskText);
        if (this.text() !== current) continue;
        this.ydoc.transact(() => {
          for (const op of ops) {
            if (op.delete > 0) this.ytext.delete(op.index, op.delete);
            if (op.insert.length > 0) this.ytext.insert(op.index, op.insert);
          }
        }, ORIGIN_EXTERNAL);
      }
      this.lineEnding = lineEndingOf(rawDiskText);
      this.byteOrderMark = hasByteOrderMark(rawDiskText);
      this.lastSavedText = diskText;
      this.isOnlyGone = false;
      this.setDirty(this.text() !== diskText);
      return true;
    }
    return false;
  }

  /**
   * Apply a rule catalog fix (S5.5's `Fix`, S6.2 makes it real): find `fix.find` on `line` and
   * replace it, through an ordinary `ydoc.transact` with no explicit origin — the same origin
   * every keystroke uses, so `Y.UndoManager`'s default `trackedOrigins` (which is exactly `{
   * null }`) picks it up like any other edit. That is what makes this undoable with a plain
   * Ctrl-Z, and what makes it dirty the buffer and schedule a save through the ordinary
   * `onChange` path below, rather than needing a second, parallel "apply an edit" pipeline.
   * Returns whether anything actually changed: `locateFix` returning `null` means the line the
   * diagnostic named does not hold what the fix expects, and this declines rather than editing
   * the wrong text (see `fix.ts`'s own module doc for why that can happen).
   */
  applyFix(line: number, fix: Fix): boolean {
    const edit = locateFix(this.text(), line, fix);
    if (!edit) return false;
    this.ydoc.transact(() => {
      this.ytext.delete(edit.from, edit.to - edit.from);
      this.ytext.insert(edit.from, edit.insert);
    });
    return true;
  }

  /**
   * Replace `from`–`to` with `insert` in one transaction, so Ctrl Z undoes it in one step. The
   * assistant's accepted changes arrive this way (S12.3b): in place, through the normal undo stack.
   * Returns `false` and changes nothing if the text there is no longer `expected` — the author kept
   * typing while the model thought — because an edit to text that has moved on is an edit to the
   * wrong text.
   */
  replaceRange(from: number, to: number, insert: string, expected: string): boolean {
    if (to < from || to > this.ytext.length || this.ytext.toString().slice(from, to) !== expected) return false;
    // The undo manager folds edits made within `captureTimeout` into one step. Cutting the history
    // on both sides makes the assistant's edit exactly one step: Ctrl Z takes back the suggestion
    // and not the sentence typed just before it.
    this.undo.stopCapturing();
    this.ydoc.transact(() => {
      this.ytext.delete(from, to - from);
      this.ytext.insert(from, insert);
    });
    this.undo.stopCapturing();
    return true;
  }

  /**
   * Add a line, or put lines in the place of others, if what stands there is still what was read: an
   * edit to text that has moved on is an edit to the wrong text. The undo history is not cut, so that
   * it can be one step with the edit just before it; or it has no part in it (`tracked` false).
   */
  applyLine({ file, line, expected, text, how }: LineEdit, tracked = true): boolean {
    if (file !== this.path) return false;
    const lines = this.text().split('\n');
    const wanted = expected.split('\n');
    if (wanted.some((each, i) => lines[line - 1 + i] !== each)) return false;
    const from = lines.slice(0, line - 1).reduce((length, each) => length + each.length + 1, 0);
    this.ydoc.transact(() => {
      if (how === 'before') this.ytext.insert(from, `${text}\n`);
      else if (how === 'after') this.ytext.insert(from + expected.length, `\n${text}`);
      else {
        this.ytext.delete(from, expected.length);
        this.ytext.insert(from, text);
      }
    }, tracked ? null : ORIGIN_UNTRACKED);
    return true;
  }

  dispose() {
    this.disposed = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.undo.destroy();
    this.ydoc.destroy();
  }
}
