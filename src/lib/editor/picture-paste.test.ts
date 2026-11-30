import { describe, expect, it } from 'vitest';
import { pastedPicture, picturePasteHandler, picturesAmong, type PictureRequests } from './picture-paste';

interface Clip {
  files?: File[];
  text?: string;
  html?: string;
}

/** What a clipboard holds, as a paste event gives it. */
function clip({ files = [], text = '', html = '' }: Clip): Pick<DataTransfer, 'getData' | 'items' | 'types'> {
  const items = [
    ...files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    ...(text ? [{ kind: 'string', type: 'text/plain', getAsFile: () => null }] : []),
    ...(html ? [{ kind: 'string', type: 'text/html', getAsFile: () => null }] : []),
  ];
  return {
    getData: (type: string) => (type === 'text/plain' ? text : type === 'text/html' ? html : ''),
    items: items as unknown as DataTransferItemList,
    types: items.map((item) => (item.kind === 'file' ? 'Files' : item.type)),
  };
}

const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' });
const named = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'Field Site.jpg', { type: 'image/jpeg' });

describe('a pasted picture', () => {
  it('a screenshot is a picture, with no name of its own', () => {
    const got = pastedPicture(clip({ files: [png] }));
    expect(got?.file).toBe(png);
    expect(got?.name).toBeNull();
  });

  it("a browser's Copy image (an image and an <img> in HTML, no text) is a picture", () => {
    expect(pastedPicture(clip({ files: [png], html: '<img src="https://a.org/p.png">' }))?.file).toBe(png);
  });

  it('a file with a name of its own keeps it', () => {
    expect(pastedPicture(clip({ files: [named] }))?.name).toBe('Field Site.jpg');
  });

  it('text with a picture (Word, a web page) is text', () => {
    expect(pastedPicture(clip({ files: [png], text: 'Hello' }))).toBeNull();
  });

  it('white space beside a picture is no text', () => {
    expect(pastedPicture(clip({ files: [png], text: ' \n' }))?.file).toBe(png);
  });

  it('text alone, or a file that is no picture, is not a picture', () => {
    expect(pastedPicture(clip({ text: 'Hello' }))).toBeNull();
    expect(pastedPicture(clip({ files: [new File(['a'], 'a.txt', { type: 'text/plain' })] }))).toBeNull();
  });

  it('two pictures: the first, and how many more were left', () => {
    const got = pastedPicture(clip({ files: [named, png] }));
    expect(got?.file).toBe(named);
    expect(got?.others).toBe(1);
  });
});

describe('the paste handler', () => {
  const event = (data: Pick<DataTransfer, 'getData' | 'items' | 'types'>) => {
    let prevented = false;
    return {
      event: { clipboardData: data, preventDefault: () => void (prevented = true) } as unknown as ClipboardEvent,
      prevented: () => prevented,
    };
  };

  it('answers a picture at once, and hands it on', () => {
    const asked: unknown[] = [];
    const requests: PictureRequests = {
      paste: (file, name, _view, others) => void asked.push([file, name, others]),
      fromClipboard: () => expect.unreachable(),
    };
    const { event: e, prevented } = event(clip({ files: [png] }));
    expect(picturePasteHandler(requests)(e, {} as never)).toBe(true);
    expect(prevented()).toBe(true);
    expect(asked).toEqual([[png, null, 0]]);
  });

  it('leaves text to the handlers after it', () => {
    const requests: PictureRequests = { paste: () => expect.unreachable(), fromClipboard: () => expect.unreachable() };
    const { event: e, prevented } = event(clip({ files: [png], text: 'Hello' }));
    expect(picturePasteHandler(requests)(e, {} as never)).toBe(false);
    expect(prevented()).toBe(false);
  });

  it('an empty paste (WebKitGTK gives the page no picture) asks for the clipboard, and lets the paste go on', () => {
    let asked = 0;
    const requests: PictureRequests = { paste: () => expect.unreachable(), fromClipboard: () => void asked++ };
    const { event: e, prevented } = event(clip({}));
    expect(picturePasteHandler(requests)(e, {} as never)).toBe(false);
    expect(prevented()).toBe(false);
    expect(asked).toBe(1);
  });
});

describe('dropped files', () => {
  it('pictures are known by their ending, in any case', () => {
    expect(picturesAmong(['/a/B.PNG', '/a/c.tex', '/a/d.heic'])).toEqual({ pictures: ['/a/B.PNG'], others: ['/a/c.tex', '/a/d.heic'] });
    expect(picturesAmong(['x.jpeg', 'x.JPG', 'x.pdf', 'x.gif', 'x.webp', 'x.bmp', 'x.tif', 'x.TIFF']).others).toEqual([]);
    expect(picturesAmong(['png', '/a.b/c', '/a/b.png.tex']).pictures).toEqual([]);
  });
});
