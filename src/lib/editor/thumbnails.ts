// The small pictures shown under each `\includegraphics` line (S19.7): found and made by Rust, off the
// window's thread; a PDF picture's first page drawn here with the preview's pdf.js. Each becomes a `blob:`
// URL, one per picture and generation of the text, and the old one is let go when a new one is made.

import { ipc, type PictureFailure } from '../ipc';

/** How tall a small picture is drawn, at most. */
export const THUMBNAIL_HEIGHT = 200;

export type Thumbnail =
  | { kind: 'image'; url: string; width: number; height: number }
  /** No file by that name; one no engine can read; a PDF too large to draw here. */
  | { kind: 'missing' | 'broken' | 'large' };

const made = new Map<string, { generation: number; answer: Promise<Thumbnail> }>();

const revoke = (thumbnail: Thumbnail): void => {
  if (thumbnail.kind === 'image') URL.revokeObjectURL(thumbnail.url);
};

/** The width and height a PNG says it is, from its first 24 bytes; `null` if it is no PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((byte, i) => bytes[i] !== byte)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

async function make(written: string): Promise<Thumbnail> {
  const found = await ipc.findPicture(written).catch(() => null);
  if (!found) return { kind: 'missing' };
  try {
    const bytes =
      found.kind === 'pdf'
        ? // pdf.js is loaded only when a PDF picture is drawn: the editor is made without it.
          await (await import('../pdf/first-page')).drawFirstPage(new Uint8Array(await ipc.picturePdf(found.file)), THUMBNAIL_HEIGHT)
        : new Uint8Array(await ipc.pictureThumbnail(found.file));
    const size = pngSize(bytes);
    if (!size) return { kind: 'broken' };
    return { kind: 'image', url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' })), ...size };
  } catch (failure) {
    return (failure as Partial<PictureFailure> | null)?.kind === 'tooLarge' ? { kind: 'large' } : { kind: 'broken' };
  }
}

/**
 * The small picture of what `\includegraphics{written}` shows. Asked again in the same `generation` (the
 * text and the files unchanged), the same answer; in a new one, made again, and the old URL let go.
 */
export function thumbnailFor(written: string, generation: number): Promise<Thumbnail> {
  const had = made.get(written);
  if (had && had.generation === generation) return had.answer;
  const answer = make(written);
  made.set(written, { generation, answer });
  if (had) void had.answer.then(revoke);
  return answer;
}

/** Every small picture let go: the document was closed. */
export function forgetThumbnails(): void {
  for (const { answer } of made.values()) void answer.then(revoke);
  made.clear();
}
