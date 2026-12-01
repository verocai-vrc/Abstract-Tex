// Pictures in the text: the mark of where dropped pictures will go (S19.5), and the small picture under each
// `\includegraphics` line (S19.8).

import { countColumn, Facet, StateEffect, StateField, type EditorState, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { words } from '../words';
import { paragraphEnd } from './format/picture';
import type { Thumbnail, thumbnailFor } from './thumbnails';

/** Where a drop would go: a paragraph's end, or `null` once the files have left or landed. */
export const showDropAt = StateEffect.define<number | null>();

class DropLine extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const line = document.createElement('div');
    line.className = 'cm-picture-drop';
    line.setAttribute('aria-hidden', 'true');
    return line;
  }
}

const LINE = Decoration.widget({ widget: new DropLine(), block: true, side: 1 });

export const dropMarker = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    let next = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(showDropAt)) continue;
      const at = effect.value;
      const ranges: Range<Decoration>[] = at === null ? [] : [LINE.range(Math.min(at, transaction.state.doc.length))];
      next = Decoration.set(ranges);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const dropTheme = EditorView.baseTheme({
  '.cm-picture-drop': { height: '0', borderTop: '3px solid var(--accent, #6c9ef8)', margin: '2px 0' },
});

/** Where pictures dropped at `x`, `y` (the page's pixels) go: the end of the paragraph there. `null` outside
 * the text. */
export function dropPlace(view: EditorView, x: number, y: number): number | null {
  const box = view.scrollDOM.getBoundingClientRect();
  if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
  return paragraphEnd(view.state.doc.toString(), view.posAtCoords({ x, y }, false));
}

// ---- The small pictures (S19.8) ----

/** How tall a small picture is drawn, at most, and the room above and below it. */
const PICTURE_HEIGHT = 160;
const PICTURE_MARGIN = 4;
/** The room a one-line box takes: no file, or one that cannot be shown. */
const BOX_HEIGHT = 30;

const INCLUDE = /\\includegraphics\*?(?:\[[^\]]*\])?\{([^}]*)\}/g;
/** Environments whose lines are code, not commands. */
const VERBATIM = /\\(begin|end)\{(verbatim\*?|Verbatim\*?|lstlisting|minted|comment)\}/g;

/** Where a comment starts on `line`: the first `%` with no backslash of its own; the line's length if none. */
function commentStart(line: string): number {
  for (let i = line.indexOf('%'); i >= 0; i = line.indexOf('%', i + 1)) {
    let slashes = 0;
    for (let k = i - 1; k >= 0 && line[k] === '\\'; k--) slashes++;
    if (slashes % 2 === 0) return i;
  }
  return line.length;
}

/** The parts of `text` up to `to` that are inside a verbatim, as `[from, to)` pairs. */
function verbatims(text: string, to: number): [number, number][] {
  const out: [number, number][] = [];
  let open: { name: string; at: number } | null = null;
  for (const match of text.slice(0, to).matchAll(VERBATIM)) {
    const lineStart = text.lastIndexOf('\n', match.index - 1) + 1;
    if (commentStart(text.slice(lineStart, match.index)) < match.index - lineStart) continue;
    if (!open && match[1] === 'begin') open = { name: match[2]!, at: match.index };
    else if (open && match[1] === 'end' && match[2] === open.name) {
      out.push([open.at, match.index]);
      open = null;
    }
  }
  if (open) out.push([open.at, text.length]);
  return out;
}

/**
 * Each `\includegraphics` on the lines `from`..`to` touch, outside comments and verbatim: what it names, and
 * where its line ends. Two on one line give two, in order.
 */
export function pictureLines(text: string, from: number, to: number): { at: number; written: string }[] {
  const start = text.lastIndexOf('\n', from - 1) + 1;
  let end = text.indexOf('\n', to);
  if (end < 0) end = text.length;
  const hidden = verbatims(text, end);
  const out: { at: number; written: string }[] = [];
  for (let lineFrom = start; lineFrom <= end; ) {
    let lineTo = text.indexOf('\n', lineFrom);
    if (lineTo < 0) lineTo = text.length;
    const line = text.slice(lineFrom, lineTo);
    if (line.includes('\\includegraphics')) {
      const words = line.slice(0, commentStart(line));
      for (const match of words.matchAll(INCLUDE)) {
        const at = lineFrom + match.index;
        if (hidden.some(([a, b]) => at > a && at < b)) continue;
        out.push({ at: lineTo, written: match[1]!.trim() });
      }
    }
    lineFrom = lineTo + 1;
  }
  return out;
}

/** The parts of the text in sight, which alone get small pictures. */
export const pictureRanges = StateEffect.define<readonly { from: number; to: number }[]>();
/** A picture file changed on the disk: every small picture is drawn again. */
export const picturesChanged = StateEffect.define<null>();

/** How a small picture is asked for: `thumbnailFor`, or a stand-in in the tests. */
const smallPictureFacet = Facet.define<typeof thumbnailFor, typeof thumbnailFor>({
  combine: (all) => all[0] ?? (() => new Promise<Thumbnail>(() => {})),
});

/** What each name was found to be, in its generation: a picture drawn again is given its height at once. */
const known = new Map<string, { generation: number; height: number }>();

class PictureWidget extends WidgetType {
  constructor(
    readonly written: string,
    readonly generation: number,
    readonly indent: number,
    readonly smallPicture: typeof thumbnailFor,
  ) {
    super();
  }

  eq(other: WidgetType): boolean {
    return (
      other instanceof PictureWidget &&
      other.written === this.written &&
      other.generation === this.generation &&
      other.indent === this.indent
    );
  }

  get estimatedHeight(): number {
    const had = known.get(this.written);
    return had && had.generation === this.generation ? had.height : PICTURE_HEIGHT + 2 * PICTURE_MARGIN;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div');
    box.className = 'cm-picture';
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', words.pictures.named(this.written));
    box.style.paddingLeft = `${this.indent}ch`;
    box.style.height = `${this.estimatedHeight}px`;
    box.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const at = view.posAtDOM(box);
      view.dispatch({ selection: { anchor: view.state.doc.lineAt(Math.max(0, at - 1)).to } });
      view.focus();
    });
    void this.smallPicture(this.written, this.generation).then((thumbnail) => {
      const height = this.fill(box, thumbnail);
      known.set(this.written, { generation: this.generation, height });
      if (box.isConnected) view.requestMeasure();
    });
    return box;
  }

  /** Puts the picture, or its sentence, in the box; returns the box's height. */
  private fill(box: HTMLElement, thumbnail: Thumbnail): number {
    if (thumbnail.kind === 'image') {
      // As tall as it may be, unless the column is too narrow for that width: then as wide as the column.
      const room = box.clientWidth - parseFloat(getComputedStyle(box).paddingLeft || '0');
      let height = Math.min(thumbnail.height, PICTURE_HEIGHT);
      let width = (thumbnail.width * height) / thumbnail.height;
      if (room > 0 && width > room) {
        height = (height * room) / width;
        width = room;
      }
      const picture = document.createElement('img');
      picture.src = thumbnail.url;
      picture.alt = '';
      picture.width = Math.max(1, Math.round(width));
      picture.height = Math.max(1, Math.round(height));
      box.replaceChildren(picture);
      const total = picture.height + 2 * PICTURE_MARGIN;
      box.style.height = `${total}px`;
      return total;
    }
    const sentence =
      thumbnail.kind === 'missing' ? words.pictures.notThere(this.written) : words.pictures.cannotShow(this.written);
    const line = document.createElement('span');
    line.className = 'cm-picture-box';
    line.textContent = sentence;
    box.classList.add('cm-picture-none');
    box.setAttribute('aria-label', `${words.pictures.named(this.written)}. ${sentence}`);
    box.replaceChildren(line);
    box.style.height = `${BOX_HEIGHT}px`;
    return BOX_HEIGHT;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** Each editor, and each change of a picture file, gets a generation no other had: two documents that both
 * name `figures/a.png` never share a small picture. */
let generations = 0;

interface PicturesState {
  decorations: DecorationSet;
  ranges: readonly { from: number; to: number }[];
  generation: number;
  /** How many times the pictures were looked for again; typing elsewhere leaves it. */
  rebuilds: number;
}

const LOOKED_AT = /\\includegraphics|\\(?:begin|end)\s*\{/;

/** Whether an edit could have put in, taken out or hidden a picture: it touched a line that has one, or
 * that begins or ends an environment, before or after. */
function touchesPictures(transaction: Transaction): boolean {
  let touches = false;
  transaction.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (touches) return;
    const before = transaction.startState.doc;
    const after = transaction.state.doc;
    const old = before.sliceString(before.lineAt(fromA).from, before.lineAt(toA).to);
    const now = after.sliceString(after.lineAt(fromB).from, after.lineAt(toB).to);
    touches = LOOKED_AT.test(old) || LOOKED_AT.test(now);
  });
  return touches;
}

/** The ranges in order, those that share a line made one, so no line is looked at twice. */
function merged(ranges: PicturesState['ranges']): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && range.from <= last.to + 1) last.to = Math.max(last.to, range.to);
    else out.push({ ...range });
  }
  return out;
}

function build(state: EditorState, ranges: PicturesState['ranges'], generation: number): DecorationSet {
  if (ranges.length === 0) return Decoration.none;
  const smallPicture = state.facet(smallPictureFacet);
  const text = state.doc.toString();
  const marks: Range<Decoration>[] = [];
  for (const { from, to } of merged(ranges)) {
    for (const { at, written } of pictureLines(text, from, to)) {
      const line = state.doc.lineAt(at);
      const indent = countColumn(/^\s*/.exec(line.text)![0], state.tabSize);
      const widget = new PictureWidget(written, generation, indent, smallPicture);
      marks.push(Decoration.widget({ widget, block: true, side: 1 }).range(at));
    }
  }
  return Decoration.set(marks, true);
}

export const picturesInText = StateField.define<PicturesState>({
  create: () => ({ decorations: Decoration.none, ranges: [], generation: ++generations, rebuilds: 0 }),
  update(value, transaction) {
    let { ranges, generation } = value;
    let again = false;
    for (const effect of transaction.effects) {
      if (effect.is(pictureRanges)) {
        ranges = effect.value;
        again = true;
      } else if (effect.is(picturesChanged)) {
        generation = ++generations;
        again = true;
      }
    }
    if (transaction.docChanged) {
      if (!again) {
        const changes = transaction.changes;
        ranges = ranges.map(({ from, to }) => ({ from: changes.mapPos(from, -1), to: changes.mapPos(to, 1) }));
      }
      again ||= touchesPictures(transaction);
    }
    if (!again) {
      if (!transaction.docChanged) return value;
      return { ...value, ranges, decorations: value.decorations.map(transaction.changes) };
    }
    return { decorations: build(transaction.state, ranges, generation), ranges, generation, rebuilds: value.rebuilds + 1 };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** Tells the field which part of the text is in sight, a frame after it changes: never inside an update. */
const sight = ViewPlugin.fromClass(
  class {
    private frame = 0;

    constructor(private readonly view: EditorView) {
      this.schedule();
    }

    update(update: ViewUpdate): void {
      if (update.viewportChanged) this.schedule();
    }

    private schedule(): void {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        const { from, to } = this.view.viewport;
        const had = this.view.state.field(picturesInText, false)?.ranges ?? [];
        if (had.length === 1 && had[0]!.from === from && had[0]!.to === to) return;
        this.view.dispatch({ effects: pictureRanges.of([{ from, to }]) });
      });
    }

    destroy(): void {
      if (this.frame) cancelAnimationFrame(this.frame);
    }
  },
);

export const picturesTheme = EditorView.baseTheme({
  '.cm-picture': { boxSizing: 'border-box', padding: `${PICTURE_MARGIN}px 0`, cursor: 'text', overflow: 'hidden' },
  '.cm-picture img': { display: 'block' },
  '.cm-picture-none': { display: 'flex', alignItems: 'center' },
  '.cm-picture-box': {
    border: '1px dashed currentColor',
    borderRadius: '4px',
    padding: '0 8px',
    fontFamily: 'var(--ui-font, system-ui), sans-serif',
    fontSize: '0.85em',
    color: 'var(--fg-muted)', // checked in every look, and drawn at full strength
  },
});

/** The small pictures, or nothing when *Pictures in the text* is off. */
export function picturesExtension(on: boolean, smallPicture: typeof thumbnailFor): Extension {
  return on ? [smallPictureFacet.of(smallPicture), picturesInText, sight, picturesTheme] : [];
}
