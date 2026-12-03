// The app's formatter client: one Worker for the window, made on first use (`client.ts` says why).
//
// `?worker&url` is the spelling `src/lib/pdf/viewer.ts` found to load in a packaged build: Vite bundles the
// file as a worker entry and hands back a URL that resolves from the page.

import workerUrl from './worker.ts?worker&url';
import { formatClient, type WorkerLike } from './client';

export const formatter = formatClient(() => new Worker(workerUrl, { type: 'module' }) as unknown as WorkerLike);
