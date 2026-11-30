// A PDF picture's first page, drawn small (S19.7), with the pdf.js the preview pane has already set up.

import * as pdfjs from 'pdfjs-dist';
import './viewer'; // sets pdf.js's worker, once, for the whole window

/** The first page of `pdf`, `height` pixels tall, as PNG bytes. */
export async function drawFirstPage(pdf: Uint8Array, height: number): Promise<Uint8Array> {
  const document = await pdfjs.getDocument({ data: pdf }).promise;
  try {
    const page = await document.getPage(1);
    const viewport = page.getViewport({ scale: height / page.getViewport({ scale: 1 }).height });
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('the page could not be drawn');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    void document.destroy();
  }
}
