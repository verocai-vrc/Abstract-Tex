// A picture pasted into the text (S19.4): a screenshot, or a browser's Copy image. It becomes a file in the
// document's folder and a figure after the paragraph, as Picture ▸ From a file… makes.
//
// Text with a picture in it (from Word, or a web page) is text: the handlers after this one take it.

import type { EditorView } from '@codemirror/view';

/** What the editor asks of the window when a picture comes in. */
export interface PictureRequests {
  /** `others`: how many more pictures the clipboard held, which are not taken. */
  paste(file: Blob, name: string | null, view: EditorView, others: number): void;
  /** A paste with nothing in it: WebKitGTK gives the page text, but never a picture, so Rust reads it. */
  fromClipboard(view: EditorView): void;
}

/** The name a clipboard gives a picture that had none, such as a screenshot. */
const NO_NAME = /^image\.[a-z]+$/i;

/** The first picture on the clipboard, when it holds pictures and no text but white space. */
export function pastedPicture(
  data: Pick<DataTransfer, 'getData' | 'items'>,
): { file: Blob; name: string | null; others: number } | null {
  if (data.getData('text/plain').trim() !== '') return null;
  const files: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  const [file] = files;
  if (!file) return null;
  const name = file.name && !NO_NAME.test(file.name) ? file.name : null;
  return { file, name, others: files.length - 1 };
}

/** The paste handler: answers at once, so the browser pastes nothing, and the bytes are read after. */
export function picturePasteHandler(requests: PictureRequests): (event: ClipboardEvent, view: EditorView) => boolean {
  return (event, view) => {
    const data = event.clipboardData;
    if (data && data.types.length === 0) {
      // Not answered: whatever the editor does with an empty paste still happens.
      requests.fromClipboard(view);
      return false;
    }
    const picture = data ? pastedPicture(data) : null;
    if (!picture) return false;
    event.preventDefault();
    requests.paste(picture.file, picture.name, view, picture.others);
    return true;
  };
}

/** The endings of the seven kinds a picture can come in (S19.2). */
const PICTURE = /\.(?:png|jpe?g|pdf|gif|webp|bmp|tiff?)$/i;

/** Dropped files (S19.5): the pictures among them, by their endings, and the rest. */
export function picturesAmong(paths: readonly string[]): { pictures: string[]; others: string[] } {
  const pictures: string[] = [];
  const others: string[] = [];
  for (const path of paths) (PICTURE.test(path) ? pictures : others).push(path);
  return { pictures, others };
}
