// The preview pane's PDF viewer: pdf.js's own `PDFViewer`, in a container Svelte mounts and then leaves
// alone (CLAUDE.md: pdf.js owns its DOM subtree).
//
// Why pdf.js's viewer and not canvases of our own (review findings R5.4 and R5.5). The first version drew
// every page eagerly onto a canvas of its own: a 300-page thesis was 300 canvases in memory, the new PDF
// appeared only when the last page was done, and the PDF was a picture — no text to select, copy or
// search, and no working links, although DESIGN.md §4 chose pdf.js for exactly its text layer.
// `PDFViewer` draws only the pages near the window, keeps a text layer and a link layer on each, and
// does its own zoom.
//
// The pane must never flash or lose its place when a new PDF arrives (DESIGN.md §6). So a new PDF is
// opened in a second, hidden viewer in the same place; once the pages the reader is looking at are drawn
// there, it takes over and the old one is thrown away. If a newer PDF arrives meanwhile, the older one is
// dropped. A search the reader has open carries over: the new PDF is searched for the same words, with
// the highlights back and the view where it was.

import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { AnnotationMode } from 'pdfjs-dist';
import { EventBus, PDFLinkService, PDFViewer, RenderingStates } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import { documentOpener } from './documents';
import { FindSession, type FindOptions, type FindRequest, type FindStatus } from './find';
import { PaneFindController } from './find-controller';
import { linkAction, pointsFromClick, scrollToReveal } from './geometry';
import { percentOf, scaleFor, nextStep, wheelPercent, type ZoomChoice } from './zoom';
import type { PrintedText, Rect } from './marks';

// The worker is handed to pdf.js as a live Worker object rather than as a URL, and which
// spelling we use to build it matters more than it looks.
//
// The bug this replaces: `?url` yields a root-absolute `/assets/…` path. Under `tauri dev`
// the page's origin is tauri://localhost while Vite serves from http://localhost:1420, so
// that path resolves against the wrong origin and the browser refuses to start a
// cross-origin worker — the PDF pane stays blank with an empty window.error.
//
// `new URL(…, import.meta.url)` is *not* a fix here either: Vite compiles it to
// `new URL('/assets/…', import.meta.url)`, and a root-absolute first argument discards the
// base, so it lands back on the page origin.
//
// `?worker&url` is the spelling that works: Vite bundles the file as a dedicated worker
// entry and hands back a URL it guarantees is loadable from the page, in dev and in a
// packaged build alike. `type: 'module'` is required — pdf.js 5 ships an ESM worker — and
// pdf.js is handed the instance (through `documents.ts`) rather than `workerSrc`, because we already
// hold it, and pdf.js would otherwise fetch a second copy of it.
const pdfWorker = new Worker(workerUrl, { type: 'module' });

/** Every PDF the window opens is opened through this, on that one worker (`documents.ts` says why). */
export const openPdf = documentOpener(pdfjs, pdfWorker);

/** Have pdf.js draw its pages at the ratio `current` answers, in device pixels to a CSS pixel, and not at
 * the window's `devicePixelRatio`, which in WebKit does not have the zoom in it (S17.11). pdf.js asks its
 * own `OutputScale` each time, and has no option for this. What is already drawn needs a `redraw`. */
export function drawAtPixelRatio(current: () => number): void {
  Object.defineProperty(pdfjs.OutputScale, 'pixelRatio', { get: current, configurable: true });
}

/** How long a new PDF may take to draw the pages in view before it takes over anyway. */
const FIRST_PAGES_TIMEOUT_MS = 4000;

/** What the viewer tells whoever owns it. Plain callbacks: this file knows nothing of IPC, projects or
 * tabs (the same split `definition.ts` makes). */
export interface PdfViewerCallbacks {
  /** A double-click on a page: `(page, x, y)` in PDF points from the page's top-left corner, the unit
   * SyncTeX answers in (S3.5). */
  onInverseSearch?: (page: number, x: number, y: number) => void;
  /** A click on a link in the PDF that goes to a web page. The viewer never navigates the window. */
  onExternalLink?: (url: string) => void;
}

/** A purple wavy line in the PDF (S21.11): on which page, where in it (PDF points from its top-left corner), the
 * sentence it says when the pointer is on it, and the words of what a click does. */
export interface PdfMark {
  page: number;
  rect: Rect;
  sentence: string;
  action: string;
}

/** What the bar under the pages shows: the page most in view, how many there are, the pdf.js scale
 * (1 is the page's real size) and what the reader chose to get it. */
export interface PdfView {
  page: number;
  pages: number;
  scale: number;
  zoom: ZoomChoice;
}

/** One pdf.js viewer with its own scroll container: the pane holds one that is showing and, for a
 * moment while a new PDF draws, a second that is hidden. */
class Surface {
  readonly container: HTMLDivElement;
  readonly pdfViewer: PDFViewer;
  private readonly eventBus = new EventBus();
  private readonly linkService: PDFLinkService;
  private document: PDFDocumentProxy | null = null;
  /** Searches the text of this surface's document; the controller does the finding, the session talks to it. */
  readonly findController: PaneFindController;
  readonly find: FindSession;
  /** Who hears how this surface's search is going. Set while this is the surface on show: a hidden one
   * that is still drawing must not report to the find bar. */
  findStatusListener: ((status: FindStatus) => void) | null = null;
  /** Who hears that the page, the scale or the number of pages changed. Set, like `findStatusListener`,
   * only while this is the surface on show: a hidden one drawing a new PDF changes all three. */
  viewListener: (() => void) | null = null;
  /** The purple marks on this surface's pages, and who hears a click on one. */
  private marks: readonly PdfMark[] = [];
  private markClicked: ((mark: PdfMark) => void) | null = null;

  constructor(host: HTMLElement, callbacks: PdfViewerCallbacks, hidden: boolean) {
    this.container = window.document.createElement('div');
    this.container.className = 'pdf-scroll';
    if (hidden) this.setHidden(true);
    const viewerElement = window.document.createElement('div');
    viewerElement.className = 'pdfViewer';
    this.container.appendChild(viewerElement);
    host.appendChild(this.container);

    this.linkService = new PDFLinkService({ eventBus: this.eventBus });
    this.findController = new PaneFindController(
      { eventBus: this.eventBus, linkService: this.linkService },
      (match) => this.revealMatch(match),
    );
    this.find = new FindSession(this.eventBus, (status) => this.findStatusListener?.(status));
    this.pdfViewer = new PDFViewer({
      container: this.container,
      viewer: viewerElement,
      eventBus: this.eventBus,
      linkService: this.linkService,
      findController: this.findController,
      // Links drawn and clickable, forms not: a LaTeX document has links and no forms.
      annotationMode: AnnotationMode.ENABLE,
      // The pane has its own Ctrl+wheel zoom (`PdfPane.svelte`).
      supportsPinchToZoom: false,
      removePageBorders: true,
    });
    this.linkService.setViewer(this.pdfViewer);

    // pdf.js says on its event bus when the page most in view changes (`pagechanging`), when the scale
    // does (`scalechanging`), and when a document's pages are laid out (`pagesinit`).
    for (const name of ['pagechanging', 'scalechanging', 'pagesinit']) {
      this.eventBus.on(name, () => this.viewListener?.());
    }
    // pdf.js empties a page's box each time it draws the page afresh (scrolled back into view, zoomed), taking
    // whatever else was in it: the marks are put back each time.
    this.eventBus.on('pagerendered', ({ pageNumber }: { pageNumber: number }) => this.drawMarksOn(pageNumber));

    // Capture phase, so this sees the click before pdf.js's own link handling and before the browser
    // acts on the address. A link in a PDF is its author's text, not ours: a web address goes to the
    // person's browser, a link inside the PDF is left to pdf.js, and nothing is ever allowed to
    // navigate this window (`geometry.linkAction`).
    this.container.addEventListener(
      'click',
      (event) => {
        const anchor = event.target instanceof Element ? event.target.closest('a') : null;
        if (!anchor) return;
        const action = linkAction(anchor.getAttribute('href') ?? '');
        if (action.kind === 'internal') return;
        event.preventDefault();
        event.stopPropagation();
        if (action.kind === 'browser') callbacks.onExternalLink?.(action.url);
      },
      true,
    );

    this.container.addEventListener('dblclick', (event) => {
      const pageElement = event.target instanceof Element ? event.target.closest<HTMLElement>('.page') : null;
      const pageNumber = Number(pageElement?.dataset.pageNumber);
      if (!pageElement || !Number.isInteger(pageNumber)) return;
      const pageView = this.pdfViewer.getPageView(pageNumber - 1);
      if (!pageView) return;
      const box = pageElement.getBoundingClientRect();
      const { x, y } = pointsFromClick(
        event,
        { left: box.left, top: box.top, borderLeft: pageElement.clientLeft, borderTop: pageElement.clientTop },
        pageView.viewport.scale,
      );
      callbacks.onInverseSearch?.(pageNumber, x, y);
    });
  }

  /** Scroll so a search match can be seen, with the line before it above it (see `scrollToReveal`). */
  private revealMatch(match: HTMLElement): void {
    const box = match.getBoundingClientRect();
    const pane = this.container.getBoundingClientRect();
    const target = scrollToReveal(
      { left: box.left, top: box.top, width: box.width, height: box.height },
      { left: pane.left, top: pane.top, width: this.container.clientWidth, height: this.container.clientHeight },
      { left: this.container.scrollLeft, top: this.container.scrollTop },
    );
    // At once, not smoothly: a match can be a hundred pages away, and a smooth scroll across them would
    // draw every page on the way.
    if (target) this.container.scrollTo({ ...target, behavior: 'instant' });
  }

  /** Draw `marks` on the pages that are drawn now, and on each page drawn later. */
  showMarks(marks: readonly PdfMark[], clicked: (mark: PdfMark) => void): void {
    this.marks = marks;
    this.markClicked = clicked;
    for (let pageNumber = 1; pageNumber <= this.pageCount; pageNumber++) this.drawMarksOn(pageNumber);
  }

  private drawMarksOn(pageNumber: number): void {
    const pageView = this.pdfViewer.getPageView(pageNumber - 1);
    const pageElement: HTMLElement | undefined = pageView?.div;
    if (!pageView || !pageElement) return;
    for (const old of pageElement.querySelectorAll('.pdf-reference-mark')) old.remove();
    const cssPerPoint = pageView.viewport.scale;
    for (const mark of this.marks) {
      if (mark.page !== pageNumber) continue;
      // A button, so a keyboard reaches it too; the sentence is its name for a screen reader and its tip for the eye.
      const button = window.document.createElement('button');
      button.className = 'pdf-reference-mark';
      button.style.left = `${mark.rect.x * cssPerPoint}px`;
      button.style.top = `${mark.rect.y * cssPerPoint}px`;
      button.style.width = `${mark.rect.width * cssPerPoint}px`;
      button.style.height = `${mark.rect.height * cssPerPoint}px`;
      button.setAttribute('aria-label', `${mark.sentence} ${mark.action}`);
      const tip = window.document.createElement('span');
      tip.className = 'tip';
      tip.textContent = mark.sentence;
      const action = window.document.createElement('span');
      action.className = 'action';
      action.textContent = mark.action;
      tip.append(action);
      button.append(tip);
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.markClicked?.(mark);
      });
      pageElement.append(button);
    }
  }

  /** The text of page `pageNumber` as pdf.js lays it out, in PDF points from the page's top-left corner. */
  async printedText(pageNumber: number): Promise<PrintedText[]> {
    const page = await this.document?.getPage(pageNumber);
    if (!page) return [];
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const pieces: PrintedText[] = [];
    for (const item of content.items) {
      // A marked-content item carries no text.
      if (!('str' in item) || item.str === '') continue;
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      const height = item.height || Math.hypot(item.transform[2], item.transform[3]);
      pieces.push({ str: item.str, x, y, width: item.width, height });
    }
    return pieces;
  }

  /** Hidden but still laid out, so pdf.js measures and draws it as it will look once it is shown. */
  setHidden(hidden: boolean): void {
    this.container.style.visibility = hidden ? 'hidden' : '';
    this.container.style.pointerEvents = hidden ? 'none' : '';
  }

  /** Show `document` and resolve when pdf.js has laid out the pages (`pagesinit`). */
  open(document: PDFDocumentProxy): Promise<void> {
    this.document = document;
    const initialised = new Promise<void>((resolve) => this.eventBus.on('pagesinit', () => resolve(), { once: true }));
    this.pdfViewer.setDocument(document);
    this.linkService.setDocument(document, null);
    return initialised;
  }

  /** The first page, `width` pixels wide, as a PNG. */
  async firstPagePng(width: number): Promise<Blob | null> {
    const page = await this.document?.getPage(1);
    if (!page) return null;
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const canvas = window.document.createElement('canvas');
    canvas.width = width;
    // Of a poster a kilometre high, the top.
    canvas.height = Math.min(Math.round(viewport.height), width * 2);
    await page.render({ canvas, viewport }).promise;
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  /** Draw the pages again at the same size. */
  redraw(): void {
    if (this.document) this.pdfViewer.refresh();
  }

  /**
   * Show the pages at `choice`. With an `origin` (pixels from the pane's top-left corner), the point of
   * the page under it stays where it is, as when zooming at the mouse. The two fit sizes are worked out
   * by pdf.js, so they are read by asking for them; a percentage needs no reading.
   */
  applyZoom(choice: ZoomChoice, origin?: [number, number]): void {
    if (!this.document) return;
    let target: number;
    if (choice.kind === 'percent') {
      target = scaleFor(choice, { pageWidth: 1, pageFit: 1 });
    } else {
      // Asking pdf.js for a preset moves the scale there; the fit sizes are then a little smaller.
      this.pdfViewer.currentScaleValue = choice.kind === 'fit-width' ? 'page-width' : 'page-fit';
      const preset = this.pdfViewer.currentScale;
      target = scaleFor(choice, { pageWidth: preset, pageFit: preset });
      origin = undefined; // the page is where pdf.js put it for the preset; nothing to keep still
    }
    if (origin && this.pdfViewer.currentScale > 0) {
      // pdf.js's own zoom-at-a-point: it scrolls by how far the origin moves as the scale changes.
      this.pdfViewer.updateScale({ scaleFactor: target / this.pdfViewer.currentScale, origin });
    } else {
      this.pdfViewer.currentScale = target;
    }
  }

  /** The pane was resized: a fit size is fitted again; a percentage stays as it is. */
  refit(choice: ZoomChoice): void {
    if (choice.kind !== 'percent') this.applyZoom(choice);
  }

  /** The point at the centre of the pane, for a zoom that keeps it there. */
  centre(): [number, number] {
    return [this.container.clientWidth / 2, this.container.clientHeight / 2];
  }

  get currentPage(): number {
    return this.pdfViewer.currentPageNumber;
  }

  get currentScale(): number {
    return this.pdfViewer.currentScale;
  }

  get pageCount(): number {
    return this.pdfViewer.pagesCount;
  }

  /** Resolves once every page that is in view has been drawn, or after `timeoutMs`: a document that
   * is slow to draw must not keep the old one on screen for ever. */
  async inViewPagesDrawn(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.inViewPages().every((pageView) => pageView.renderingState === RenderingStates.FINISHED)) return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  private inViewPages() {
    const top = this.container.scrollTop;
    const bottom = top + this.container.clientHeight;
    const inView = [];
    for (let index = 0; index < this.pdfViewer.pagesCount; index++) {
      const pageView = this.pdfViewer.getPageView(index);
      if (!pageView) continue;
      const pageTop = pageView.div.offsetTop;
      const pageBottom = pageTop + pageView.div.offsetHeight;
      if (pageBottom >= top && pageTop <= bottom) inView.push(pageView);
      else if (pageTop > bottom) break;
    }
    return inView;
  }

  /** Throw the viewer away: its pages, its document, its element. */
  async destroy(): Promise<void> {
    this.pdfViewer.setDocument(null as unknown as PDFDocumentProxy);
    this.container.remove();
    const document = this.document;
    this.document = null;
    await document?.destroy();
  }
}

export class PdfViewer {
  private active: Surface | null = null;
  private renderToken = 0;
  /** What is on show, as `load` was given it. */
  private shown: string | null = null;
  private zoom: ZoomChoice = { kind: 'fit-width' };
  private viewHandler: ((view: PdfView) => void) | null = null;
  /** What the reader is searching for, kept here so a new PDF can be searched for the same thing. */
  private findRequest: FindRequest | null = null;
  private findStatusHandler: ((status: FindStatus) => void) | null = null;
  private shownHandler: (() => void) | null = null;
  private readonly resizeObserver: ResizeObserver;

  constructor(
    private readonly host: HTMLElement,
    private readonly callbacks: PdfViewerCallbacks = {},
  ) {
    this.resizeObserver = new ResizeObserver(() => this.active?.refit(this.zoom));
    this.resizeObserver.observe(host);
  }

  /**
   * Call `handler` with `(page, x, y)` in PDF points whenever the reader double-clicks a page —
   * the inverse-search gesture (S3.5). Double-click, not single-click: a single click inside the
   * text layer is how pdf.js's own selection already works, and stealing it would break "select text in
   * the PDF".
   */
  onInverseSearch(handler: (page: number, x: number, y: number) => void): void {
    this.callbacks.onInverseSearch = handler;
  }

  get pageCount(): number {
    return this.active?.pageCount ?? 0;
  }

  /** Call `handler` each time a new PDF has taken over the pane. */
  onShown(handler: () => void): void {
    this.shownHandler = handler;
  }

  /** The purple marks of the PDF on show (S21.11), in place of any before; a new PDF starts with none. */
  showMarks(marks: readonly PdfMark[], clicked: (mark: PdfMark) => void): void {
    this.active?.showMarks(marks, clicked);
  }

  /** The text of a page of the PDF on show, for placing the marks. */
  printedText(pageNumber: number): Promise<PrintedText[]> {
    return this.active?.printedText(pageNumber) ?? Promise.resolve([]);
  }

  /** Call `handler` whenever what the find bar should say about the search changes. */
  onFindStatus(handler: (status: FindStatus) => void): void {
    this.findStatusHandler = handler;
  }

  /** Search the PDF for `query`: every match highlighted, the first one shown. Called as the reader types. */
  find(query: string, options: FindOptions): void {
    this.findRequest = query === '' ? null : { query, options };
    // The reader asked: show them, even if a rebuild had been holding the view still.
    this.active?.findController.holdStill(false);
    this.active?.find.search(query, options);
    if (query === '') this.findStatusHandler?.({ kind: 'idle' });
  }

  findNext(): void {
    this.active?.findController.holdStill(false);
    this.active?.find.next();
  }

  findPrevious(): void {
    this.active?.findController.holdStill(false);
    this.active?.find.previous();
  }

  /** End the search: highlights off, and a new PDF is no longer searched. */
  closeFind(): void {
    this.findRequest = null;
    this.active?.find.close();
    this.findStatusHandler?.({ kind: 'idle' });
  }

  /** Load and show a PDF from a URL the webview may fetch. Safe to call repeatedly: a newer call
   * makes an older one that is still drawing give up. */
  async load(url: string): Promise<void> {
    const token = ++this.renderToken;

    // Fetch the bytes ourselves rather than letting pdf.js stream them: one request, no
    // range-request negotiation with the asset protocol, and an ordinary error if it fails.
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load PDF (${response.status})`);
    const data = await response.arrayBuffer();
    if (token !== this.renderToken) return;

    const document = await openPdf(new Uint8Array(data)).promise;
    if (token !== this.renderToken) {
      await document.destroy();
      return;
    }

    const previous = this.active;
    const next = new Surface(this.host, this.callbacks, previous !== null);
    try {
      await next.open(document);
      next.applyZoom(this.zoom);
      // Where the reader was: the same scroll position in the new document (the pages are laid out the
      // same unless the document changed shape, and then it is close).
      if (previous) {
        next.container.scrollTop = previous.container.scrollTop;
        next.container.scrollLeft = previous.container.scrollLeft;
      }
      await next.inViewPagesDrawn(FIRST_PAGES_TIMEOUT_MS);
    } catch (error) {
      await next.destroy();
      throw error;
    }
    if (token !== this.renderToken) {
      await next.destroy();
      return;
    }

    next.setHidden(false);
    this.active = next;
    this.shown = url;
    if (previous) previous.findStatusListener = null;
    next.findStatusListener = (status) => this.findStatusHandler?.(status);
    if (previous) previous.viewListener = null;
    next.viewListener = () => this.reportView();
    // The new surface's page, scale and length were set while it was hidden, so nobody heard them.
    this.reportView();
    // The reader's search carries over to the new PDF. The view is held still: they are reading wherever
    // they are, and a rebuild must not take them to the first match.
    if (this.findRequest) {
      next.findController.holdStill(true);
      next.find.search(this.findRequest.query, this.findRequest.options);
    }
    this.shownHandler?.();
    await previous?.destroy();
  }

  /**
   * Scroll to and briefly highlight a spot from a SyncTeX forward search (S3.4): `page` is 1-based,
   * `x`/`y` are PDF points from the page's top-left corner. The highlight is a short-lived absolutely
   * positioned `<div>` in the page's box rather than anything drawn into the page: pages are redrawn
   * whenever they scroll out of and back into view, so anything baked into pixels would vanish.
   */
  scrollToPosition(page: number, x: number, y: number): void {
    const surface = this.active;
    const pageView = surface?.pdfViewer.getPageView(page - 1);
    if (!surface || !pageView) return;
    const cssPerPoint = pageView.viewport.scale;
    const pageElement = pageView.div;
    const top = pageElement.offsetTop + pageElement.clientTop + y * cssPerPoint;

    surface.container.scrollTo({
      top: Math.max(0, top - surface.container.clientHeight / 3),
      left: 0,
      behavior: 'smooth',
    });

    const mark = window.document.createElement('div');
    mark.className = 'synctex-highlight';
    mark.style.left = `${x * cssPerPoint}px`;
    mark.style.top = `${y * cssPerPoint}px`;
    pageElement.appendChild(mark);
    // A CSS transition, not a `setTimeout` removal: if the page is redrawn meanwhile its box is
    // emptied, and nothing needs to race that.
    requestAnimationFrame(() => mark.classList.add('fade'));
    mark.addEventListener('transitionend', () => mark.remove());
  }

  /** Call `handler` whenever the page in view, the scale or the number of pages changes, and when a new
   * PDF takes over. */
  onView(handler: (view: PdfView) => void): void {
    this.viewHandler = handler;
  }

  private reportView(): void {
    const surface = this.active;
    if (!surface || !this.viewHandler) return;
    this.viewHandler({
      page: surface.currentPage,
      pages: surface.pageCount,
      scale: surface.currentScale,
      zoom: this.zoom,
    });
  }

  /** Show the pages at `choice`, applied at once; a percentage keeps the point at the centre of the
   * pane where it is. Kept for the next PDF. */
  setZoom(choice: ZoomChoice): void {
    this.zoom = choice;
    this.active?.applyZoom(choice, this.active.centre());
    this.reportView();
  }

  getZoom(): ZoomChoice {
    return this.zoom;
  }

  /** − and +: the next step of the list from where the zoom is now, keeping the centre. */
  zoomStep(direction: 1 | -1): void {
    const surface = this.active;
    if (!surface) return;
    this.setZoom({ kind: 'percent', percent: nextStep(percentOf(surface.currentScale), direction) });
  }

  /** One notch of `Ctrl` + wheel, keeping still the point under the mouse: `origin` is in pixels from the
   * pane's top-left corner. */
  zoomByWheel(deltaY: number, origin: [number, number]): void {
    const surface = this.active;
    if (!surface) return;
    this.zoom = { kind: 'percent', percent: wheelPercent(percentOf(surface.currentScale), deltaY) };
    surface.applyZoom(this.zoom, origin);
    this.reportView();
  }

  goToPage(page: number): void {
    if (this.active) this.active.pdfViewer.currentPageNumber = page;
  }

  /** Page Up and Page Down: most of a screen, so the last lines seen are still there at the top. */
  scrollByScreen(direction: 1 | -1): void {
    const container = this.active?.container;
    container?.scrollBy({ top: direction * 0.9 * container.clientHeight, behavior: 'instant' });
  }

  scrollToEdge(edge: 'start' | 'end'): void {
    const container = this.active?.container;
    if (container) container.scrollTop = edge === 'start' ? 0 : container.scrollHeight;
  }

  /** The first page of the PDF at `url`, `width` pixels wide; `null` when another one is on show. */
  async firstPagePng(url: string, width: number): Promise<Blob | null> {
    return this.shown === url ? (this.active?.firstPagePng(width) ?? null) : null;
  }

  /** Draw the pages again: the pixel ratio has changed (see `drawAtPixelRatio`). */
  redraw(): void {
    this.active?.redraw();
  }

  /** Show no pages, and stop any load still in flight from showing some later. Used when there is
   * no PDF to show — a different project just opened — so the previous one's pages do not sit under
   * the "Making the PDF…" note. */
  async clear(): Promise<void> {
    this.renderToken++;
    this.shown = null;
    const previous = this.active;
    this.active = null;
    // The search stays asked for, and runs again when a PDF arrives; until then there is nothing to count.
    if (this.findRequest) this.findStatusHandler?.({ kind: 'idle' });
    await previous?.destroy();
  }

  async destroy(): Promise<void> {
    this.renderToken++;
    this.resizeObserver.disconnect();
    const previous = this.active;
    this.active = null;
    await previous?.destroy();
  }
}
