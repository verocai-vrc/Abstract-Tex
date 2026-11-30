import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const found = new Map<string, { file: string; kind: 'image' | 'pdf' } | null>();
const failing = new Map<string, unknown>();
let reads = 0;

/** The first bytes of a PNG `width` by `height`, which are all that is read of it. */
const png = (width: number, height: number): ArrayBuffer => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes.buffer;
};

vi.mock('../ipc', () => ({
  ipc: {
    findPicture: async (written: string) => {
      if (written === 'no document') throw { kind: 'noDocument' };
      return found.get(written) ?? null;
    },
    pictureThumbnail: async (file: string) => {
      reads++;
      if (failing.has(file)) throw failing.get(file);
      return file.endsWith('garbage.png') ? new Uint8Array(30).buffer : png(300, 200);
    },
    picturePdf: async (file: string) => {
      if (failing.has(file)) throw failing.get(file);
      return new Uint8Array([37, 80, 68, 70]).buffer;
    },
  },
}));
vi.mock('../pdf/first-page', () => ({ drawFirstPage: async () => new Uint8Array(png(141, 200)) }));

const { forgetThumbnails, pngSize, thumbnailFor } = await import('./thumbnails');

describe('a small picture', () => {
  let made: string[];
  let revoked: string[];

  beforeEach(() => {
    found.clear();
    failing.clear();
    reads = 0;
    made = [];
    revoked = [];
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      made.push(`blob:${++n}`);
      return `blob:${n}`;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void revoked.push(url));
  });

  afterEach(() => {
    forgetThumbnails();
    vi.restoreAllMocks();
  });

  it('of a picture found is a URL with its size', async () => {
    found.set('figures/a', { file: '/d/figures/a.png', kind: 'image' });
    expect(await thumbnailFor('figures/a', 1)).toEqual({ kind: 'image', url: 'blob:1', width: 300, height: 200 });
  });

  it('a missing picture is missing, a broken one broken, a PDF too large large', async () => {
    expect(await thumbnailFor('none', 1)).toEqual({ kind: 'missing' });
    found.set('b', { file: '/d/b.png', kind: 'image' });
    failing.set('/d/b.png', { kind: 'kind', extension: 'png' });
    expect(await thumbnailFor('b', 1)).toEqual({ kind: 'broken' });
    found.set('c', { file: '/d/c.pdf', kind: 'pdf' });
    failing.set('/d/c.pdf', { kind: 'tooLarge', bytes: 30_000_000 });
    expect(await thumbnailFor('c', 1)).toEqual({ kind: 'large' });
  });

  it('with no document open, or bytes that are no PNG, is missing or broken', async () => {
    expect(await thumbnailFor('no document', 1)).toEqual({ kind: 'missing' });
    found.set('g', { file: '/d/garbage.png', kind: 'image' });
    expect(await thumbnailFor('g', 1)).toEqual({ kind: 'broken' });
    expect(pngSize(new Uint8Array(png(3, 2)))).toEqual({ width: 3, height: 2 });
    expect(pngSize(new Uint8Array(png(3, 2)).slice(0, 23))).toBeNull();
  });

  it('of a PDF is its first page, drawn', async () => {
    found.set('plot', { file: '/d/plot.pdf', kind: 'pdf' });
    expect(await thumbnailFor('plot', 1)).toEqual({ kind: 'image', url: 'blob:1', width: 141, height: 200 });
  });

  it('one URL per picture and generation; the old one is revoked', async () => {
    found.set('a', { file: '/d/a.png', kind: 'image' });
    const first = await thumbnailFor('a', 1);
    expect(await thumbnailFor('a', 1)).toBe(first);
    expect(reads).toBe(1);
    const second = await thumbnailFor('a', 2);
    expect(second).toMatchObject({ url: 'blob:2' });
    await Promise.resolve();
    expect(revoked).toEqual(['blob:1']);
  });

  it('forgotten, every URL is revoked', async () => {
    found.set('a', { file: '/d/a.png', kind: 'image' });
    found.set('b', { file: '/d/b.png', kind: 'image' });
    await thumbnailFor('a', 1);
    await thumbnailFor('b', 1);
    forgetThumbnails();
    await Promise.resolve();
    expect(revoked.sort()).toEqual(['blob:1', 'blob:2']);
  });
});
